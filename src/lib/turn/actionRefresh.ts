import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { deferAfterTurn, drainDeferredTurnWork } from "./deferredTurnWork";
import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Character, GameConfig } from "@/lib/db/types";
import type { LeadershipRole } from "@/lib/db/types/leadership";
import {
  applyNationalInfluenceTurn,
  applyPoliticalInfluenceDecay,
  calculateFavorabilityAboveThresholdPenalty,
  calculateInfamyFavorabilityDrain,
  calculateNationalInfluenceGain,
  executivePartyInfluenceDecayMultiplier,
  NPP_POLITICAL_INFLUENCE_FLOOR,
} from "@shared/constants/formulas";
import { energyActionLimits, applyTurnDrift } from "@/lib/stats/statDrift";
import { applyDebateDecay } from "@/lib/stats/debateDecay";
import {
  STAT_MIN,
  ACTION_HOARD_PENALTY,
  MIN_BASE_ACTIONS_PER_TURN,
} from "@/lib/stats/statsConstants";
import {
  CABINET_OFFICE_TYPES,
  cabinetOfficeTypeForCountry,
  resolveOfficeActionBonus,
} from "@/lib/actions/officeActionBonus";
import { resolveOfficeActionBonusForType } from "@/lib/actions/officeBonusRegistry";
import {
  JUSTICE_ACTION_BONUS,
  resolveLeadershipActionBonus,
  resolvePositionNiBonus,
} from "@/lib/actions/positionNiBonus";
import type { CountryId } from "@/lib/constants/countries";

import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { awardOfficeHolderAchievements } from "@/lib/achievements/officeHolders";
import { logger } from "../observability/logger";
import { appendActionGrantLog } from "./actionGrantLog";
import { runInLanes } from "./settlementLanes";
import { TurnMustStopError } from "./turnMustStop";
import {
  observeGovernmentAccountability,
  memberAccountabilityDrain,
  type NationalExecutiveParty,
  type AccountabilityGovernmentRows,
} from "@/lib/government/accountability";
import {
  loadCeoCandidates,
  loadOppositionRoles,
  loadOrgHeadIds,
  loadPresidingOfficerRoles,
  resolveCeoNiTier,
} from "./actionRefreshRoles";
import { loadPartyChairOrganizations } from "@/lib/actions/positionNiBonus/partyChair";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { Document } from "mongodb";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
/*
 * Fallback if `gameConfig.chairActionBonus` is missing on legacy configs.
 * The per-country config in `countries.ts` sets each centralBankChair office
 * to 3 - keep this in sync if that changes.
 */
const DEFAULT_CHAIR_ACTION_BONUS = 3;
const ACTOR_STAT_PHASE = "actor-stat-refresh";
const NPP_DECAY_PENDING = "npp-decay-pending";
const NPP_DECAY_APPLIED = "npp-decay-applied";
let accountabilityBarrier: Promise<void> | undefined;

function shallowEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }
  const leftFields = Object.entries(left);
  const rightFields = Object.entries(right);
  return (
    leftFields.length === rightFields.length &&
    leftFields.every(([key, value]) => Object.is(value, (right as Record<string, unknown>)[key]))
  );
}
/*
 * Hoarding penalty: when a character sits above 100 unspent actions they lose
 * 4 per turn, effectively capping long-term stockpiling at ~150 equilibrium
 * (4 base + hoard penalty cancels at 100 + 4/4 * 50 = 150).
 * This prevents players from banking actions across months and then spending
 * them all in a single burst to dominate an election cycle.
 */

/**
 * Refresh actions and apply stat updates for all characters each turn.
 * - Actions: base + office bonus + chair, justice and chamber-leadership
 *   bonuses (stacked), capped by Energy; hoarding penalty above the threshold
 * - Political influence: decays 0.75% per turn (Campaign to maintain), faster
 *   for the party holding the national executive, scaled by its approval
 * - National influence: decays 1% per turn, then gains the state-influence
 *   term plus the position tier, so each role settles at 100 x its gain
 * - Infamy: 5% decay per turn
 * - Favorability: above-threshold penalty (stable at 60% or below)
 */
