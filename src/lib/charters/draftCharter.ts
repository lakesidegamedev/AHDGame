import { conflict } from "@/lib/api/errors";
import { afterCommit } from "@/lib/db/sessionDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
/**
 * Party founders draft an identity for three eligible human signatories.
 * draftCharter protects existing names and abbreviations, while an explicit
 * empty 1991 player start permits absent historical party identities.
 */
import { supportsNoStartingParties } from "@/lib/admin/startingPartiesPresets";
import { isSoloCharterTestingEnabled } from "@/lib/deploymentIdentity";
import type { Db, ObjectId } from "mongodb";
import { ObjectId as ObjectIdCtor } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type {
  FoundingCohortPick,
  PartyCharter,
  PartyCharterPlatform,
} from "@/lib/db/types/partyCharter";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { clampPlatform } from "./overtonGuardrails";
import { computeCharterDeadline, computeCharterDeadlineTurn } from "./charterDeadlines";
import { adjacentStates } from "@/lib/constants/stateAdjacency";
import { politicalParties as usParties } from "@/lib/seeds/reference/politicalParties";
import { ukParties } from "@/lib/countries/uk/data/ukParties";
import { deParties } from "@/lib/countries/de/data/deParties";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { getEnabledCountryIdsFromDb } from "@/lib/countryAccess";
import { retainsDefaultPartyNameReservation } from "./rules/defaultNameReservation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";
import { statesCollection } from "@/lib/db/repositories/states";
import { isRpMode } from "@/lib/world/rp/rpModeManifest";
import {
  clampStatesRequired,
  resolveRpFounderRequirement,
} from "@/lib/world/rp/rpSmallCountryScaling";

export { clampStatesRequired };

/**
 * Names + abbreviations reserved for preset-gated default parties (e.g.
 * "Ulster Unionist Party" / UUP, "Partei des Demokratischen Sozialismus"
 * / PDS, "Reform UK" / RUK). Even when the gated default isn't currently
 * seeded for the active preset, the name is held back so a player can't
 * mint a custom party that would collide with the default on a future
 * preset switch, except an explicit 1991 empty start in a player country
 * (which would otherwise create a duplicate-name row when
 * `ensureDefaultParties` runs).
 */
const PRESET_RESERVED_DEFAULTS: ReadonlyArray<{
  countryId: string;
  name: string;
  abbreviation: string;
}> = [...usParties, ...ukParties, ...deParties, ...jpParties]
  .filter((seed) => seed.validForPresets)
  .map((seed) => ({
    countryId: seed.countryId,
    name: seed.name,
    abbreviation: seed.abbreviation,
  }));

/**
 * Phase 6: create a new charter draft.
 *
 * Founders are 3 human characterIds (each must have an owning `userId`;
 * NPPs never qualify). The draft starts in `pending-signatures`; the founder
 * matching `proposedBy` auto-signs. Founders are keyed by characterId so one
 * user can hold multiple slots via different characters.
 *
 * Not idempotent: caller must not double-submit; this always inserts a row.
 */
export interface DraftCharterInput {
  countryId: CountryId;
  proposedName: string;
  proposedAbbr: string;
  /** Exactly 3 unique founder characterIds in full mode, or 2 in RP mode. */
  foundersCharacterIds: ObjectId[];
  /** Initial platform; clamped to Overton bounds at insertion. */
  platform: PartyCharterPlatform;
  /** CharacterId of the player creating the draft. Must be in `foundersCharacterIds`. */
  proposedBy: ObjectId;
  /**
   * F4 founding-cohort picks set by the chair. Optional — absent
   * triggers legacy 5-in-home-state behavior at ratification. Each
   * pick's stateId is validated against
   * `[proposerHomeState, ...adjacentStates(country, proposerHomeState)]`
   * and rejected otherwise.
   */
  foundingCohort?: [FoundingCohortPick, FoundingCohortPick];
  /** Override world region mode (tests). Defaults to gameState.regionMode. */
  regionMode?: "full" | "rp";
  /** Override active human player count in the country (tests). */
  activeHumanPlayers?: number;
  now?: Date;
  /** Override the current game turn (tests). Defaults to gameState.currentTurn. */
  currentTurn?: number;
}

