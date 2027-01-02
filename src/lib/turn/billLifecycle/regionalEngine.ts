import { logger } from "@/lib/observability/logger";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import type { Filter } from "mongodb";
import { northernIrelandAssemblySuspended } from "@/lib/countries/uk/northernIreland/service";
import { getDb } from "@/lib/mongodb";
import type { StateBill, State, ElectedOfficial, Character, GameState } from "@/lib/db/types";
import type { ScopedVoteOfficial } from "@/lib/congress/billVoting";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { applyEnactedBillEffects } from "@/lib/legislature/commands/applyEnactedBillEffects";
import { getGameStateCore } from "@/lib/gameState";
import { resolveLegislativeRedraw } from "@/lib/redistricting/legislativeRedraw";
import type { CountryId } from "@/lib/constants/countries";
import { didPass } from "@/lib/billLifecycleHelpers";
import { resolvePhaseVotes } from "./resolvePhaseVotes";
import { REGIONAL_LIFECYCLE_CONFIG, type RegionalLifecycleConfig } from "./configs/regional";
import { validateStateBudgetImpact } from "@/lib/budget/validation";
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import type { BillLifecycleRuntimeContext } from "./types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { recordPresidentialRatificationVote } from "@/lib/countries/us/elections/presidentialRatification";
import { recordUpperChamberAmendmentRatificationVote } from "@/lib/constitution/upperChamberAmendmentRatification";
import {
  loadStatePartyRefundCaps,
  refundStatePartyStrength,
} from "@/lib/legislature/commands/refundStatePartyStrength";

/**
 * Regional (state) bill-lifecycle walker: the `level: "regional"` counterpart
 * to `runBillLifecycle`. It is a sibling, not a branch, because state bills share
 * the stage vocabulary (chamberVote, executiveAssent, override) but none of the
 * national mechanics: they live in `stateBills`, have no chamber fields, scope
 * votes per state (stateId plus per-country sub-national officeType), use a
 * per-state override threshold of 2/3 of that state's seats, and resolve a
 * per-state executive (seated governor, auto-enact fallback).
 *
 * `regionalEngine.test.ts` is the characterization guard for behavior parity.
 */

type DbConn = Awaited<ReturnType<typeof getDb>>;
type NotificationCharacter = Pick<Character, "_id" | "userId">;
type LifecycleGameState = Pick<GameState, "currentTurn" | "preset">;
interface RegionalResolutionCache {
  rosters: Map<string, ScopedVoteOfficial[]>;
  states: Map<string, State | null>;
  executives: Map<string, ElectedOfficial | null>;
  characters: Map<string, NotificationCharacter | null>;
  refundCaps: Map<string, number>;
}

async function loadRegionalRoster(
  db: DbConn,
  cache: RegionalResolutionCache,
  countryId: CountryId,
  stateId: string,
  officeType: string
): Promise<ScopedVoteOfficial[]> {
  const key = `${countryId}:${stateId}:${officeType}`;
  const cached = cache.rosters.get(key);
  if (cached) return cached;
  const officials = await electedOfficialsCollection(db)
    .find({ countryId, state: stateId, officeType })
    .project<ScopedVoteOfficial>({
      characterId: 1,
      countryId: 1,
      nppId: 1,
      officeType: 1,
      seatsHeld: 1,
    })
    .toArray();
  cache.rosters.set(key, officials);
  return officials;
}

async function loadRegionalState(
  db: DbConn,
  cache: RegionalResolutionCache,
  countryId: CountryId | undefined,
  stateId: string
): Promise<State | null> {
  const key = `${countryId ?? ""}:${stateId}`;
  if (cache.states.has(key)) return cache.states.get(key) ?? null;
  const state = await statesCollection(db).findOne({
    _id: stateId,
    ...(countryId ? { countryId } : {}),
  });
  cache.states.set(key, state);
  return state;
}