export async function processActionRefresh(
  characters: Character[],
  config: GameConfig | null,
  now: Date,
  turnNumber?: number,
  preloaded?: ReturnType<typeof preloadActionRefresh>
): Promise<void> {
  const { db, reads, observeAccountability } = await (preloaded ??
    preloadActionRefresh(await getDb(), characters, turnNumber));
  const executives = new Map<CountryId, NationalExecutiveParty>();
  const [preloadedActors, observedAccountability] = await Promise.allSettled([
    reads,
    observeAccountability(executives),
  ]);
  if (preloadedActors.status === "rejected") throw preloadedActors.reason;
  if (observedAccountability.status === "rejected") throw observedAccountability.reason;
  const { priorSettlement, roles, preloadedNpps, actors } = preloadedActors.value;
  const accountability = observedAccountability.value;
  const { turn, worldId, applied, pendingNppDecay, receiptId } = priorSettlement;
  const { cabinetRows, chairRows } = roles;
  if (applied && !pendingNppDecay) return;

  const nppOps = buildDecayNppOps(executives, accountability, preloadedNpps, { worldId, turn });
  const actorOps = buildActorStatUpdates(actors, config, now, turn, {
    ...roles,
    executives,
    accountability,
  });
  // Keep the character grant atomic and resume interrupted NPP lanes from its receipt.
  const result = pendingNppDecay
    ? NPP_DECAY_PENDING
    : await withTurnValueSettlement(db, ACTOR_STAT_PHASE, turn, async (txDb) => {
        if (actorOps.length > 0) {
          await charactersCollection(txDb).bulkWrite(actorOps, { ordered: false });
        }
        await afterCommit(txDb, async () => {
          deferAfterTurn("actionRefresh:officeHolderAchievements", async () => {
            await awardOfficeHolderAchievements(unboundDb(txDb), actors, {
              cabinetRows,
              chairRows,
            });
          });
        });
        return nppOps.length ? NPP_DECAY_PENDING : undefined;
      });
  if (result !== NPP_DECAY_PENDING) return;
  try {
    const laneCount = Math.min(4, nppOps.length);
    const lanes = Array.from({ length: laneCount }, (_, index) =>
      nppOps.slice(
        Math.floor((index * nppOps.length) / laneCount),
        Math.floor(((index + 1) * nppOps.length) / laneCount)
      )
    );
    const npps = nppsCollection<Document>(db);
    await runInLanes(lanes, lanes.length, async (ops) => {
      await npps.bulkWrite(ops, { ordered: false });
    });
    const moves = bankMoneyMovesCollection<{ _id: string; result: string }>(db);
    if (typeof moves.updateOne === "function") {
      await moves.updateOne(
        { _id: receiptId, result: NPP_DECAY_PENDING },
        { $set: { result: NPP_DECAY_APPLIED } }
      );
    }
  } catch (error) {
    throw new TurnMustStopError("actionRefresh", error);
  }
}