export type DraftCharterResult =
  | { ok: true; charterId: ObjectId }
  | {
      ok: false;
      reason:
        | "founders-not-3"
        | "founders-not-2"
        | "founders-not-1"
        | "founders-not-unique"
        | "proposer-not-founder"
        | "founder-not-found"
        | "founder-wrong-country"
        | "founder-not-human"
        | "founder-not-adjacent"
        | "name-taken"
        | "abbreviation-taken"
        | "cohort-state-not-adjacent";
    };

/** Pure helper returning the required unique human founder count for a party charter. */
export function requiredCharterFounders(opts: {
  regionMode?: "full" | "rp";
  soloTesting?: boolean;
  activeHumanPlayers?: number | null;
}): { min: number; max: number; required: number } {
  if (opts.soloTesting) return { min: 1, max: 3, required: 3 };
  const requirement = resolveRpFounderRequirement({
    regionMode: opts.regionMode,
    activeHumanPlayers: opts.activeHumanPlayers,
  });
  return {
    min: requirement.minFounders,
    max: requirement.minFounders,
    required: requirement.minFounders,
  };
}

export async function draftCharter(input: DraftCharterInput, db: Db): Promise<DraftCharterResult> {
  try {
    return await withAtomicResult(db, (db) => draftCharterInTransaction(input, db));
  } catch (error) {
    const duplicate = error as { code?: number; keyPattern?: Record<string, number> };
    if (duplicate?.code === 11000) {
      if (duplicate.keyPattern?.proposedName === 1) {
        throw conflict("A party or active charter already uses this name", {
          reason: "name-taken",
        });
      }
      if (duplicate.keyPattern?.proposedAbbr === 1) {
        throw conflict("A party or active charter already uses this abbreviation", {
          reason: "abbreviation-taken",
        });
      }
    }
    throw error;
  }
}