async function loadRegionalExecutive(
  db: DbConn,
  cache: RegionalResolutionCache,
  countryId: CountryId,
  stateId: string,
  officeType: string
): Promise<ElectedOfficial | null> {
  const key = `${countryId}:${stateId}:${officeType}`;
  if (cache.executives.has(key)) return cache.executives.get(key) ?? null;
  const official = await electedOfficialsCollection(db).findOne({
    countryId,
    officeType,
    state: stateId,
  });
  cache.executives.set(key, official);
  return official;
}

async function loadNotificationCharacter(
  db: DbConn,
  cache: RegionalResolutionCache,
  characterId: Character["_id"]
): Promise<NotificationCharacter | null> {
  const key = characterId.toString();
  if (cache.characters.has(key)) return cache.characters.get(key) ?? null;
  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { _id: 1, userId: 1 } }
  );
  cache.characters.set(key, character);
  return character;
}

async function recordStateBillStatusChange(
  db: DbConn,
  bill: StateBill,
  fromStatus: string,
  toStatus: string,
  turn: number,
  voteMargin?: number
): Promise<void> {
  await captureBillStatusChanged({
    db,
    billId: bill._id.toString(),
    fromStatus,
    toStatus,
    scope: "regional",
    chamber: "regional",
    category: bill.category,
    provisionFamily: bill.provisions?.[0]?.type,
    voteMargin,
    nationId: bill.countryId ?? "US",
    turn,
  });
}

export interface StateBillEnactmentOutcome {
  enacted: boolean;
  rejection?: {
    error: "INSUFFICIENT_FUNDS" | "DEBT_CEILING_EXCEEDED";
    costAmount: number;
    shortfall?: number;
  };
}

/**
 * State budget hard gate (audit S6). Every state enactment path funnels
 * through finalizeStateBillEnactment, so this is the single choke-point:
 * a bill the state cannot fund is transitioned to "failed" with a
 * budgetRejection record instead of enacting. Fails OPEN on validator
 * errors (an infra fault must not kill legitimate bills).
 * Returns null when the bill may enact; a rejection record otherwise.
 */
async function enforceStateBudgetGate(
  db: Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>,
  bill: StateBill
): Promise<NonNullable<StateBillEnactmentOutcome["rejection"]> | null> {
  if (!bill.legislationTypeId && !bill.provisions?.length) return null;
  try {
    const validation = await validateStateBudgetImpact(
      db,
      bill.stateId,
      (bill.countryId ?? "US") as CountryId,
      bill
    );
    if (validation.allowed) return null;
    return {
      error: validation.error ?? "INSUFFICIENT_FUNDS",
      costAmount: validation.costAmount,
      ...(validation.shortfall !== undefined ? { shortfall: validation.shortfall } : {}),
    };
  } catch (err) {
    logger.error("budgetGate", "state budget validation failed (failing open)", err);
    return null;
  }
}

/**
 * Apply non-policy provisions (subsidies, tariffs, …) then run the standard
 * enactment hook (policy state, refunds, notifications). Mirrors the
 * presidentialBillAction order used for national bills.
 *
 * Runs the state budget hard gate first: when the state cannot fund the bill
 * the status is flipped to "failed" (with budgetRejection recorded on the
 * bill), the sponsor is notified, and no effects are applied. Callers must
 * check `enacted` before sending "now law" notifications.
 */