export async function preloadActionRefresh(
  db: Db,
  characters: readonly Character[],
  turnNumber?: number
) {
  const characterIds = characters.map((character) => character._id);
  // Preload all read-only role/accountability tables in parallel BEFORE
  // opening the settlement transaction (inside withTurnValueSettlement, the
  // bound session forces Promise.all queries to execute strictly serially).
  const cabinetSeatCharIds = characters
    .filter((c) => c.currentOffice && CABINET_OFFICE_TYPES.has(c.currentOffice.type))
    .map((c) => c._id);
  // Only accountability and formation reads depend on the earlier turn's repairs.
  const pendingAccountability = accountabilityBarrier;
  if (pendingAccountability) void drainDeferredTurnWork();
  const gamePromise = gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, preset: 1, resetWorldId: 1, worldEpochId: 1 } }
  );
  const priorSettlementPromise = gamePromise.then(async (game) => {
    const turn = turnNumber ?? game?.currentTurn ?? 0;
    const worldId = String(game?.resetWorldId ?? game?.worldEpochId ?? "legacy");
    const receiptId = `turn-value:${worldId}:${ACTOR_STAT_PHASE}:${turn}`;
    const previous = await bankMoneyMovesCollection<{
      _id: string;
      kind: string;
      phase: string;
      turn: number;
      worldId: string;
      status: string;
      result?: string;
    }>(db).findOne(
      { _id: receiptId },
      { projection: { kind: 1, phase: 1, turn: 1, worldId: 1, status: 1, result: 1 } }
    );
    if (
      previous &&
      (previous.kind !== "turn-value-settlement" ||
        previous.phase !== ACTOR_STAT_PHASE ||
        previous.turn !== turn ||
        previous.worldId !== worldId ||
        previous.status !== "applied")
    )
      throw new Error("Turn value settlement proof requires reconciliation");
    return {
      turn,
      worldId,
      receiptId,
      applied: previous != null,
      pendingNppDecay: previous?.result === NPP_DECAY_PENDING,
    };
  });
  const nppsPromise = nppsCollection<ActionRefreshNpp>(db)
    .find(
      { retiredAt: null },
      {
        projection: {
          _id: 1,
          countryId: 1,
          homeState: 1,
          party: 1,
          politicalInfluence: 1,
          favorability: 1,
          actionRefreshStamp: 1,
        },
      }
    )
    .toArray();
  const sharedRowsPromise: Promise<AccountabilityGovernmentRows> = Promise.all([
    electedOfficialsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            countryId: 1,
            officeType: 1,
            state: 1,
            party: 1,
            characterId: 1,
            nppId: 1,
            seatsHeld: 1,
          },
        }
      )
      .toArray(),
    Promise.resolve(pendingAccountability).then(() =>
      governmentFormationsCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              countryId: 1,
              status: 1,
              pmCharacterId: 1,
              pmNppId: 1,
              governingPartyId: 1,
              formationType: 1,
              coalitionPartyIds: 1,
              coalitionId: 1,
            },
          }
        )
        .toArray()
    ),
  ]).then(([officials, formations]) => ({ officials, formations }));
  const reads = Promise.all([
    priorSettlementPromise,
    centralBanksCollection(db)
      .find({ chairCharacterId: { $in: characterIds } }, { projection: { chairCharacterId: 1 } })
      .toArray(),
    supremeCourtSeatsCollection(db)
      .find(
        { justiceCharacterId: { $in: characterIds } },
        { projection: { justiceCharacterId: 1 } }
      )
      .toArray(),
    congressLeadersCollection(db)
      .find({ characterId: { $in: characterIds } }, { projection: { characterId: 1, role: 1 } })
      .toArray(),
    sharedRowsPromise.then((rows) => loadPresidingOfficerRoles(db, rows.officials)),
    getCabinetMembersCollection(db)
      .find(
        { characterId: { $in: characterIds } },
        { projection: { characterId: 1, countryId: 1, acting: 1 } }
      )
      .toArray(),
    sharedRowsPromise.then((rows) => loadOppositionRoles(db, rows)),
    loadCeoCandidates(db),
    loadOrgHeadIds(db),
    loadPartyChairOrganizations(db),
    sharedRowsPromise.then((rows) => {
      const cabinetIds = new Set(cabinetSeatCharIds.map(String));
      return rows.officials.filter(
        (official) => official.characterId && cabinetIds.has(String(official.characterId))
      ) as Array<{ characterId: ObjectId; officeType: string; countryId?: CountryId }>;
    }),
    nppsPromise,
    loadActorStats(db, characterIds),
  ]).then(
    ([
      priorSettlement,
      chairRows,
      justiceSeatRows,
      congressLeaderRows,
      presidingOfficerRows,
      cabinetRows,
      opposition,
      ceoCandidates,
      orgHeadIds,
      partyChairOrgs,
      electedRows,
      preloadedNpps,
      actors,
    ]) => ({
      priorSettlement,
      preloadedNpps,
      actors,
      roles: {
        chairRows,
        justiceSeatRows,
        congressLeaderRows,
        presidingOfficerRows,
        cabinetRows,
        opposition,
        ceoCandidates,
        orgHeadIds,
        partyChairOrgs,
        electedRows,
      },
    })
  );
  void reads.catch(() => undefined);

  return {
    db,
    reads,
    // Observation may schedule writes, so keep it inside actionRefresh.
    async observeAccountability(executives: Map<CountryId, NationalExecutiveParty>) {
      const [rows, game, npps] = await Promise.all([sharedRowsPromise, gamePromise, nppsPromise]);
      const accountability = await observeGovernmentAccountability(db, executives, rows, {
        game,
        characterParty: new Map(
          characters.map((character) => [String(character._id), character.party])
        ),
        nppParty: new Map(npps.map((npp) => [String(npp._id), npp.party])),
      });
      const barrier = new Promise<void>((resolve) => {
        deferAfterTurn("actionRefresh:accountabilityBarrier", async () => resolve());
      });
      accountabilityBarrier = barrier;
      void barrier.then(() => {
        if (accountabilityBarrier === barrier) accountabilityBarrier = undefined;
      });
      return accountability;
    },
  };
}

