import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import "@/lib/events/pree/index";
import type { EventCooldownLedger, EventDefinition, EventInstance } from "@/lib/db/types/events";
import { processLotteryAnnuities } from "./annuity";
import { getEventCooldownLedgerCollection } from "@/lib/db/collections/eventCooldownLedger";
import { getEventDefinitionsCollection } from "@/lib/db/collections/eventDefinitions";
import { getEventInstancesCollection } from "@/lib/db/collections/eventInstances";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { isPlayerRandomEventsEnabled } from "@/lib/events/featureFlag";
import {
  ActiveEventConflictError,
  computeExpiresAtRealtimeMs,
  computeExpiresAtTurn,
  offerEvent,
} from "@/lib/events/substrate/offer";
import { getEventHandler } from "@/lib/events/substrate/registry";
import { pickWeightedIndex, seededRoll } from "@/lib/events/substrate/rng";
import { sweepExpired } from "@/lib/events/substrate/sweep";
import type { ResolveEventHooks } from "@/lib/events/substrate/types";
import { isCharacterEligibleForOffer } from "@/lib/events/substrate/cooldown";
import { logger } from "@/lib/observability/logger";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { filterEligibleTemplates } from "./weighting";
import type { CharacterEventContext } from "./eligibility";
import { matchesEligibility } from "./eligibility";
import {
  broadcastMatchesCharacter,
  findDueBroadcast,
  loadBroadcastLedger,
  markBroadcastFired,
  supersedePendingEventForBroadcast,
} from "./broadcast";
import { notifyPlayerEventOffered, notifyPlayerEventResolved } from "./notifications";
import { processDebateChallenges } from "@/lib/debate/processDebateChallenges";
import { resolvePresidentialPolicyDebate } from "@/lib/debate/presidentialPolicyDebates";
import { sweepExpiredDebates } from "@/lib/debate/debateSessionLifecycle";
import { makeSeededRng } from "@/lib/events/substrate/rng";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

/** Eligibility maps are loaded per chunk to bound query sizes; all player characters are processed. */
const CHARACTER_CHUNK_SIZE = 200;

export interface PlayerRandomEventsTurnResult {
  swept: number;
  offered: number;
  skippedOffers: number;
  /** Characters for whom no event at all was eligible, even from the generic pool. */
  exhaustedOffers?: number;
}

interface CharacterEligibilityMaps {
  inElection: Set<string>;
  holdsOffice: Set<string>;
  isCeo: Set<string>;
  /** CEO character ID → ownership fraction (0–1) */
  ceoOwnershipFraction: Map<string, number>;
}

async function loadApprovedDefinitions(db: Db): Promise<EventDefinition[]> {
  return getEventDefinitionsCollection(db)
    .find({ status: "approved", kind: { $not: /^worldEvents\./ } })
    .toArray();
}

async function loadEligibilityMaps(
  db: Db,
  characterIds: Character["_id"][]
): Promise<CharacterEligibilityMaps> {
  if (characterIds.length === 0) {
    return {
      inElection: new Set(),
      holdsOffice: new Set(),
      isCeo: new Set(),
      ceoOwnershipFraction: new Map(),
    };
  }

  const [candidacies, officials, ceoCorps] = await Promise.all([
    electionCandidatesCollection<Document>(db)
      .find({ characterId: { $in: characterIds }, status: "active" })
      .project({ characterId: 1 })
      .toArray(),
    electedOfficialsCollection<Document>(db)
      .find({ characterId: { $in: characterIds } })
      .project({ characterId: 1 })
      .toArray(),
    corporationsCollection(db)
      .find({ ceoId: { $in: characterIds } })
      .project({ ceoId: 1, totalShares: 1, shareholders: 1 })
      .toArray(),
  ]);

  const ceoOwnershipFraction = new Map<string, number>();
  for (const corp of ceoCorps) {
    const ceoIdStr = (corp.ceoId as { toString(): string }).toString();
    const totalShares: number = (corp.totalShares as number) ?? 0;
    if (totalShares <= 0) continue;
    const shareholders =
      (corp.shareholders as Array<{ characterId?: { toString(): string }; shares: number }>) ?? [];
    const ceoEntry = shareholders.find((s) => s.characterId?.toString() === ceoIdStr);
    const ceoShares: number = ceoEntry?.shares ?? 0;
    ceoOwnershipFraction.set(ceoIdStr, ceoShares / totalShares);
  }

  return {
    inElection: new Set(
      candidacies.map((c) => (c.characterId as { toString(): string }).toString())
    ),
    holdsOffice: new Set(
      officials.map((o) => (o.characterId as { toString(): string }).toString())
    ),
    isCeo: new Set(ceoCorps.map((c) => (c.ceoId as { toString(): string }).toString())),
    ceoOwnershipFraction,
  };
}