export async function finalizeStateBillEnactment(
  db: DbConn,
  bill: StateBill,
  currentTurn: number,
  refundCaps?: ReadonlyMap<string, number>
): Promise<StateBillEnactmentOutcome> {
  const rejection = await enforceStateBudgetGate(db, bill);
  if (rejection) {
    const now = new Date();
    const failed = await stateBillsCollection(db).updateOne(
      { _id: bill._id },
      {
        $set: {
          status: "failed",
          failedAt: now,
          updatedAt: now,
          budgetRejection: { ...rejection, rejectedAt: now },
        },
      }
    );
    if (failed.modifiedCount > 0) {
      await recordStateBillStatusChange(
        db,
        bill,
        bill.status,
        "failed",
        currentTurn,
        bill.votesFor - bill.votesAgainst
      );
    }
    if (bill.sponsorId) {
      const sponsor = await charactersCollection(db).findOne(
        { _id: bill.sponsorId },
        { projection: { _id: 1, userId: 1 } }
      );
      if (sponsor) {
        await afterCommit(db, () =>
          createNotifications([
            {
              userId: sponsor.userId,
              type: "bill_failed_chamber",
              title: "Bill Blocked: Insufficient State Funds",
              message: `"${bill.title}" passed the legislature but the state cannot fund it, so it did not become law.`,
              metadata: {
                billId: bill._id.toString(),
                stateId: bill.stateId,
                countryId: bill.countryId,
                recipientCharacterId: sponsor._id.toString(),
              },
            },
          ])
        );
      }
    }
    logger.info("StateBill", "Budget gate rejected bill", {
      billId: bill._id.toString(),
      error: rejection.error,
      shortfall: rejection.shortfall ?? 0,
    });
    return { enacted: false, rejection };
  }

  await applyEnactedBillEffects(db, bill, currentTurn, {
    effect: "applyLegislationEffect failed (state bill):",
    enactment: "Bill enactment hook failed (state bill):",
  });
  if (
    bill.supplyPlan !== undefined ||
    (bill.provisions?.length ?? 0) > 0 ||
    (bill.legislationTypeId != null && bill.effectDirection != null)
  ) {
    await refundStatePartyStrength(
      db,
      bill,
      currentTurn,
      new Date(),
      bill.proposalPartyStrength
        ? refundCaps?.get(bill.proposalPartyStrength.statePartyOrgId)
        : undefined
    );
  }
  return { enacted: true };
}

export interface StateBillTimerResult {
  billsProcessed: number;
}

/**
 * Process state bill timers - called each turn.
 */