interface PreloadedActionRefreshRoles {
  executives: Map<CountryId, NationalExecutiveParty>;
  accountability: Awaited<ReturnType<typeof observeGovernmentAccountability>>;
  chairRows: Array<{ chairCharacterId?: ObjectId | null }>;
  justiceSeatRows: Array<{ justiceCharacterId?: ObjectId | null }>;
  congressLeaderRows: Array<{ characterId?: ObjectId | null; role: LeadershipRole }>;
  presidingOfficerRows: Awaited<ReturnType<typeof loadPresidingOfficerRoles>>;
  cabinetRows: Array<{ characterId?: ObjectId | null; countryId?: string; acting?: boolean }>;
  opposition: Awaited<ReturnType<typeof loadOppositionRoles>>;
  ceoCandidates: Awaited<ReturnType<typeof loadCeoCandidates>>;
  orgHeadIds: Awaited<ReturnType<typeof loadOrgHeadIds>>;
  partyChairOrgs: Awaited<ReturnType<typeof loadPartyChairOrganizations>>;
  electedRows: Array<{ characterId: ObjectId; officeType: string; countryId?: CountryId }>;
}

async function loadActorStats(db: Db, characterIds: ObjectId[]): Promise<Character[]> {
  return characterIds.length === 0
    ? []
    : await charactersCollection(db)
        .find(
          { _id: { $in: characterIds } },
          {
            projection: {
              userId: 1,
              countryId: 1,
              homeState: 1,
              party: 1,
              currentOffice: 1,
              stats: 1,
              statXp: 1,
              nationalInfluence: 1,
              politicalInfluence: 1,
              favorability: 1,
              infamy: 1,
              ceoNiTenure: 1,
              ceoNiTier: 1,
              roleActionBonus: 1,
              positionNiBonus: 1,
              politicalInfluenceDecayMultiplier: 1,
              debateDecayAnchor: 1,
            },
          }
        )
        .toArray();
}