function buildCharacterContext(
  character: Character,
  maps: CharacterEligibilityMaps
): CharacterEventContext {
  const id = character._id.toString();
  const isInElection = maps.inElection.has(id);
  const holdsOffice = maps.holdsOffice.has(id);
  return {
    characterId: character._id,
    countryId: character.countryId,
    isInElection,
    isPolitician: holdsOffice || isInElection,
    isCeo: maps.isCeo.has(id),
    ceoOwnershipFraction: maps.ceoOwnershipFraction.get(id),
  };
}

function buildResolveHooks(
  userIdByCharacterId: Map<string, Character["userId"]>
): ResolveEventHooks {
  return {
    onResolved: async (instance, ctx) => {
      const userId = userIdByCharacterId.get(instance.scopeId.toString());
      if (!userId) {
        return;
      }
      await notifyPlayerEventResolved(userId, instance, ctx);
    },
  };
}

/**
 * Sweep expired instances, notifying each instance's owner. Loads the
 * owning characters before sweeping so timeout notifications always have a
 * userId to target (turn phase and cron share this path).
 */
async function sweepExpiredWithNotifications(
  db: Db,
  currentTurn: number,
  treasuryCashLedgerEnabled = false
): Promise<ReturnType<typeof sweepExpired>> {
  const userIdByCharacterId = new Map<string, Character["userId"]>();
  const resolveHooks = buildResolveHooks(userIdByCharacterId);

  const pending = await getEventInstancesCollection(db)
    .find({
      status: "pending",
      $or: [
        { expiresAtRealtimeMs: { $lte: Date.now() } },
        { expiresAtTurn: { $lte: currentTurn } },
      ],
    })
    .toArray();

  if (pending.length > 0) {
    const chars = await charactersCollection(db)
      .find({ _id: { $in: pending.map((p) => p.scopeId) } })
      .project({ _id: 1, userId: 1 })
      .toArray();
    for (const c of chars) {
      userIdByCharacterId.set(c._id.toString(), c.userId);
    }
  }

  return sweepExpired(db, currentTurn, Date.now(), resolveHooks, treasuryCashLedgerEnabled);
}

/**
 * Per-turn PREE driver: sweep expired instances, then optionally offer one
 * event per eligible character when the feature flag is on.
 */
/** The random event options a world's config sets; absent reads off. */
export function preeConfigFlags(
  config: Pick<GameConfig, "treasuryCashLedgerEnabled"> | null | undefined
): { treasuryCashLedgerEnabled: boolean } {
  return { treasuryCashLedgerEnabled: config?.treasuryCashLedgerEnabled === true };
}