export async function processStateBillTimers(
  now: Date,
  config: RegionalLifecycleConfig = REGIONAL_LIFECYCLE_CONFIG,
  context?: BillLifecycleRuntimeContext
): Promise<StateBillTimerResult> {
  const db = context?.db ?? (await getDb());
  const gameStateGov: LifecycleGameState | null = context
    ? { currentTurn: context.currentTurn, preset: context.preset }
    : await getGameStateCore();
  const currentTurnGov = gameStateGov?.currentTurn ?? 1;
  let billsProcessed = 0;
  const resolutionCache: RegionalResolutionCache = {
    rosters: new Map(),
    states: new Map(),
    executives: new Map(),
    characters: new Map(),
    refundCaps: new Map(),
  };
  const { chamberVote, executiveAssent, override } = config.stages;
  const authorityFilter: Filter<StateBill> = (await northernIrelandAssemblySuspended(db))
    ? { $nor: [{ countryId: "UK", stateId: "NIR" }] }
    : {};
  // Reuse the due-bill read for refunds and avoid empty claim transactions.
  const dueBills = await stateBillsCollection(db)
    .find(
      {
        ...authorityFilter,
        $or: [
          {
            status: chamberVote.status,
            $or: [
              { votingEndsOnTurn: { $lte: currentTurnGov } },
              { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
            ],
          },
          {
            status: executiveAssent.status,
            $or: [
              { governorActionDeadlineOnTurn: { $lte: currentTurnGov } },
              {
                governorActionDeadlineOnTurn: { $exists: false },
                governorActionDeadline: { $lte: now },
              },
            ],
          },
          {
            status: override.status,
            $or: [
              { overrideVotingEndsOnTurn: { $lte: currentTurnGov } },
              { overrideVotingEndsOnTurn: { $exists: false }, overrideVotingEndsAt: { $lte: now } },
            ],
          },
        ],
      },
      { projection: { proposalPartyStrength: 1 } }
    )
    .toArray();
  if (dueBills.length === 0) return { billsProcessed: 0 };
  resolutionCache.refundCaps = await loadStatePartyRefundCaps(
    db,
    dueBills.flatMap((bill) => {
      const payer = bill.proposalPartyStrength;
      return payer && payer.amount > 0 && payer.refunded !== true ? [payer] : [];
    }),
    now
  );

  // 1. Close voting on bills where the voting deadline has passed.
  // Use findOneAndUpdate to atomically claim each bill before processing so
  // concurrent turn runners cannot double-process the same bill (TOCTOU fix).
  // Prefer the game-clock turn deadline; fall back to date for legacy bills.
  for (;;) {
    const processed = await withSessionDb(db, async (db) => {
      const notificationInputs: NotificationInput[] = [];

      const claimed = await stateBillsCollection(db).findOneAndUpdate(
        {
          ...authorityFilter,
          status: chamberVote.status,
          $or: [
            { votingEndsOnTurn: { $lte: currentTurnGov } },
            { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
          ],
        },
        { $set: { status: chamberVote.closingStatus, updatedAt: now } },
        { returnDocument: "before", projection: { supplyStatement: 0 } }
      );
      if (!claimed) return false;
      // Restore the original status so resolveStateBillVoting can compute
      // pass/fail against the "active" precondition correctly.
      const bill: StateBill = { ...claimed, status: chamberVote.status };
      try {
        await resolveStateBillVoting(
          db,
          config,
          bill,
          now,
          notificationInputs,
          gameStateGov,
          resolutionCache
        );
      } catch (err) {
        // Resolver threw mid-way: revert the transient claim so the bill is
        // re-picked next turn instead of stranding in vote_closing forever. The
        // status guard avoids clobbering a status the resolver already advanced.
        await stateBillsCollection(db).updateOne(
          { _id: claimed._id, status: chamberVote.closingStatus },
          { $set: { status: chamberVote.status, updatedAt: now } }
        );
        throw err;
      }

      await afterCommit(db, () => createNotifications(notificationInputs));
      return true;
    });
    if (!processed) break;
    billsProcessed++;
  }

  // 2. Auto-sign bills where governor action deadline has passed.
  // Atomically transition status to "enacted" so no second caller can claim
  // the same bill in a concurrent turn run.
  for (;;) {
    const processed = await withSessionDb(db, async (db) => {
      const notificationInputs: NotificationInput[] = [];

      const claimed = await stateBillsCollection(db).findOneAndUpdate(
        {
          ...authorityFilter,
          status: executiveAssent.status,
          $or: [
            { governorActionDeadlineOnTurn: { $lte: currentTurnGov } },
            {
              governorActionDeadlineOnTurn: { $exists: false },
              governorActionDeadline: { $lte: now },
            },
          ],
        },
        {
          $set: {
            status: executiveAssent.onTimeoutStatus,
            governorAction: "signed",
            enactedAt: now,
            updatedAt: now,
          },
        },
        { returnDocument: "before", projection: { supplyStatement: 0 } }
      );
      if (!claimed) return false;
      await recordStateBillStatusChange(
        db,
        claimed,
        claimed.status,
        executiveAssent.onTimeoutStatus,
        currentTurnGov,
        claimed.votesFor - claimed.votesAgainst
      );
      const autoSignOutcome = await finalizeStateBillEnactment(
        db,
        { ...claimed, status: executiveAssent.onTimeoutStatus },
        currentTurnGov,
        resolutionCache.refundCaps
      );
      if (autoSignOutcome.enacted) {
        logger.info("StateBill", "Auto-signed bill after governor deadline passed", {
          billId: claimed._id.toString(),
        });
      }

      await afterCommit(db, () => createNotifications(notificationInputs));
      return true;
    });
    if (!processed) break;
    billsProcessed++;
  }

  // 3. Close override voting.
  // Atomically claim each bill to prevent double-processing.
  for (;;) {
    const processed = await withSessionDb(db, async (db) => {
      const notificationInputs: NotificationInput[] = [];

      const claimed = await stateBillsCollection(db).findOneAndUpdate(
        {
          ...authorityFilter,
          status: override.status,
          $or: [
            { overrideVotingEndsOnTurn: { $lte: currentTurnGov } },
            {
              overrideVotingEndsOnTurn: { $exists: false },
              overrideVotingEndsAt: { $lte: now },
            },
          ],
        },
        { $set: { status: override.closingStatus, updatedAt: now } },
        { returnDocument: "before", projection: { supplyStatement: 0 } }
      );
      if (!claimed) return false;
      const bill: StateBill = { ...claimed, status: override.status };
      try {
        await resolveOverrideVoting(
          db,
          config,
          bill,
          now,
          notificationInputs,
          gameStateGov,
          resolutionCache
        );
      } catch (err) {
        // Revert the transient override claim on failure so it re-resolves next
        // turn instead of stranding in override_closing. (#2991)
        await stateBillsCollection(db).updateOne(
          { _id: claimed._id, status: override.closingStatus },
          { $set: { status: override.status, updatedAt: now } }
        );
        throw err;
      }

      await afterCommit(db, () => createNotifications(notificationInputs));
      return true;
    });
    if (!processed) break;
    billsProcessed++;
  }

  return { billsProcessed };
}

async function resolveStateBillVoting(
  db: DbConn,
  config: RegionalLifecycleConfig,
  bill: StateBill,
  now: Date,
  notificationInputs: NotificationInput[],
  gameState: LifecycleGameState | null,
  cache: RegionalResolutionCache
): Promise<void> {
  const { chamberVote, executiveAssent } = config.stages;
  const state = await loadRegionalState(db, cache, bill.countryId, bill.stateId);
  const countryId = (state?.countryId ?? bill.countryId ?? "US") as CountryId;

  // Get current turn for snapshot + enactment tracking. Read BEFORE sizing the
  // chamber: `chamberSeatsFor` needs the preset for era-sized chambers (#3779).
  const currentTurn = gameState?.currentTurn ?? 1;
  const totalSeats = state ? config.chamberSeatsFor(countryId, state, gameState?.preset) : 40;
  const officeType = config.officeTypeFor(countryId);
  const officials = await loadRegionalRoster(db, cache, countryId, bill.stateId, officeType);

  // Scope votes to the chamber's current seat holders before deciding pass/fail,
  // and freeze the result used so a later sub-national election cannot
  // recompute a concluded bill's tally against a new chamber. stateId pins the
  // roster lookup to this bill's chamber; the aggregate and raw map are frozen
  // when no current-holder votes survive.
  const { totals, snapshot: voteSnapshot } = await resolvePhaseVotes(
    db,
    bill,
    {
      voteField: "votes",
      officeType,
      countryId,
      stateId: bill.stateId,
      officials,
    },
    currentTurn
  );
  const votesFor = totals.for;
  const votesAgainst = totals.against;

  if (bill.redistricting) {
    const outcome = await resolveLegislativeRedraw(db, bill, didPass(votesFor, votesAgainst), now);
    const enacted = outcome === "enacted";
    const status = enacted ? "enacted" : "failed";
    const advanced = await stateBillsCollection(db).updateOne(
      { _id: bill._id, status: chamberVote.closingStatus },
      {
        $set: {
          status,
          votesFor,
          votesAgainst,
          votesAbstain: totals.abstain,
          voteSnapshot,
          "redistricting.outcome": outcome,
          updatedAt: now,
          ...(enacted ? { passedAt: now, enactedAt: now } : { failedAt: now }),
        },
      }
    );
    if (advanced.modifiedCount > 0) {
      await recordStateBillStatusChange(
        db,
        bill,
        bill.status,
        status,
        currentTurn,
        votesFor - votesAgainst
      );
    }
    return;
  }

  if (bill.usPresidentialAmendmentId || bill.upperChamberAmendmentId) {
    const approved = didPass(votesFor, votesAgainst);
    const status = approved ? "enacted" : "failed";
    if (bill.usPresidentialAmendmentId) {
      await recordPresidentialRatificationVote(
        db,
        bill,
        approved ? "approved" : "rejected",
        currentTurn,
        now
      );
    } else {
      await recordUpperChamberAmendmentRatificationVote(
        db,
        bill,
        approved ? "approved" : "rejected",
        currentTurn,
        now
      );
    }
    await stateBillsCollection(db).updateOne(
      { _id: bill._id, status: chamberVote.closingStatus },
      {
        $set: {
          status,
          votesFor,
          votesAgainst,
          votesAbstain: totals.abstain,
          voteSnapshot,
          updatedAt: now,
          ...(approved ? { passedAt: now, enactedAt: now } : { failedAt: now }),
        },
      }
    );
    return;
  }

  // Note: Archetype approval impacts are now applied at bill enactment,
  // not at chamber voting, so voters see effects based on policy change.

  // Tracks whether the budget gate blocked an auto-enactment below, so the
  // "your bill passed and is now law" sponsor notification is suppressed
  // (finalizeStateBillEnactment already sent the rejection notification).
  let budgetGateRejected = false;

  // Simple majority of votes CAST (For > Against), matching every national
  // legislature's `didPass` rule. Non-voting seats are NOT counted as "no": a
  // bill that wins its floor vote passes even below an absolute chamber majority
  // (bug: NIR "Services Act" won 43–28 yet failed under the old >= 46/90 rule).
  if (didPass(votesFor, votesAgainst)) {
    // Look up the regional chief executive using the country-aware office
    // key. US/UK/JP all use "governor"; DE uses "ministerPresident". Regions
    // without a seated executive (English non-London UK regions, or any
    // country/region where no official has been seeded) fall through to the
    // auto-enact path below — the bill becomes law immediately.
    const executiveOfficeKey = config.executiveOfficeKeyFor(countryId);
    const executiveTitle = config.executiveTitleFor(countryId, bill.stateId);

    const governorActionDeadline = new Date(
      now.getTime() + executiveAssent.windowHours * 3_600_000
    );

    const governor = await loadRegionalExecutive(
      db,
      cache,
      countryId,
      bill.stateId,
      executiveOfficeKey
    );

    if (governor) {
      const advanced = await stateBillsCollection(db).updateOne(
        { _id: bill._id },
        {
          $set: {
            status: chamberVote.onPassStatus,
            passedAt: now,
            sentToGovernorAt: now,
            governorActionDeadline,
            voteSnapshot,
            updatedAt: now,
          },
        }
      );
      if (advanced.modifiedCount > 0) {
        await recordStateBillStatusChange(
          db,
          bill,
          bill.status,
          chamberVote.onPassStatus,
          currentTurn,
          votesFor - votesAgainst
        );
      }

      const govChar = governor.characterId
        ? await loadNotificationCharacter(db, cache, governor.characterId)
        : null;
      if (govChar) {
        notificationInputs.push({
          userId: govChar.userId,
          type: "system",
          title: "Bill Awaiting Your Action",
          message: `"${bill.title}" has passed the State Senate and awaits your signature.`,
          metadata: {
            billId: bill._id.toString(),
            stateId: bill.stateId,
            countryId: bill.countryId,
            recipientCharacterId: govChar._id.toString(),
          },
        });
      }
    } else {
      // No seated executive — bill auto-enacted. Covers English non-London
      // UK regions (no devolved exec exists) and any region with a vacant
      // seat or no NPC seeded.
      const enacted = await stateBillsCollection(db).updateOne(
        { _id: bill._id },
        {
          $set: {
            status: chamberVote.onPassNoExecutiveStatus,
            passedAt: now,
            enactedAt: now,
            voteSnapshot,
            updatedAt: now,
          },
        }
      );
      if (enacted.modifiedCount > 0) {
        await recordStateBillStatusChange(
          db,
          bill,
          bill.status,
          chamberVote.onPassNoExecutiveStatus,
          currentTurn,
          votesFor - votesAgainst
        );
      }
      // The snapshot was just persisted above — the in-memory bill predates
      // it, and onBillEnacted reads it for the Discord vote chart.
      const autoEnactOutcome = await finalizeStateBillEnactment(
        db,
        { ...bill, status: chamberVote.onPassNoExecutiveStatus, voteSnapshot },
        currentTurn,
        cache.refundCaps
      );
      budgetGateRejected = !autoEnactOutcome.enacted;
    }

    // Notify sponsor that bill passed
    if (bill.sponsorId && !budgetGateRejected) {
      const sponsor = await loadNotificationCharacter(db, cache, bill.sponsorId);
      if (sponsor) {
        notificationInputs.push({
          userId: sponsor.userId,
          type: "bill_passed_chamber",
          title: "Bill Passed State Senate",
          message: `Your bill "${bill.title}" passed the State Senate${governor?.characterId ? ` and has been sent to the ${executiveTitle}.` : " and is now law."}`,
          metadata: {
            billId: bill._id.toString(),
            stateId: bill.stateId,
            countryId: bill.countryId,
            recipientCharacterId: sponsor._id.toString(),
          },
        });
      }
    }

    logger.info("StateBill", "Bill passed", {
      billId: bill._id.toString(),
      votesFor,
      votesAgainst,
      totalSeats,
    });
  } else {
    const failed = await stateBillsCollection(db).updateOne(
      { _id: bill._id },
      {
        $set: {
          status: chamberVote.onRejectStatus,
          failedAt: now,
          voteSnapshot,
          updatedAt: now,
        },
      }
    );
    if (failed.modifiedCount > 0) {
      await recordStateBillStatusChange(
        db,
        bill,
        bill.status,
        chamberVote.onRejectStatus,
        currentTurn,
        votesFor - votesAgainst
      );
    }

    // Notify sponsor that bill failed
    if (bill.sponsorId) {
      const sponsor = await loadNotificationCharacter(db, cache, bill.sponsorId);
      if (sponsor) {
        notificationInputs.push({
          userId: sponsor.userId,
          type: "bill_failed_chamber",
          title: "Bill Failed",
          message: `Your bill "${bill.title}" failed to pass the State Senate (${votesFor} for, ${votesAgainst} against).`,
          metadata: {
            billId: bill._id.toString(),
            stateId: bill.stateId,
            countryId: bill.countryId,
            recipientCharacterId: sponsor._id.toString(),
          },
        });
      }
    }

    logger.info("StateBill", "Bill failed", {
      billId: bill._id.toString(),
      votesFor,
      votesAgainst,
      totalSeats,
    });
  }
}

async function resolveOverrideVoting(
  db: DbConn,
  config: RegionalLifecycleConfig,
  bill: StateBill,
  now: Date,
  notificationInputs: NotificationInput[],
  gameState: LifecycleGameState | null,
  cache: RegionalResolutionCache
): Promise<void> {
  const { override } = config.stages;
  const state = await loadRegionalState(db, cache, bill.countryId, bill.stateId);
  const countryId = (state?.countryId ?? bill.countryId ?? "US") as CountryId;
  const totalSeats = state ? config.chamberSeatsFor(countryId, state, gameState?.preset) : 40;
  const supermajority = Math.ceil((totalSeats * 2) / 3);

  const executiveTitle = config.executiveTitleFor(countryId, bill.stateId);

  // Scope override votes to the chamber's current seat holders before deciding
  // the override outcome (#0836) and freeze the result (#0982) — same shared
  // vote-core + faithfulness rule as the origin vote: the scoped map when
  // survivors exist, else the stored aggregate + raw override map.
  // The shared lifecycle context supplies the preset used to size the chamber.
  const currentTurnOverride = gameState?.currentTurn ?? 1;
  const officeType = config.officeTypeFor(countryId);
  const officials = await loadRegionalRoster(db, cache, countryId, bill.stateId, officeType);
  const { totals: overrideTotals, snapshot: overrideVoteSnapshot } = await resolvePhaseVotes(
    db,
    bill,
    {
      voteField: "overrideVotes",
      officeType,
      countryId,
      stateId: bill.stateId,
      officials,
    },
    currentTurnOverride
  );
  const overrideVotesFor = overrideTotals.for;

  if (overrideVotesFor >= supermajority) {
    const enacted = await stateBillsCollection(db).updateOne(
      { _id: bill._id },
      {
        $set: {
          status: override.onPassStatus,
          enactedAt: now,
          overrideVoteSnapshot,
          updatedAt: now,
        },
      }
    );
    if (enacted.modifiedCount > 0) {
      await recordStateBillStatusChange(
        db,
        bill,
        bill.status,
        override.onPassStatus,
        currentTurnOverride,
        overrideVotesFor - overrideTotals.against
      );
    }
    const overrideOutcome = await finalizeStateBillEnactment(
      db,
      {
        ...bill,
        status: override.onPassStatus,
        // The enactment card describes the vote that actually overrode the
        // veto, not the stale original chamber vote on the pre-claim bill.
        voteSnapshot: overrideVoteSnapshot,
      },
      currentTurnOverride,
      cache.refundCaps
    );
    // Notify sponsor of override success (skipped when the budget gate blocked
    // enactment — the gate already notified the sponsor of the rejection).
    if (bill.sponsorId && overrideOutcome.enacted) {
      const sponsor = await loadNotificationCharacter(db, cache, bill.sponsorId);
      if (sponsor) {
        notificationInputs.push({
          userId: sponsor.userId,
          type: "bill_signed",
          title: "Veto Overridden — Bill Enacted",
          message: `The ${executiveTitle}'s veto on "${bill.title}" was overridden. The bill is now law.`,
          metadata: {
            billId: bill._id.toString(),
            stateId: bill.stateId,
            countryId: bill.countryId,
            recipientCharacterId: sponsor._id.toString(),
          },
        });
      }
    }

    logger.info("StateBill", "Override succeeded", {
      billId: bill._id.toString(),
      overrideVotesFor,
      totalSeats,
    });
  } else {
    const failed = await stateBillsCollection(db).updateOne(
      { _id: bill._id },
      {
        $set: {
          status: override.onFailStatus,
          failedAt: now,
          overrideVoteSnapshot,
          updatedAt: now,
        },
      }
    );
    if (failed.modifiedCount > 0) {
      await recordStateBillStatusChange(
        db,
        bill,
        bill.status,
        override.onFailStatus,
        currentTurnOverride,
        overrideVotesFor - overrideTotals.against
      );
    }

    // Notify sponsor of override failure
    if (bill.sponsorId) {
      const sponsor = await loadNotificationCharacter(db, cache, bill.sponsorId);
      if (sponsor) {
        notificationInputs.push({
          userId: sponsor.userId,
          type: "bill_failed_chamber",
          title: "Override Failed",
          message: `The veto override for "${bill.title}" failed (${overrideVotesFor} for, needed ${supermajority}).`,
          metadata: {
            billId: bill._id.toString(),
            stateId: bill.stateId,
            countryId: bill.countryId,
            recipientCharacterId: sponsor._id.toString(),
          },
        });
      }
    }

    logger.info("StateBill", "Override failed", {
      billId: bill._id.toString(),
      overrideVotesFor,
      totalSeats,
      supermajority,
    });
  }
}