async function draftCharterInTransaction(
  input: DraftCharterInput,
  db: Db
): Promise<DraftCharterResult> {
  const founders = input.foundersCharacterIds;
  const gsModeDoc =
    input.regionMode !== undefined
      ? null
      : ((await gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { regionMode: 1 } }
        )) as (GameState & { regionMode?: "full" | "rp" }) | null);
  const regionMode: "full" | "rp" | undefined = input.regionMode ?? gsModeDoc?.regionMode;
  const activeHumanPlayers =
    input.activeHumanPlayers !== undefined
      ? input.activeHumanPlayers
      : isRpMode(regionMode)
        ? await charactersCollection(db).countDocuments({
            countryId: input.countryId,
            userId: { $exists: true, $type: "objectId" },
          })
        : null;
  const founderRequirement = resolveRpFounderRequirement({
    regionMode,
    activeHumanPlayers,
  });
  const founderReq = requiredCharterFounders({
    regionMode,
    soloTesting: isSoloCharterTestingEnabled(),
    activeHumanPlayers,
  });
  const founderCountOk = founders.length >= founderReq.min && founders.length <= founderReq.max;
  if (!founderCountOk) {
    return { ok: false, reason: founderRequirement.reasonCode };
  }
  const seen = new Set<string>();
  for (const cid of founders) {
    const key = cid.toString();
    if (seen.has(key)) return { ok: false, reason: "founders-not-unique" };
    seen.add(key);
  }
  if (!founders.some((c) => c.equals(input.proposedBy))) {
    return { ok: false, reason: "proposer-not-founder" };
  }

  // Phase 6 closeout — every founder character must exist, be owned by a
  // real `userId` (humans only), and belong to the charter's country.
  // Also load `homeState` so founder adjacency and the F4 founding-cohort
  // picks can be validated against the proposer's adjacency.
  const founderCharacters = await charactersCollection(db)
    .find({ _id: { $in: founders } })
    .project<{
      _id: ObjectId;
      userId: ObjectId | null | undefined;
      countryId: string;
      homeState: string;
    }>({
      _id: 1,
      userId: 1,
      countryId: 1,
      homeState: 1,
    })
    .toArray();
  const foundIds = new Set(founderCharacters.map((c) => c._id.toString()));
  for (const cid of founders) {
    if (!foundIds.has(cid.toString())) return { ok: false, reason: "founder-not-found" };
  }
  if (founderCharacters.some((c) => !c.userId)) {
    return { ok: false, reason: "founder-not-human" };
  }
  if (founderCharacters.some((c) => c.countryId !== input.countryId)) {
    return { ok: false, reason: "founder-wrong-country" };
  }

  // Founder adjacency: every co-founder must live in the
  // proposer's home state or a state adjacent to it — the party's founding
  // trio is geographically anchored the same way the F4 NPP cohort is.
  // Skipped when the proposer has no homeState (legacy seed data), matching
  // the cohort fallback below. A co-founder with no homeState cannot be
  // placed and is rejected.
  const effectiveStatesRequired = isRpMode(regionMode)
    ? clampStatesRequired(
        COUNTRY_CLIENT_CONFIGS[input.countryId]?.partyCreationNPPs.statesRequired ?? 1,
        await statesCollection(db).countDocuments({ countryId: input.countryId })
      )
    : null;
  const proposer = founderCharacters.find((c) => c._id.equals(input.proposedBy));
  const proposerHomeState = proposer?.homeState || null;
  const allowedFounderStates = proposerHomeState
    ? effectiveStatesRequired === 1
      ? new Set<string>([proposerHomeState])
      : new Set<string>([proposerHomeState, ...adjacentStates(input.countryId, proposerHomeState)])
    : null;
  if (allowedFounderStates) {
    for (const c of founderCharacters) {
      if (c._id.equals(input.proposedBy)) continue;
      if (!c.homeState || !allowedFounderStates.has(c.homeState)) {
        return { ok: false, reason: "founder-not-adjacent" };
      }
    }
  }

  const name = input.proposedName.trim().normalize();
  const upperAbbr = input.proposedAbbr.trim().normalize().toUpperCase();
  const collation = { locale: "en", strength: 2, normalization: true };
  const livePartyConflict = await politicalPartiesCollection(db).findOne(
    { countryId: input.countryId, $or: [{ name }, { abbreviation: upperAbbr }] },
    { projection: { name: 1, abbreviation: 1 }, collation }
  );
  if (livePartyConflict) {
    return {
      ok: false,
      reason:
        livePartyConflict.abbreviation?.normalize().toUpperCase() === upperAbbr
          ? "abbreviation-taken"
          : "name-taken",
    };
  }
  const liveCharterConflict = await partyChartersCollection(db).findOne(
    {
      countryId: input.countryId,
      status: { $in: ["draft", "pending-signatures", "founder-replacement"] },
      $or: [{ proposedName: name }, { proposedAbbr: upperAbbr }],
    },
    { projection: { proposedName: 1, proposedAbbr: 1 }, collation }
  );
  if (liveCharterConflict) {
    return {
      ok: false,
      reason:
        liveCharterConflict.proposedAbbr?.normalize().toUpperCase() === upperAbbr
          ? "abbreviation-taken"
          : "name-taken",
    };
  }

  const reservedConflict = PRESET_RESERVED_DEFAULTS.find(
    (r) =>
      r.countryId === input.countryId &&
      (r.name.toLowerCase() === name.toLowerCase() || r.abbreviation.toUpperCase() === upperAbbr)
  );
  let reservationGame:
    Pick<GameState, "preset" | "startingPartiesMode" | "currentTurn"> | null | undefined;
  if (reservedConflict) {
    reservationGame = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, startingPartiesMode: 1, currentTurn: 1 } }
    );
    const emptyStart =
      supportsNoStartingParties(reservationGame?.preset) &&
      reservationGame?.startingPartiesMode === "none";
    const playerCountry =
      emptyStart && (await getEnabledCountryIdsFromDb(db)).includes(input.countryId);
    if (
      retainsDefaultPartyNameReservation({
        preset: reservationGame?.preset,
        startingPartiesMode: reservationGame?.startingPartiesMode,
        playerCountry,
      })
    ) {
      if (reservedConflict.abbreviation.toUpperCase() === upperAbbr) {
        return { ok: false, reason: "abbreviation-taken" };
      }
      return { ok: false, reason: "name-taken" };
    }
  }

  // F4 founding-cohort validation. Each pick's stateId must be either the
  // proposer's home state or an adjacent state (same allowed set as the
  // founder check above). Same-state double-up is allowed (two NPPs in one
  // state). Absent cohort → legacy 5-in-home-state path at ratification,
  // no validation needed. If the proposer has no homeState (legacy seed
  // data), enforcement is skipped — the cohort is stored as-is and
  // ratification applies whatever fallback is appropriate.
  if (input.foundingCohort && allowedFounderStates) {
    for (const pick of input.foundingCohort) {
      if (!allowedFounderStates.has(pick.stateId)) {
        return { ok: false, reason: "cohort-state-not-adjacent" };
      }
    }
  }

  const now = input.now ?? new Date();
  const expiresAt = computeCharterDeadline(now);
  // Turn-based mirror so expiry freezes on pause. Read from gameState when not
  // injected; null when unavailable (legacy/test) → server falls back to the Date.
  const currentTurn =
    input.currentTurn ??
    reservationGame?.currentTurn ??
    (
      await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne({
        _id: "current",
      })
    )?.currentTurn ??
    null;
  const expiresOnTurn = currentTurn != null ? computeCharterDeadlineTurn(currentTurn) : null;

  // Auto-sign the proposer's slot at draft creation. Other founders need
  // to explicitly sign / reject via the lifecycle commands.
  const signatures = founders.map((characterId) => {
    if (characterId.equals(input.proposedBy)) {
      return { characterId, signedAt: now };
    }
    return { characterId };
  });

  const charter: PartyCharter = {
    _id: new ObjectIdCtor(),
    countryId: input.countryId,
    partyId: null,
    proposedName: name,
    proposedAbbr: upperAbbr,
    foundersCharacterIds: founders,
    pendingFounderSlots: 0,
    platform: clampPlatform(input.platform),
    signatures,
    status: "pending-signatures",
    createdAt: now,
    expiresAt,
    expiresOnTurn,
    ...(input.foundingCohort ? { foundingCohort: input.foundingCohort } : {}),
    updatedAt: now,
  };

  await partyChartersCollection(db).insertOne(charter);

  // Notify each non-proposer founder that they've been invited. The
  // proposer is already auto-signed, so they don't need a nudge.
  // Notification is non-fatal — `createNotification` swallows errors.
  await afterCommit(db, async () => {
    try {
      const { createNotification } = await import("@/lib/notifications");
      for (const c of founderCharacters) {
        if (c._id.equals(input.proposedBy)) continue;
        if (!c.userId) continue;
        await createNotification({
          userId: c.userId,
          type: "charter_invited",
          title: `You were named as a founder of ${name}`,
          message: `Open the charter to sign or reject. All ${founders.length === 1 ? "one" : founders.length === 2 ? "two" : "three"} founders must sign before the party is ratified.`,
          metadata: {
            charterId: charter._id.toString(),
            characterId: c._id.toString(),
            proposedAbbr: upperAbbr,
            countryId: input.countryId,
            href: `/charters/${charter._id.toString()}`,
          },
        });
      }
    } catch {
      /* non-fatal */
    }
  });

  // A solo charter (sandbox testing only) is fully signed by the proposer's
  // auto-signature, so ratify now instead of waiting for a second sign call.
  if (signatures.every((sig) => sig.signedAt)) {
    const { ratifyCharter } = await import("./ratifyCharter");
    await ratifyCharter(charter._id, db, now);
  }

  return { ok: true, charterId: charter._id };
}