function buildActorStatUpdates(
  characters: Character[],
  config: GameConfig | null,
  now: Date,
  currentTurn: number,
  preloaded: PreloadedActionRefreshRoles
) {
  const {
    executives,
    accountability,
    chairRows,
    justiceSeatRows,
    congressLeaderRows,
    presidingOfficerRows,
    cabinetRows,
    opposition,
    ceoCandidates,
    orgHeadIds,
    partyChairOrgs,
    electedRows,
  } = preloaded;
  /** Political-influence decay multiplier for a member of `party` in `countryId`. */
  const influenceDecayMultiplier = (countryId: string | undefined, party: string | undefined) => {
    const executive = countryId ? executives.get(countryId as CountryId) : undefined;
    return executive && party && executive.party === party
      ? executivePartyInfluenceDecayMultiplier(executive.approval)
      : 1;
  };
  const baseActionsPerTurn = Math.max(config?.baseActionsPerTurn ?? 0, MIN_BASE_ACTIONS_PER_TURN);
  const officeActionBonus = config?.officeActionBonus;
  const chairActionBonus = config?.chairActionBonus ?? DEFAULT_CHAIR_ACTION_BONUS;

  const chairCharacterIds = new Set(
    chairRows
      .map((b) => b.chairCharacterId)
      .filter((id): id is ObjectId => id != null)
      .map((id) => id.toString())
  );

  const seatedJusticeCharacterIds = new Set(
    justiceSeatRows
      .map((s) => s.justiceCharacterId)
      .filter((id): id is ObjectId => id != null)
      .map((id) => id.toString())
  );

  const leaderRolesByCharId = new Map<string, LeadershipRole[]>();
  for (const row of [...congressLeaderRows, ...presidingOfficerRows]) {
    if (!row.characterId) continue;
    const id = row.characterId.toString();
    const roles = leaderRolesByCharId.get(id) ?? [];
    roles.push(row.role);
    leaderRolesByCharId.set(id, roles);
  }

  const cabinetCountryByCharId = new Map<string, CountryId>();
  const actingOnlyCabinetIds = new Set<string>();
  const confirmedCabinetIds = new Set<string>();
  for (const m of cabinetRows) {
    if (!m.characterId) continue;
    const id = m.characterId.toString();
    cabinetCountryByCharId.set(id, m.countryId as CountryId);
    if (m.acting) actingOnlyCabinetIds.add(id);
    else confirmedCabinetIds.add(id);
  }
  for (const id of confirmedCabinetIds) actingOnlyCabinetIds.delete(id);

  // Keep the highest-bonus seat per character (handles multiple/duplicate seats).
  const seatTypeByCharId = new Map<string, string>();
  for (const row of electedRows) {
    const id = row.characterId.toString();
    const bonus = resolveOfficeActionBonusForType(row.officeType, officeActionBonus, row.countryId);
    const prev = seatTypeByCharId.get(id);
    const prevBonus = prev
      ? resolveOfficeActionBonusForType(prev, officeActionBonus, row.countryId)
      : -1;
    if (bonus > prevBonus) seatTypeByCharId.set(id, row.officeType);
  }

  const ops: {
    updateOne: {
      filter: Record<string, unknown>;
      update: { $set: Record<string, unknown> } | Array<{ $set: Record<string, unknown> }>;
    };
  }[] = [];

  for (const character of characters) {
    const charIdStrForOffice = character._id.toString();
    const cabinetCountry = cabinetCountryByCharId.get(charIdStrForOffice);
    let actionRefresh =
      baseActionsPerTurn +
      resolveOfficeActionBonus({
        currentOfficeType: character.currentOffice?.type,
        electedSeatOfficeType: seatTypeByCharId.get(charIdStrForOffice),
        isCabinetMember: cabinetCountry != null,
        cabinetOfficeType: cabinetCountry ? cabinetOfficeTypeForCountry(cabinetCountry) : undefined,
        officeActionBonus,
        countryId: character.countryId,
      });
    if (chairCharacterIds.has(charIdStrForOffice)) {
      actionRefresh += chairActionBonus;
    }
    const roleActionBonus =
      (seatedJusticeCharacterIds.has(charIdStrForOffice) ? JUSTICE_ACTION_BONUS : 0) +
      resolveLeadershipActionBonus({
        congressLeadershipRoles: leaderRolesByCharId.get(charIdStrForOffice),
        isOppositionLeader: opposition.leaderIds.has(charIdStrForOffice),
        isShadowCabinetMember: opposition.shadowCabinetIds.has(charIdStrForOffice),
      });
    actionRefresh += roleActionBonus;
    if (typeof actionRefresh !== "number" || isNaN(actionRefresh)) {
      logger.error("Turn", `Invalid actionRefresh for character ${character._id}`);
      continue;
    }

    // Energy raises the per-character action cap and hoard threshold. Unmigrated
    // characters (no Energy stat) fall back to the baseline 200/100 via STAT_MIN.
    const { cap: energyCap, threshold: energyThreshold } = energyActionLimits(
      character.stats?.energy ?? STAT_MIN
    );

    const currentInfluence = character.politicalInfluence ?? 0;
    /*
     * Political influence decays at 0.75% per turn, requiring
     * active campaigning to maintain. At equilibrium, continuous campaign actions
     * offset this decay. Members of the party holding the national executive
     * decay faster, 1.0x to 2.0x depending on the government's approval.
     */
    const newInfluence = applyPoliticalInfluenceDecay(
      currentInfluence,
      0,
      influenceDecayMultiplier(character.countryId, character.party)
    );

    const currentNational = character.nationalInfluence ?? 0;
    /*
     * National influence decays 1% per turn and gains the state-influence term
     * (negative below 25 state influence) plus the highest position tier, so
     * every role settles where gain equals decay, at 100 x gain. Leaving office
     * fades a reputation over roughly one House cycle.
     */
    const charIdStr = character._id.toString();
    const ceo = resolveCeoNiTier(
      ceoCandidates.get(charIdStr),
      character.ceoNiTenure ?? undefined,
      currentTurn
    );
    const positionNiBonus = resolvePositionNiBonus({
      currentOfficeType: character.currentOffice?.type,
      countryId: character.countryId,
      congressLeadershipRoles: leaderRolesByCharId.get(charIdStr),
      isSeatedJustice: seatedJusticeCharacterIds.has(charIdStr),
      isCentralBankChair: chairCharacterIds.has(charIdStr),
      cabinetCountryId: cabinetCountry,
      isActingCabinet: actingOnlyCabinetIds.has(charIdStr),
      ceoTier: ceo.tier,
      partyChairOrganization: partyChairOrgs.get(charIdStr),
      isOrgHead: orgHeadIds.has(charIdStr),
    });

    const nationalGain = calculateNationalInfluenceGain(currentInfluence) + positionNiBonus;
    const newNational = applyNationalInfluenceTurn(currentNational, nationalGain);

    const currentInfamy = character.infamy ?? 0;
    /*
     * Infamy decays 5% per turn (multiplied by 0.95), equivalent to a half-life
     * of ~14 turns (just under 3.5 game months). This models the news cycle  -
     * scandals fade over time unless the character does something else notorious.
     */
    const newInfamy = Math.max(0, currentInfamy * 0.95);

    const currentFavorability = character.favorability ?? 50;
    const favPenalty = calculateFavorabilityAboveThresholdPenalty(currentFavorability);
    const governmentDrain = memberAccountabilityDrain(
      accountability,
      character.countryId,
      character.homeState,
      character.party,
      `character:${character._id}`
    );
    /*
     * Infamy drain - the advertised "(infamy − 20) × 0.05 favorability per
     * turn" from the profile pages and stats wiki, now actually applied.
     * Uses the pre-decay infamy (the value the player sees this turn) and
     * clamps to the same 0..100 favorability bounds as the above-threshold
     * penalty.
     */
    const infamyDrain = calculateInfamyFavorabilityDrain(currentInfamy);
    const newFavorability = Math.min(
      100,
      Math.max(0, currentFavorability - favPenalty - infamyDrain - governmentDrain)
    );

    // Personal AP grant always applies against the live balance. Matching the
    // snapshotted actions value would let a mid-turn spend cancel the whole
    // refresh while partyInfluenceTurn still added its bonus via a live
    // $actions pipeline, leaving only the party grant.
    const liveActions = { $ifNull: ["$actions", 0] };
    const hoardPenalty = {
      $cond: [{ $gt: [liveActions, energyThreshold] }, ACTION_HOARD_PENALTY, 0],
    };
    const newActions = {
      $min: [
        energyCap,
        { $max: [0, { $add: [{ $subtract: [liveActions, hoardPenalty] }, actionRefresh] }] },
      ],
    };
    ops.push({
      updateOne: {
        filter: { _id: character._id },
        update: [
          {
            $set: {
              actions: newActions,
              actionGrantLog: appendActionGrantLog({
                turn: currentTurn,
                source: "personal",
                granted: actionRefresh,
                before: liveActions,
                after: newActions,
                hoardPenalty,
                cap: energyCap,
                at: now,
              }),
            },
          },
        ],
      },
    });

    const setFields: Record<string, unknown> = {
      politicalInfluence: newInfluence,
      nationalInfluence: newNational,
      infamy: newInfamy,
      favorability: newFavorability,
      ceoNiTenure: ceo.tenure,
      ceoNiTier: ceo.tier,
      roleActionBonus,
      positionNiBonus,
      politicalInfluenceDecayMultiplier: influenceDecayMultiplier(
        character.countryId,
        character.party
      ),
      updatedAt: now,
    };

    // Stat drift - only for characters that have allocated stats. Generic-drift
    // stats flush use-growth XP (no idle decay - stats are permanent unless lost
    // through crisis events). Debate decays on its own real-time 72h clock via the
    // anchor.
    if (character.stats) {
      const drifted = applyTurnDrift(character.stats, character.statXp);
      const debate = applyDebateDecay(drifted.stats.debate, character.debateDecayAnchor, now);
      drifted.stats.debate = debate.debate;
      setFields.stats = drifted.stats;
      setFields.statXp = drifted.statXp;
      setFields.debateDecayAnchor = debate.anchor;
    }

    const changedStatFields = Object.fromEntries(
      Object.entries(setFields).filter(([key, value]) => {
        if (key === "updatedAt") return false;
        return !shallowEqual(value, character[key as keyof Character]);
      })
    );
    if (Object.keys(changedStatFields).length === 0) continue;
    const statKeys = ["stats", "statXp", "debateDecayAnchor"] as const;
    const statGuards = Object.fromEntries(
      statKeys
        .filter((key) => Object.hasOwn(changedStatFields, key))
        .map((key) => [key, character[key] === undefined ? { $exists: false } : character[key]])
    );
    for (const key of statKeys) {
      if (!Object.hasOwn(changedStatFields, key)) delete setFields[key];
    }

    ops.push({
      updateOne: {
        // Influence/stats still use optimistic concurrency so a mid-turn mutation
        // of those fields is not overwritten with stale snapshot values. Actions
        // are excluded - they are granted above against the live balance.
        filter: {
          _id: character._id,
          politicalInfluence:
            character.politicalInfluence === undefined
              ? { $exists: false }
              : character.politicalInfluence,
          nationalInfluence:
            character.nationalInfluence === undefined
              ? { $exists: false }
              : character.nationalInfluence,
          infamy: character.infamy === undefined ? { $exists: false } : character.infamy,
          favorability:
            character.favorability === undefined ? { $exists: false } : character.favorability,
          ...statGuards,
        },
        update: { $set: setFields },
      },
    });
  }

  return ops;
}