export async function processPlayerRandomEventsTurn(
  db: Db,
  currentTurn: number,
  preloaded?: {
    playerRandomEventsEnabled?: boolean;
    treasuryCashLedgerEnabled?: boolean;
    /** In-game year for era gating (minYear/maxYear on definitions). Omit = no era filtering. */
    currentYear?: number;
  }
): Promise<PlayerRandomEventsTurnResult> {
  await processLotteryAnnuities(db, currentTurn);
  await resolvePresidentialPolicyDebate(db, currentTurn, new Date());
  const sweepResult = await sweepExpiredWithNotifications(
    db,
    currentTurn,
    preloaded?.treasuryCashLedgerEnabled
  );

  const offersEnabled = await isPlayerRandomEventsEnabled(preloaded);
  if (!offersEnabled) {
    return { swept: sweepResult.swept.length, offered: 0, skippedOffers: 0 };
  }

  // Election debates: roll challenges and resolve overdue debates before offering
  // normal events. Participants are excluded from the offer loop so a debate can
  // never collide with a standard random event (the "supersede" rule).
  const debateParticipants = (await processDebateChallenges(db, currentTurn, new Date()))
    .participantCharacterIds;

  const definitions = await loadApprovedDefinitions(db);
  if (definitions.length === 0) {
    return { swept: sweepResult.swept.length, offered: 0, skippedOffers: 0 };
  }

  // Broadcast events (moon landing, Wall falls, …): when the in-game year
  // enters a broadcast definition's window, it is offered to EVERY matching
  // character this turn instead of the per-character weighted pick. Fires at
  // most once per world; at most one broadcast per turn.
  let broadcastDef: EventDefinition | null = null;
  if (preloaded?.currentYear != null) {
    const broadcastLedger = await loadBroadcastLedger(db);
    broadcastDef = findDueBroadcast(definitions, broadcastLedger, preloaded.currentYear);
    if (broadcastDef) {
      await markBroadcastFired(db, broadcastDef.kind, currentTurn);
    }
  }
  const broadcastPreset = broadcastDef ? await getGameStatePresetOrDefault(db) : undefined;

  let offered = 0;
  let skippedOffers = 0;
  let exhaustedOffers = 0;

  // Walk every player character in chunks — a hard cap here would silently
  // exclude everyone past the cap from ever receiving events.
  const cursor = charactersCollection(db)
    .find({ userId: { $exists: true } }, { projection: { _id: 1, userId: 1, countryId: 1 } })
    .batchSize(CHARACTER_CHUNK_SIZE);

  let chunk: Character[] = [];
  const processChunk = async () => {
    if (chunk.length === 0) {
      return;
    }
    const characterIds = chunk.map((character) => character._id);
    const [maps, pendingInstances, cooldownLedgers] = await Promise.all([
      loadEligibilityMaps(db, characterIds),
      getEventInstancesCollection(db)
        .find({ scope: "character", scopeId: { $in: characterIds }, status: "pending" })
        .toArray(),
      getEventCooldownLedgerCollection(db)
        .find({ scope: "character", scopeId: { $in: characterIds } })
        .toArray(),
    ]);
    const pendingByCharacter = new Map(
      pendingInstances.map((instance) => [String(instance.scopeId), instance])
    );
    const cooldownByCharacter = new Map(
      cooldownLedgers.map((ledger) => [String(ledger.scopeId), ledger])
    );
    for (const character of chunk) {
      // A character locked into an election debate this pass doesn't also get a
      // standard event (debate supersedes).
      if (debateParticipants.has(character._id.toString())) {
        skippedOffers++;
        continue;
      }
      const result = await offerEventToCharacter(
        db,
        character,
        currentTurn,
        definitions,
        maps,
        pendingByCharacter.get(String(character._id)),
        cooldownByCharacter.get(String(character._id)) ?? null,
        preloaded?.currentYear,
        broadcastDef,
        broadcastPreset,
        preloaded?.treasuryCashLedgerEnabled
      );
      if (result === "offered") {
        offered++;
      } else if (result === "exhausted") {
        exhaustedOffers++;
        skippedOffers++;
      } else {
        skippedOffers++;
      }
    }
    chunk = [];
  };

  for await (const character of cursor) {
    chunk.push(character);
    if (chunk.length >= CHARACTER_CHUNK_SIZE) {
      await processChunk();
    }
  }
  await processChunk();

  if (exhaustedOffers > 0) {
    logger.warn("pree", "player random events pool exhausted", {
      turn: currentTurn,
      year: preloaded?.currentYear,
      exhaustedOffers,
    });
  }
  return { swept: sweepResult.swept.length, offered, skippedOffers, exhaustedOffers };
}