type ActionRefreshStamp = { worldId: string; turn: number };

interface ActionRefreshNpp {
  _id: ObjectId;
  countryId?: string;
  homeState?: string;
  party?: string;
  politicalInfluence?: number;
  favorability?: number;
  actionRefreshStamp?: ActionRefreshStamp;
}

function buildDecayNppOps(
  executives: Map<CountryId, NationalExecutiveParty>,
  accountability: Awaited<ReturnType<typeof observeGovernmentAccountability>>,
  npps: ActionRefreshNpp[],
  stamp: ActionRefreshStamp
) {
  const influenceDecayMultiplier = (countryId: string | undefined, party: string | undefined) => {
    const executive = countryId ? executives.get(countryId as CountryId) : undefined;
    return executive && party && executive.party === party
      ? executivePartyInfluenceDecayMultiplier(executive.approval)
      : 1;
  };
  // NPP stat decay mirrors player decay and keeps both stats in the 0-100 range.

  const nppOps: AnyBulkWriteOperation<Document>[] = [];

  for (const npp of npps) {
    if (
      npp.actionRefreshStamp?.worldId === stamp.worldId &&
      npp.actionRefreshStamp.turn >= stamp.turn
    )
      continue;
    const currentInfluence = npp.politicalInfluence ?? 0;
    // NPPs floor at their seed value (10); the decay rate matches players, but
    // their weaker replenishment means the floor keeps them from bleeding to 0.
    const newInfluence = applyPoliticalInfluenceDecay(
      currentInfluence,
      NPP_POLITICAL_INFLUENCE_FLOOR,
      influenceDecayMultiplier(npp.countryId ?? "US", npp.party)
    );

    const currentFavorability = npp.favorability ?? 50;
    const favPenalty = calculateFavorabilityAboveThresholdPenalty(currentFavorability);
    const governmentDrain = memberAccountabilityDrain(
      accountability,
      npp.countryId ?? "US",
      npp.homeState,
      npp.party,
      `npp:${npp._id}`
    );
    const newFavorability = Math.min(
      100,
      Math.max(0, currentFavorability - favPenalty - governmentDrain)
    );

    if (newInfluence === npp.politicalInfluence && newFavorability === npp.favorability) continue;
    nppOps.push({
      updateOne: {
        filter: {
          _id: npp._id,
          $or: [
            { "actionRefreshStamp.worldId": { $ne: stamp.worldId } },
            { "actionRefreshStamp.turn": { $lt: stamp.turn } },
          ],
        },
        update: {
          $set: {
            politicalInfluence: newInfluence,
            favorability: newFavorability,
            actionRefreshStamp: stamp,
          },
        },
      },
    });
  }

  return nppOps;
}