async function offerEventToCharacter(
  db: Db,
  character: Character,
  currentTurn: number,
  definitions: EventDefinition[],
  maps: CharacterEligibilityMaps,
  pendingInstance: EventInstance | undefined,
  ledger: EventCooldownLedger | null,
  currentYear?: number,
  broadcastDef?: EventDefinition | null,
  broadcastPreset?: string,
  treasuryCashLedgerEnabled = false
): Promise<"offered" | "skipped" | "exhausted"> {
  const characterCtx = buildCharacterContext(character, maps);

  // A firing broadcast supersedes the normal flow for every character it
  // reaches (country match + eligibility), and bypasses the global spacing
  // cooldown — a once-per-world moment shouldn't skip people for recently
  // having had an event. A pending event doesn't block it either: it is
  // superseded (auto-resolved on its default option) so the moment lands.
  const useBroadcast =
    broadcastDef != null &&
    broadcastMatchesCharacter(broadcastDef, characterCtx) &&
    matchesEligibility(characterCtx, broadcastDef.eligibility) &&
    !(
      broadcastDef.excludeEligibility &&
      broadcastDef.excludeEligibility.length > 0 &&
      matchesEligibility(characterCtx, broadcastDef.excludeEligibility)
    );

  if (pendingInstance) {
    if (!useBroadcast) {
      return "skipped";
    }
    const cleared = await supersedePendingEventForBroadcast(
      db,
      pendingInstance,
      currentTurn,
      broadcastPreset,
      treasuryCashLedgerEnabled
    );
    if (!cleared) {
      return "skipped";
    }
  }

  if (!useBroadcast && !isCharacterEligibleForOffer(ledger, currentTurn)) {
    return "skipped";
  }

  let pickedDefinition: EventDefinition;
  if (useBroadcast) {
    pickedDefinition = broadcastDef;
  } else {
    let eligible = filterEligibleTemplates(
      definitions,
      characterCtx,
      ledger,
      currentTurn,
      currentYear
    );
    if (eligible.length === 0) {
      // Dated packs have run out for this character. The undated modern pool
      // keeps the world moving, even if it repeats a recent kind.
      eligible = filterEligibleTemplates(
        definitions,
        characterCtx,
        ledger,
        currentTurn,
        currentYear,
        {
          unboundedOnly: true,
          ignoreKindCooldown: true,
        }
      );
    }
    if (eligible.length === 0) {
      return "exhausted";
    }
    const offerRoll = seededRoll(character._id.toHexString(), currentTurn, "pree", "offer");
    pickedDefinition = eligible[pickWeightedIndex(eligible, offerRoll)].definition;
  }

  const handler = getEventHandler(pickedDefinition.kind);
  if (!handler) {
    return "skipped";
  }

  const outcomeRoll = seededRoll(
    character._id.toHexString(),
    currentTurn,
    pickedDefinition.kind,
    "outcome"
  );
  const rawPayload = handler.buildPayload
    ? await handler.buildPayload({ db, character, currentTurn, definition: pickedDefinition })
    : {};

  if (rawPayload === null) {
    return "skipped";
  }
  const payload = rawPayload;

  let instance;
  try {
    instance = await offerEvent(db, {
      kind: pickedDefinition.kind,
      scope: "character",
      scopeId: character._id,
      definitionVersion: pickedDefinition.version,
      roll: outcomeRoll,
      payload,
      offeredAtTurn: currentTurn,
      expiresAtRealtimeMs: computeExpiresAtRealtimeMs(),
      // Turn-based companion window. Without it a headless run never expires
      // anything (24h wall-clock never elapses across a fast sim), so the first
      // offer holds the character's only pending slot for the whole run.
      expiresAtTurn: computeExpiresAtTurn(currentTurn),
    });
  } catch (error) {
    // Lost a race for the pending slot (e.g. a superseded event resolved
    // concurrently, or another producer offered first) — skip, not fatal.
    if (error instanceof ActiveEventConflictError) {
      return "skipped";
    }
    throw error;
  }

  await notifyPlayerEventOffered(character.userId, pickedDefinition, instance);
  return "offered";
}

/** Realtime sweep for cron — resolves expired instances without offering new events. */
export async function sweepPlayerRandomEventsRealtime(
  db: Db,
  currentTurn: number
): Promise<number> {
  const result = await sweepExpiredWithNotifications(db, currentTurn);
  // Also auto-resolve debates whose strategy-pick deadline has passed.
  await sweepExpiredDebates(db, new Date(), makeSeededRng(`debate-sweep-rt:${currentTurn}`));
  return result.swept.length;
}
