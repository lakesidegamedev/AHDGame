import { isUsFloorLeadershipCountry } from "@/lib/countries/us/elections/floorLeadership";
import {
  billDeadlineReached,
  countryBillOpenings,
  loadCountryBillOpenings,
  withCountryBillOpenings,
} from "./billOpenings";
export { loadCountryBillOpenings, withCountryBillOpenings };
import {
  bumpFloorVoteRevision,
  floorOpeningFields,
  seatedPlayerFloorLeader,
} from "@/lib/congress/floorLeadership";
import { billStatusTransitions, withBillTransaction } from "./billTransaction";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
/**
 * Unified, config-driven bill-lifecycle engine.
 *
 * A bill's lifecycle is a declarative phase graph (see ./types). Each turn, for
 * each stage in the config, the engine claims expired bills at that stage's
 * status, resolves them with the stage rule (scoping + snapshotting via the
 * shared vote-core), and advances them per the graph. Phase 1 implements the
 * three stage types US needs: chamberVote, executiveAction, override.
 */
import { ObjectId, type Db, type Filter } from "mongodb";
import type { Bill, ElectedOfficial } from "@/lib/db/types";
import { didPass, otherChamber } from "@/lib/billLifecycleHelpers";
import type { ScopedVoteOfficial } from "@/lib/congress/billVoting";
import {
  buildChamberSeatMap,
  buildOverrideDisplay,
  didVetoOverridePass,
  tallyOverrideByChamber,
  type ChamberSeatMap,
} from "@/lib/congress/vetoOverrideTally";
import { getCountryConfig, type CountryId, type GovernmentType } from "@/lib/constants/countries";
import {
  billHasConstitutionalReform,
  billHasDeclareWar,
  billHasNatPrivProvision,
  getBillPassRule,
  meetsBillPassRule,
} from "@/lib/congress/billPassRule";
import { buildNationalBillCountryScopeFilter } from "@/lib/legislature/nationalBillScope";
import { billRequiresExecutiveAction } from "@/lib/internationalOrganizations/withdrawalBills";
import { recordAudit } from "@/lib/audit/recordAudit";
import { applyEnactedBillEffects } from "@/lib/legislature/commands/applyEnactedBillEffects";
import { claimStatusTransition } from "@/lib/turn/atomicClaim";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { createSystemNewsPost } from "@/lib/news";
import { resolvePhaseVotes } from "./resolvePhaseVotes";
import {
  awardLawmakerAchievementForSponsor,
  didPassWithFilibusterCheck,
  notifyBillsVoteOpen,
  notifyPresidentBillAwaitingSignature,
  notifySponsor as defaultNotifySponsor,
} from "./lifecycleHelpers";
import type {
  BillLifecycleConfig,
  ChamberVoteStage,
  ConcurrentVoteStage,
  ExecutiveActionStage,
  OverrideStage,
  PassRule,
  PhaseVoteResult,
  SponsorNotifier,
  VoteTotals,
} from "./types";
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import { resolveRevisionDelay } from "./rules";
import {
  chamberTransitionUnsetFields,
  planOmnibusChamberPass,
  type OmnibusChamberTransitionOptions,
} from "./omnibusPingPong";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billsCollection } from "@/lib/db/repositories/bills";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { seatsCollection } from "@/lib/db/repositories/seats";
import { openPresidentialRatification } from "@/lib/countries/us/elections/presidentialRatification";

/**
 * Pure check for unicameral US RP bill routing: when the US runs in RP mode
 * (`regionMode === "rp"`) or has zero live `senate` seats, passed House bills
 * skip the second chamber and route directly to Presidential assent/veto.
 */
export function shouldRouteUsHouseBillDirectlyToExecutive(opts: {
  countryId?: string;
  currentChamber?: string;
  voteField: "votes" | "otherChamberVotes";
  regionMode?: "full" | "rp";
  senateSeatCount?: number;
}): boolean {
  if (opts.countryId !== undefined && !countryHasFeature("usAdmin", opts.countryId)) return false;
  if (opts.voteField !== "votes") return false;
  if (opts.currentChamber !== "house") return false;
  if (opts.regionMode === "rp") return true;
  return opts.senateSeatCount === 0;
}

export interface BillLifecycleResult {
  billsProcessed: number;
  billsPassed: number;
  billsFailed: number;
  billsVetoed: number;
  /** `category` of every bill enacted this run - consumed by regime-drift ticks. */
  enactedCategories: string[];
  /** Count of bills transitioned INTO each status - bespoke dispatchers (JP) derive counters. */
  transitionedTo: Record<string, number>;
}

function readLifecycleStage(
  db: Db,
  config: BillLifecycleConfig,
  status: string,
  result: BillLifecycleResult,
  filter: Filter<Bill>,
  matchesStage: (bill: Bill) => boolean
): Promise<Bill[]> | Bill[] {
  const opening = countryBillOpenings.getStore();
  if (!opening || result.billsProcessed > 0)
    return billsCollection(db)
      .find(filter, { projection: { supplyStatement: 0 } })
      .toArray();
  return (opening.get(config.country) ?? []).filter(
    (bill) =>
      bill.status === status &&
      config.originChambers.includes(bill.originChamber) &&
      matchesStage(bill)
  );
}

const HOUR_MS = 60 * 60 * 1000;

type VoteRevisionField = "votes" | "otherChamberVotes" | "vetoOverrideVotes";

/**
 * Optimistic vote revision used by national lifecycle claims.
 *
 * National bills do not have persisted transient closing statuses. Matching
 * the exact vote maps, tallies and update timestamp makes the final status
 * transition fail when a vote or whip lands after the resolver read the bill.
 * The bill remains in its active status and is safely retried next turn with
 * the accepted vote included, instead of freezing a stale result.
 */
function voteRevisionFilter(
  bill: Bill,
  fields: readonly VoteRevisionField[]
): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    updatedAt: bill.updatedAt ?? { $exists: false },
  };
  for (const field of new Set(fields)) {
    if (field === "votes") {
      filter.votes = bill.votes ?? { $exists: false };
      filter.votesFor = bill.votesFor ?? { $exists: false };
      filter.votesAgainst = bill.votesAgainst ?? { $exists: false };
      filter.votesAbstain = bill.votesAbstain ?? { $exists: false };
    } else if (field === "otherChamberVotes") {
      filter.otherChamberVotes = bill.otherChamberVotes ?? { $exists: false };
      filter.otherChamberVotesFor = bill.otherChamberVotesFor ?? { $exists: false };
      filter.otherChamberVotesAgainst = bill.otherChamberVotesAgainst ?? { $exists: false };
      filter.otherChamberVotesAbstain = bill.otherChamberVotesAbstain ?? { $exists: false };
    } else {
      filter.vetoOverrideVotes = bill.vetoOverrideVotes ?? { $exists: false };
      filter.vetoOverrideVotesFor = bill.vetoOverrideVotesFor ?? { $exists: false };
      filter.vetoOverrideVotesAgainst = bill.vetoOverrideVotesAgainst ?? { $exists: false };
    }
  }
  return filter;
}

async function loadVoteOfficials(
  db: Db,
  scopes: Array<{ countryId: string; officeType: string; voteKeys: string[] }>
): Promise<ScopedVoteOfficial[]> {
  const votersByScope = new Map<
    string,
    { countryId: string; officeType: string; characterIds: Set<string>; nppIds: Set<string> }
  >();
  for (const scope of scopes) {
    const key = `${scope.countryId}:${scope.officeType}`;
    const voters = votersByScope.get(key) ?? {
      countryId: scope.countryId,
      officeType: scope.officeType,
      characterIds: new Set<string>(),
      nppIds: new Set<string>(),
    };
    for (const voteKey of scope.voteKeys) {
      if (voteKey.startsWith("npp_") && ObjectId.isValid(voteKey.slice(4))) {
        voters.nppIds.add(voteKey.slice(4));
      } else if (ObjectId.isValid(voteKey)) {
        voters.characterIds.add(voteKey);
      }
    }
    votersByScope.set(key, voters);
  }
  const filters = [...votersByScope.values()].flatMap((scope) => {
    const voterFilters: Filter<ElectedOfficial>[] = [];
    if (scope.characterIds.size > 0) {
      voterFilters.push({
        characterId: { $in: [...scope.characterIds].map((id) => new ObjectId(id)) },
        nppId: null,
      });
    }
    if (scope.nppIds.size > 0) {
      voterFilters.push({ nppId: { $in: [...scope.nppIds].map((id) => new ObjectId(id)) } });
    }
    return voterFilters.length > 0
      ? [{ countryId: scope.countryId, officeType: scope.officeType, $or: voterFilters }]
      : [];
  });
  if (filters.length === 0) return [];
  return electedOfficialsCollection(db)
    .find({ $or: filters } as Filter<ElectedOfficial>)
    .project<ScopedVoteOfficial>({
      characterId: 1,
      countryId: 1,
      nppId: 1,
      officeType: 1,
      seatsHeld: 1,
    })
    .toArray();
}

/** Preserve recognized legacy country scopes without sharing joint ballots. */
function billCountryScope(config: BillLifecycleConfig): Record<string, unknown> {
  if (countryHasFeature("ukTurn", config.country)) return buildNationalBillCountryScopeFilter("UK");
  if (countryHasFeature("usTurn", config.country))
    return {
      $or: [
        { countryId: "US" },
        { countryId: { $exists: false }, stateId: { $not: { $regex: "^uk_" } } },
        { countryId: { $type: "null" }, stateId: { $not: { $regex: "^uk_" } } },
      ],
    };
  return { countryId: config.country };
}

/** Record a successful transition into `status` (for dispatcher-derived counters). */
function recordTransition(
  result: BillLifecycleResult,
  status: string,
  bill?: Bill,
  fromStatus?: string,
  turn?: number
): void {
  result.transitionedTo[status] = (result.transitionedTo[status] ?? 0) + 1;
  if (bill && fromStatus && Number.isInteger(turn)) {
    billStatusTransitions.get(result)?.push({ bill, fromStatus, toStatus: status, turn: turn! });
  }
}

/** Resolve the sponsor notifier for a config (per-country override or the US default). */
function resolveNotifier(config: BillLifecycleConfig): SponsorNotifier {
  return async (db, bill, status) => {
    await config.onResolution?.(db, bill, status);
    await afterCommit(db, () =>
      (config.notifySponsor ?? defaultNotifySponsor)(unboundDb(db), bill, status)
    );
  };
}

/** Fixed evaluator per passRule name - preserves the US rule nuance exactly. */
async function evaluatePassRule(
  db: Db,
  bill: Bill,
  rule: PassRule,
  totals: VoteTotals,
  governmentType?: GovernmentType
): Promise<boolean> {
  // Nationalize/privatize bills, and war declarations, need a two-thirds
  // supermajority of votes cast; that bar already exceeds Senate cloture, so it
  // supersedes the filibuster.
  const { rule: baseRule } = getBillPassRule(
    governmentType ?? getCountryConfig((bill.countryId ?? "US") as CountryId).governmentType,
    billHasNatPrivProvision(bill.provisions),
    billHasDeclareWar(bill.provisions),
    Boolean(bill.usPresidentialAmendment) || billHasConstitutionalReform(bill.provisions)
  );
  if (baseRule === "twoThirds" || rule === "twoThirdsCast")
    return meetsBillPassRule(totals.for, totals.against, "twoThirds");
  if (
    rule === "filibusterCloture" &&
    bill.category !== "appropriations" &&
    bill.currentChamber === "senate" &&
    bill.filibusterInvocations?.length
  ) {
    return didPassWithFilibusterCheck(db, bill, totals.for, totals.against, totals.abstain);
  }
  return didPass(totals.for, totals.against);
}

/** Tally $set fields for the origin (`votes`) or second (`otherChamberVotes`) chamber. */
function tallyFields(
  voteField: "votes" | "otherChamberVotes",
  res: PhaseVoteResult
): Record<string, unknown> {
  return voteField === "otherChamberVotes"
    ? {
        otherChamberVotesFor: res.totals.for,
        otherChamberVotesAgainst: res.totals.against,
        otherChamberVotesAbstain: res.totals.abstain,
        otherChamberVoteSnapshot: res.snapshot,
      }
    : {
        votesFor: res.totals.for,
        votesAgainst: res.totals.against,
        votesAbstain: res.totals.abstain,
        voteSnapshot: res.snapshot,
      };
}

export async function runBillLifecycle(
  db: Db,
  config: BillLifecycleConfig,
  now: Date,
  currentTurn: number,
  preset?: string,
  rng: () => number = Math.random
): Promise<BillLifecycleResult> {
  const result: BillLifecycleResult = {
    billsProcessed: 0,
    billsPassed: 0,
    billsFailed: 0,
    billsVetoed: 0,
    enactedCategories: [],
    transitionedTo: {},
  };
  const opening = countryBillOpenings.getStore();
  const preloaded = opening ? (opening.get(config.country) ?? []) : undefined;
  if (preloaded?.length === 0) return result;
  const mayHaveStatus = (status: string) =>
    preloaded === undefined ||
    result.billsProcessed > 0 ||
    preloaded.some(
      (bill) => bill.status === status && config.originChambers.includes(bill.originChamber)
    );
  billStatusTransitions.set(result, []);
  // Legislation freeze: skip the whole phase while this country's government is
  // still forming (e.g. UK S#17 - no bills resolve during a pending government).
  if (config.skipWhenGovPending) {
    const gov = await getGovernmentFormationsCollection(db).findOne({ _id: config.country });
    if (gov?.status === "pending") return result;
  }

  const chamberStages = config.stages.filter(
    (s): s is ChamberVoteStage => s.kind === "chamberVote"
  );
  const firstChamber = chamberStages[0];

  // ── A. Activate lingering "proposed" bills into the first chamber stage. ──
  // Opt-in per config: US does this as a safety net; UK/others never had it.
  if (config.activateProposed && firstChamber && mayHaveStatus("proposed")) {
    const proposed = await readLifecycleStage(
      db,
      config,
      "proposed",
      result,
      {
        $and: [billCountryScope(config)],
        status: "proposed",
        floorLeadershipGate: { $ne: true },
        originChamber: { $in: config.originChambers },
      } as Filter<Bill>,
      (bill) => bill.floorLeadershipGate !== true
    );
    const voteOpenings: Array<{ bill: Bill; chamberType: string }> = [];
    for (const storedBill of proposed) {
      await withBillTransaction(db, result, async (db) => {
        const bill = { ...storedBill, countryId: storedBill.countryId ?? config.country };
        const chamberType = firstChamber.officeTypeFor(bill);
        const opened = await billsCollection(db).updateOne(
          { _id: bill._id, status: "proposed" },
          {
            $set: {
              status: "active",
              currentChamber: chamberType,
              votingStartedAt: now,
              votingEndsAt: new Date(now.getTime() + firstChamber.votingDurationHours * HOUR_MS),
              votingEndsOnTurn: currentTurn + firstChamber.votingDurationHours,
              updatedAt: now,
            },
          }
        );
        if (!opened.modifiedCount) return;
        await afterCommit(db, async () => {
          voteOpenings.push({ bill: { ...bill, currentChamber: chamberType }, chamberType });
        });
        recordTransition(result, "active", bill, "proposed", currentTurn);
        result.billsProcessed++;
      });
    }
    await afterCommit(db, () => notifyBillsVoteOpen(unboundDb(db), voteOpenings));
  }

  // A bounded batch per chamber gives a player leader the final decision;
  // vacant or NPP-led chambers retain automatic progression.
  if (isUsFloorLeadershipCountry(config.country) && config.level === "national") {
    const processFloorChamber = async (chamber: "house" | "senate") => {
      const pending = await billsCollection(db)
        .find(
          {
            countryId: "US",
            floorLeadershipGate: true,
            currentChamber: chamber,
            status: { $in: ["proposed", "passed_origin"] },
          },
          { projection: { _id: 1 } }
        )
        .sort({ proposedAt: 1, _id: 1 })
        .limit(100)
        .toArray();
      if (!pending.length || (await seatedPlayerFloorLeader(db, chamber))) return;
      await withBillTransaction(db, result, async (tx) => {
        if (await seatedPlayerFloorLeader(tx, chamber)) return;
        await bumpFloorVoteRevision(tx, chamber);
        const bills = await billsCollection(tx)
          .find(
            {
              _id: { $in: pending.map((bill) => bill._id) },
              countryId: "US",
              floorLeadershipGate: true,
              currentChamber: chamber,
              status: { $in: ["proposed", "passed_origin"] },
            },
            { projection: { supplyStatement: 0 } }
          )
          .toArray();
        if (!bills.length) return;
        const opened = await billsCollection(tx).bulkWrite(
          bills.map((bill) => ({
            updateOne: {
              filter: {
                _id: bill._id,
                status: bill.status,
                floorLeadershipGate: true,
                currentChamber: chamber,
              },
              update: { $set: floorOpeningFields(bill, now, currentTurn) },
            },
          }))
        );
        if (opened.matchedCount !== bills.length)
          throw new Error("Floor vote batch changed during opening");
        for (const bill of bills) {
          recordTransition(
            result,
            bill.status === "proposed" ? "active" : "active_other",
            bill,
            bill.status,
            currentTurn
          );
          result.billsProcessed++;
        }
        await afterCommit(tx, () =>
          notifyBillsVoteOpen(
            unboundDb(tx),
            bills.map((bill) => ({ bill, chamberType: chamber }))
          )
        );
      });
    };
    await processFloorChamber("house");
    await processFloorChamber("senate");
  }

  // ── Close each chamberVote stage in graph order. ──
  for (const stage of chamberStages) {
    if (mayHaveStatus(stage.status))
      await closeChamberVoteStage(db, config, stage, now, currentTurn, result, rng);
  }

  // ── Expire executiveAction windows (pocket-sign on timeout). ──
  for (const stage of config.stages) {
    if (stage.kind === "executiveAction" && stage.windowHours > 0 && mayHaveStatus(stage.status)) {
      await closeExecutiveStage(db, config, stage, now, currentTurn, result);
    }
  }

  // ── Resolve expired override votes. ──
  for (const stage of config.stages) {
    if (stage.kind === "override" && mayHaveStatus(stage.status)) {
      await closeOverrideStage(db, config, stage, now, currentTurn, result);
    }
  }

  // ── Close concurrent bicameral votes. ──
  // A stage kind with no dispatch is silently never closed: the bill sits at its status
  // forever and no tally assertion catches it.
  const concurrentStages = config.stages.filter(
    (s): s is ConcurrentVoteStage => s.kind === "concurrentVote"
  );
  if (concurrentStages.length > 0) {
    for (const stage of concurrentStages) {
      if (mayHaveStatus(stage.status))
        await closeConcurrentVoteStage(db, config, stage, now, currentTurn, result, preset);
    }
  }

  const recorded =
    preloaded && result.billsProcessed === 0
      ? preloaded.filter((bill) => config.originChambers.includes(bill.originChamber))
      : await billsCollection(db)
          .find(
            {
              $and: [billCountryScope(config)],
              originChamber: { $in: config.originChambers },
              "lifecycleReceipts.turn": currentTurn,
            },
            { projection: { _id: 1, countryId: 1, lifecycleReceipts: 1 } }
          )
          .toArray();
  const receipts = recorded.flatMap((bill) =>
    (bill.lifecycleReceipts ?? [])
      .filter((receipt) => receipt.turn === currentTurn)
      .map((receipt) => ({ bill, receipt }))
  );
  if (receipts.length > 0) {
    result.billsProcessed = result.billsPassed = result.billsFailed = result.billsVetoed = 0;
    result.enactedCategories = [];
    result.transitionedTo = {};
    for (const { bill, receipt } of receipts) {
      for (const key of ["billsProcessed", "billsPassed", "billsFailed", "billsVetoed"] as const)
        result[key] += receipt.counters[key];
      result.enactedCategories.push(...receipt.enactedCategories);
      for (const [status, count] of Object.entries(receipt.transitionedTo))
        result.transitionedTo[status] = (result.transitionedTo[status] ?? 0) + count;
      await captureBillStatusChanged({
        db,
        billId: bill._id.toString(),
        fromStatus: receipt.fromStatus,
        toStatus: receipt.toStatus,
        scope: "national",
        chamber: receipt.chamber,
        category: receipt.category,
        provisionFamily: receipt.provisionFamily,
        voteMargin: receipt.voteMargin,
        nationId: bill.countryId ?? config.country,
        turn: receipt.turn,
      });
    }
  }
  billStatusTransitions.delete(result);
  return result;
}

async function closeOverrideStage(
  db: Db,
  config: BillLifecycleConfig,
  stage: OverrideStage,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult
): Promise<void> {
  const expiredFilter: Record<string, unknown> = {
    $and: [billCountryScope(config)],
    status: stage.status,
    $or: [
      { overrideVotingEndsOnTurn: { $lte: currentTurn } },
      { overrideVotingEndsOnTurn: { $exists: false }, overrideVotingEndsAt: { $lte: now } },
    ],
    originChamber: { $in: config.originChambers },
  };
  const expired = await readLifecycleStage(
    db,
    config,
    stage.status,
    result,
    expiredFilter as Filter<Bill>,
    (bill) =>
      billDeadlineReached(
        bill.overrideVotingEndsOnTurn,
        bill.overrideVotingEndsAt,
        currentTurn,
        now
      )
  );
  if (expired.length === 0) return;

  // Per-country seat map, cached - 2/3 of the SEATS in each chamber (#0952),
  // seat-weighted so multi-seat officials count correctly.
  const seatByCountry = new Map<string, ChamberSeatMap>();
  const getSeatData = async (countryId: string): Promise<ChamberSeatMap> => {
    let data = seatByCountry.get(countryId);
    if (!data) {
      const seatFilter: Record<string, unknown> = {
        officeType: { $in: stage.chambers },
        countryId,
      };
      const officials = await electedOfficialsCollection(db)
        .find(seatFilter as Filter<ElectedOfficial>)
        .project<ScopedVoteOfficial>({
          characterId: 1,
          countryId: 1,
          nppId: 1,
          officeType: 1,
          seatsHeld: 1,
        })
        .toArray();
      data = buildChamberSeatMap(officials);
      seatByCountry.set(countryId, data);
    }
    return data;
  };

  for (const storedBill of expired) {
    await withBillTransaction(db, result, async (db) => {
      const bill = { ...storedBill, countryId: storedBill.countryId ?? config.country };
      const claimRevision = voteRevisionFilter(bill, ["vetoOverrideVotes"]);
      const seatData = await getSeatData(bill.countryId ?? "US");
      const tally = tallyOverrideByChamber(bill.vetoOverrideVotes, seatData);
      // Freeze the per-chamber override display so a later election cannot recompute
      // this concluded override against a new chamber composition (#0982).
      const overrideDisplaySnapshot = buildOverrideDisplay(bill.vetoOverrideVotes, seatData);

      const overridePassed = didVetoOverridePass(tally, seatData, stage.chambers);

      if (overridePassed) {
        const enacted = await claimStatusTransition(
          db,
          "bills",
          { _id: bill._id, status: stage.status, ...claimRevision },
          {
            $set: {
              status: "signed",
              presidentAction: "override",
              enactedAt: now,
              overrideEnactedAt: now,
              overrideDisplaySnapshot,
              updatedAt: now,
            },
          }
        );
        if (enacted) {
          // The snapshot was just written by the claim above - the in-memory bill
          // predates it, and onBillEnacted reads it for the Discord vote chart.
          await applyEnactedBillEffects(
            db,
            { ...bill, presidentAction: "override", overrideDisplaySnapshot },
            currentTurn,
            {
              effect: "Veto override legislation effect failed (engine):",
              enactment: "Bill enactment hook failed (engine veto override):",
            }
          );
          await afterCommit(db, () => awardLawmakerAchievementForSponsor(bill));
          await resolveNotifier(config)(db, bill, "signed");
          if (bill.category) result.enactedCategories.push(bill.category);
          recordTransition(result, "signed", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsPassed++;
        }
      } else {
        const failedClaimed = await claimStatusTransition(
          db,
          "bills",
          { _id: bill._id, status: stage.status, ...claimRevision },
          {
            $set: {
              status: "override_failed",
              overrideFailedAt: now,
              overrideDisplaySnapshot,
              updatedAt: now,
            },
          }
        );
        if (failedClaimed) {
          // Forensic audit trail (flag-gated, fire-and-forget) - legacy US envelope
          // shape; houseFor/senateFor stay named for the US chambers' tally keys.
          await afterCommit(db, async () => {
            recordAudit({
              source: "turn",
              phase: "billLifecycle",
              action: "bill.fail",
              category: "governance",
              subject: { type: "bill", id: bill._id.toString(), name: bill.title },
              refs: { billId: bill._id },
              meta: {
                chamber: "veto_override",
                houseFor: tally.houseFor,
                senateFor: tally.senateFor,
              },
              outcome: "ok",
            });
          });
          await resolveNotifier(config)(db, bill, "failed");
          recordTransition(result, "override_failed", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsFailed++;
        }
      }
    });
  }
}

async function closeExecutiveStage(
  db: Db,
  config: BillLifecycleConfig,
  stage: ExecutiveActionStage,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult
): Promise<void> {
  // The active sign/veto is driven by the executive-action API endpoint; the
  // engine only handles the deadline expiring - pocket-sign into law.
  const expiredFilter: Record<string, unknown> = {
    $and: [billCountryScope(config)],
    status: stage.status,
    $or: [
      { presidentActionDeadlineOnTurn: { $lte: currentTurn } },
      {
        presidentActionDeadlineOnTurn: { $exists: false },
        presidentActionDeadline: { $lte: now },
      },
    ],
    originChamber: { $in: config.originChambers },
  };
  const expired = await readLifecycleStage(
    db,
    config,
    stage.status,
    result,
    expiredFilter as Filter<Bill>,
    (bill) =>
      billDeadlineReached(
        bill.presidentActionDeadlineOnTurn,
        bill.presidentActionDeadline,
        currentTurn,
        now
      )
  );

  for (const storedBill of expired) {
    await withBillTransaction(db, result, async (db) => {
      const bill = { ...storedBill, countryId: storedBill.countryId ?? config.country };
      const enacted = await claimStatusTransition(
        db,
        "bills",
        { _id: bill._id, status: stage.status },
        {
          $set: {
            status: "signed",
            presidentAction: "unsigned_law",
            enactedAt: now,
            updatedAt: now,
          },
        }
      );
      if (!enacted) return;
      await applyEnactedBillEffects(db, bill, currentTurn, {
        effect: "Legislation effect apply failed (engine pocket-sign):",
        enactment: "Bill enactment hook failed (engine pocket-sign):",
      });
      await resolveNotifier(config)(db, bill, "signed");
      await afterCommit(db, () => awardLawmakerAchievementForSponsor(bill));
      if (bill.category) result.enactedCategories.push(bill.category);
      recordTransition(result, "signed", bill, stage.status, currentTurn);
      result.billsProcessed++;
      result.billsPassed++;
    });
  }
}

async function closeChamberVoteStage(
  db: Db,
  config: BillLifecycleConfig,
  stage: ChamberVoteStage,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult,
  rng: () => number
): Promise<void> {
  const voteOpenings: Array<{ bill: Bill; chamberType: string }> = [];
  const onTurnField =
    stage.voteField === "otherChamberVotes" ? "otherChamberVotingEndsOnTurn" : "votingEndsOnTurn";
  const dateField =
    stage.voteField === "otherChamberVotes" ? "otherChamberVotingEndsAt" : "votingEndsAt";

  const expiredFilter: Record<string, unknown> = {
    $and: [billCountryScope(config)],
    status: stage.status,
    $or: [
      { [onTurnField]: { $lte: currentTurn } },
      { [onTurnField]: { $exists: false }, [dateField]: { $lte: now } },
    ],
    originChamber: { $in: config.originChambers },
  };
  const expired = await readLifecycleStage(
    db,
    config,
    stage.status,
    result,
    expiredFilter as Filter<Bill>,
    (bill) => billDeadlineReached(bill[onTurnField], bill[dateField], currentTurn, now)
  );

  const bills = expired.map((storedBill) => ({
    ...storedBill,
    countryId: storedBill.countryId ?? config.country,
  }));
  const officials = await loadVoteOfficials(
    db,
    bills.map((bill) => ({
      countryId: bill.countryId ?? "US",
      officeType: stage.officeTypeFor(bill),
      voteKeys: Object.keys(bill[stage.voteField] ?? {}),
    }))
  );

  for (const bill of bills) {
    await withBillTransaction(db, result, async (db) => {
      const claimRevision = voteRevisionFilter(bill, [stage.voteField]);
      const officeType = stage.officeTypeFor(bill);
      const res = await resolvePhaseVotes(
        db,
        bill,
        {
          voteField: stage.voteField,
          officeType,
          countryId: bill.countryId ?? "US",
          officials,
        },
        currentTurn
      );
      const fields = tallyFields(stage.voteField, res);
      const passed =
        stage.passCheck?.(bill, res.totals) ??
        (await evaluatePassRule(db, bill, stage.passRule, res.totals, config.governmentType));

      if (!passed) {
        // Bill-dependent reject routing (JP Sangiin: sangiin-origin fails; else the
        // Shūgiin gets a 2/3 override). Absent onRejectFn, reject always fails.
        const rejectOutcome = stage.onRejectFn ? stage.onRejectFn(bill) : stage.onReject;
        if (typeof rejectOutcome === "object" && rejectOutcome.toStatus) {
          const targetStage = config.stages.find((s) => s.status === rejectOutcome.toStatus);
          if (targetStage?.kind === "chamberVote") {
            await enterChamberVoteStage(
              db,
              config,
              stage,
              targetStage,
              bill,
              fields,
              now,
              currentTurn,
              result,
              claimRevision,
              voteOpenings
            );
            return;
          }
        }
        const claimed = await claimStatusTransition(
          db,
          "bills",
          { _id: bill._id, status: stage.status, ...claimRevision },
          { $set: { status: "failed", ...fields, failedAt: now, updatedAt: now } }
        );
        if (claimed) {
          if (config.onChamberDefeat && res.totals.for + res.totals.against > 0)
            await config.onChamberDefeat(db, bill, now);
          // Forensic audit trail (flag-gated, fire-and-forget) - mirrors the legacy
          // US resolver's bill.fail envelopes; the engine records for every country.
          await afterCommit(db, async () => {
            recordAudit({
              source: "turn",
              phase: "billLifecycle",
              action: "bill.fail",
              category: "governance",
              subject: { type: "bill", id: bill._id.toString(), name: bill.title },
              refs: { billId: bill._id },
              meta: {
                chamber: stage.voteField === "otherChamberVotes" ? "other" : "origin",
                votesFor: res.totals.for,
                votesAgainst: res.totals.against,
              },
              outcome: "ok",
            });
          });
          await resolveNotifier(config)(db, bill, "failed");
          recordTransition(result, "failed", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsFailed++;
        }
        return;
      }

      if (bill.usPresidentialAmendment && stage.voteField === "otherChamberVotes") {
        const opened = await openPresidentialRatification(
          db,
          bill,
          { _id: bill._id, status: bill.status, ...claimRevision },
          fields,
          currentTurn,
          now
        );
        if (opened) {
          await resolveNotifier(config)(db, bill, "ratifying");
          recordTransition(result, "ratifying", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsPassed++;
        }
        return;
      }

      // Passed - resolve the target of this transition.
      // Joint bills skip the second chamber and go straight to the executive stage,
      // regardless of this stage's onPassStatus (which points at the second chamber).
      const isJointShortCircuit =
        config.flags?.jointSkipsSecondChamber &&
        bill.originChamber === "joint" &&
        stage.voteField === "votes";
      if (isJointShortCircuit) {
        const jointExec = config.stages.find(
          (s): s is ExecutiveActionStage => s.kind === "executiveAction"
        );
        if (jointExec) {
          await enterExecutive(
            db,
            bill,
            jointExec,
            stage.voteField,
            fields,
            now,
            currentTurn,
            result,
            claimRevision
          );
          return;
        }
      }

      // RP-mode US congress is unicameral (no Senate seats): route passed House
      // bills straight to Presidential assent/veto so they never stall.
      if (
        countryHasFeature("usAdmin", config.country) &&
        config.level === "national" &&
        stage.voteField === "votes" &&
        bill.currentChamber === "house"
      ) {
        const gsMode = await gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(
          db
        ).findOne({ _id: "current" }, { projection: { regionMode: 1 } });
        const senateSeatCount =
          gsMode?.regionMode === "rp"
            ? 0
            : await seatsCollection(db).countDocuments({
                countryId: config.country,
                electionType: "senate",
              });
        if (
          shouldRouteUsHouseBillDirectlyToExecutive({
            countryId: bill.countryId ?? config.country,
            currentChamber: bill.currentChamber,
            voteField: stage.voteField,
            regionMode: gsMode?.regionMode,
            senateSeatCount,
          })
        ) {
          const execStage = config.stages.find(
            (s): s is ExecutiveActionStage => s.kind === "executiveAction"
          );
          if (execStage) {
            await enterExecutive(
              db,
              bill,
              execStage,
              stage.voteField,
              fields,
              now,
              currentTurn,
              result,
              claimRevision
            );
            return;
          }
        }
      }

      const omnibusPlan = planOmnibusChamberPass(config, bill, now);
      if (omnibusPlan?.kind === "executive") {
        await enterExecutive(
          db,
          bill,
          omnibusPlan.execStage,
          stage.voteField,
          { ...fields, ...omnibusPlan.extraFields },
          now,
          currentTurn,
          result,
          claimRevision
        );
        return;
      }
      if (omnibusPlan?.kind === "enact") {
        await enterSigned(
          db,
          config,
          bill,
          stage.status,
          stage.voteField,
          { ...fields, ...omnibusPlan.extraFields },
          now,
          currentTurn,
          result,
          claimRevision
        );
        return;
      }
      if (omnibusPlan?.kind === "chamber") {
        await enterChamberVoteStage(
          db,
          config,
          stage,
          omnibusPlan.targetStage,
          bill,
          fields,
          now,
          currentTurn,
          result,
          claimRevision,
          voteOpenings,
          omnibusPlan.options
        );
        return;
      }

      const nextStage = config.stages.find((s) => s.status === stage.onPassStatus);
      if (nextStage?.kind === "executiveAction") {
        // UK Lords revision flavor: small chance to hold Royal Assent 1-2 turns.
        const lords = config.lordsRevisionFlavor;
        const delayTurns = lords ? resolveRevisionDelay(lords, rng) : null;
        if (delayTurns != null) {
          await enterLordsRevisionHold(
            db,
            config,
            bill,
            stage.voteField,
            fields,
            now,
            currentTurn,
            delayTurns,
            result,
            claimRevision
          );
          return;
        }
        // Zero-window assent (e.g. UK Royal Assent) enacts immediately; a real
        // action window (US President) enters the window; intl-org bills that
        // don't require executive action are signed directly.
        // UK with lordsRevisionFlavor that missed the roll also enacts immediately
        // even though windowHours > 0 (the window exists only for delayed bills).
        if (
          nextStage.windowHours === 0 ||
          config.lordsRevisionFlavor != null ||
          (stage.execActionCheckOnPass &&
            !billRequiresExecutiveAction(bill, config.hasPresidentialExecutive))
        ) {
          await enterSigned(
            db,
            config,
            bill,
            stage.status,
            stage.voteField,
            fields,
            now,
            currentTurn,
            result,
            claimRevision
          );
        } else {
          await enterExecutive(
            db,
            bill,
            nextStage,
            stage.voteField,
            fields,
            now,
            currentTurn,
            result,
            claimRevision
          );
        }
      } else if (nextStage?.kind === "chamberVote") {
        // Next stage is another chamber vote - advance into it (reset its votes).
        await enterChamberVoteStage(
          db,
          config,
          stage,
          nextStage,
          bill,
          fields,
          now,
          currentTurn,
          result,
          claimRevision,
          voteOpenings
        );
      } else {
        // Terminal pass (no next stage) - enact directly (e.g. UK single chamber).
        await enterSigned(
          db,
          config,
          bill,
          stage.status,
          stage.voteField,
          fields,
          now,
          currentTurn,
          result,
          claimRevision
        );
      }
    });
  }
  await afterCommit(db, () => notifyBillsVoteOpen(unboundDb(db), voteOpenings));
}

/**
 * Advance a passing bill INTO another chamberVote stage: set the new
 * currentChamber, reset the target stage's vote field + voting window, and (only
 * when the target reuses a DIFFERENT vote field) freeze the passing stage's
 * result via `fields`. A same-field re-entry (JP cabinet→active, reject→override)
 * starts a genuinely fresh vote, so the passing result is not carried.
 */
async function enterChamberVoteStage(
  db: Db,
  config: BillLifecycleConfig,
  passingStage: ChamberVoteStage,
  targetStage: ChamberVoteStage,
  bill: Bill,
  fields: Record<string, unknown>,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult,
  claimRevision: Record<string, unknown>,
  voteOpenings: Array<{ bill: Bill; chamberType: string }>,
  transition?: OmnibusChamberTransitionOptions
): Promise<void> {
  const nextChamber =
    transition?.overrideNextChamber ??
    targetStage.chamberOnEnter?.(bill) ??
    otherChamber(bill.originChamber as "house" | "senate");
  const hours = targetStage.votingDurationHours;
  const carry = passingStage.voteField !== targetStage.voteField ? fields : {};
  if (
    isUsFloorLeadershipCountry(config.country) &&
    config.level === "national" &&
    bill.floorLeadershipGate &&
    targetStage.status === "active_other"
  ) {
    const claimed = await claimStatusTransition(
      db,
      "bills",
      { _id: bill._id, status: passingStage.status, ...claimRevision },
      {
        $set: {
          status: "passed_origin",
          currentChamber: nextChamber,
          ...carry,
          passedOriginAt: now,
          sentToOtherChamberAt: now,
          otherChamberVotesFor: 0,
          otherChamberVotesAgainst: 0,
          otherChamberVotesAbstain: 0,
          otherChamberVotes: {},
          updatedAt: now,
        },
      }
    );
    if (!claimed) return;
    recordTransition(result, "passed_origin", bill, passingStage.status, currentTurn);
    result.billsProcessed++;
    return;
  }
  const windowReset: Record<string, unknown> =
    targetStage.voteField === "otherChamberVotes"
      ? {
          passedOriginAt: now,
          sentToOtherChamberAt: now,
          otherChamberVotingStartedAt: now,
          otherChamberVotingEndsAt: new Date(now.getTime() + hours * HOUR_MS),
          otherChamberVotingEndsOnTurn: currentTurn + hours,
          otherChamberVotesFor: 0,
          otherChamberVotesAgainst: 0,
          otherChamberVotesAbstain: 0,
          otherChamberVotes: {},
        }
      : {
          votingStartedAt: now,
          votingEndsAt: new Date(now.getTime() + hours * HOUR_MS),
          votingEndsOnTurn: currentTurn + hours,
          votesFor: 0,
          votesAgainst: 0,
          votesAbstain: 0,
          votes: {},
        };
  const unset = chamberTransitionUnsetFields(
    targetStage.voteField,
    targetStage.clearWhippedFrom,
    transition?.clearTargetVoteTrail
  );
  const claimed = await claimStatusTransition(
    db,
    "bills",
    { _id: bill._id, status: passingStage.status, ...claimRevision },
    {
      $set: {
        status: targetStage.status,
        currentChamber: nextChamber,
        ...carry,
        ...windowReset,
        ...(transition?.extraSet ?? {}),
        updatedAt: now,
      },
      ...(unset ? { $unset: unset } : {}),
    }
  );
  if (claimed) {
    await targetStage.onEnterHook?.(db, bill);
    await afterCommit(db, async () => {
      voteOpenings.push({
        bill: { ...bill, currentChamber: nextChamber },
        chamberType: nextChamber,
      });
    });
    // A config status string is always a real bill status.
    await resolveNotifier(config)(db, bill, targetStage.status as Bill["status"]);
    recordTransition(result, targetStage.status, bill, passingStage.status, currentTurn);
    result.billsProcessed++;
    result.billsPassed++;
  }
}

/**
 * UK Lords revision hold - bill sits in `enrolled` with chamber "lords" for
 * 1-2 turns (wire + sponsor ping only; no Lords seats). closeExecutiveStage
 * pocket-enacts when the deadline turn arrives.
 */
async function enterLordsRevisionHold(
  db: Db,
  config: BillLifecycleConfig,
  bill: Bill,
  voteField: "votes" | "otherChamberVotes",
  fields: Record<string, unknown>,
  now: Date,
  currentTurn: number,
  delayTurns: number,
  result: BillLifecycleResult,
  claimRevision: Record<string, unknown>
): Promise<void> {
  const passedAtField =
    voteField === "otherChamberVotes" ? "passedOtherChamberAt" : "passedOriginAt";
  const claimed = await claimStatusTransition(
    db,
    "bills",
    { _id: bill._id, status: bill.status, ...claimRevision },
    {
      $set: {
        status: "enrolled",
        currentChamber: "lords",
        ...fields,
        [passedAtField]: now,
        sentToPresidentAt: now,
        presidentActionDeadline: new Date(now.getTime() + delayTurns * HOUR_MS),
        presidentActionDeadlineOnTurn: currentTurn + delayTurns,
        updatedAt: now,
      },
    }
  );
  if (!claimed) return;

  await resolveNotifier(config)(db, bill, "enrolled");
  recordTransition(result, "enrolled", bill, bill.status, currentTurn);
  result.billsProcessed++;
  result.billsPassed++;

  try {
    await afterCommit(db, () =>
      createSystemNewsPost(
        `"${bill.title}" has cleared the Commons and faces a short Lords revision before Royal Assent - a procedural ping-pong, not a second elected chamber.`,
        "legislation",
        { title: "Lords Revision Holds Bill" }
      )
    );
  } catch {
    // Wire is best-effort.
  }
}

/**
 * Close a concurrent bicameral vote.
 *
 * Lives here rather than in its own module because it reuses `tallyFields`,
 * `enterSigned` and `enterExecutive`, and splitting it out would either duplicate them
 * or create a circular import.
 */
async function closeConcurrentVoteStage(
  db: Db,
  config: BillLifecycleConfig,
  stage: ConcurrentVoteStage,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult,
  preset?: string
): Promise<void> {
  // The CLOSE filter ANDs the deadline pairs - a bill must not close while a chamber is
  // still voting. (The NPP FETCH filter ORs them: poll while EITHER is open.)
  const expiredFilter: Record<string, unknown> = {
    status: stage.status,
    $and: [
      billCountryScope(config),
      {
        $or: [
          { votingEndsOnTurn: { $lte: currentTurn } },
          { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
        ],
      },
      {
        $or: [
          { otherChamberVotingEndsOnTurn: { $lte: currentTurn } },
          {
            otherChamberVotingEndsOnTurn: { $exists: false },
            otherChamberVotingEndsAt: { $lte: now },
          },
        ],
      },
    ],
    originChamber: { $in: config.originChambers },
  };

  const expired = await readLifecycleStage(
    db,
    config,
    stage.status,
    result,
    expiredFilter as Filter<Bill>,
    (bill) =>
      billDeadlineReached(bill.votingEndsOnTurn, bill.votingEndsAt, currentTurn, now) &&
      billDeadlineReached(
        bill.otherChamberVotingEndsOnTurn,
        bill.otherChamberVotingEndsAt,
        currentTurn,
        now
      )
  );
  const bills = expired.map((storedBill) => ({
    ...storedBill,
    countryId: storedBill.countryId ?? config.country,
  }));
  const officials = await loadVoteOfficials(
    db,
    bills.flatMap((bill) => {
      const ctx = {
        currentChamber: bill.currentChamber ?? "",
        countryId: bill.countryId,
        preset,
      };
      return stage.chambersFor(ctx).map((officeType) => {
        const voteField = stage.voteFieldFor(ctx, officeType);
        return {
          countryId: bill.countryId ?? "US",
          officeType,
          voteKeys: Object.keys(bill[voteField] ?? {}),
        };
      });
    })
  );

  for (const bill of bills) {
    await withBillTransaction(db, result, async (db) => {
      const ctx = {
        currentChamber: bill.currentChamber ?? "",
        countryId: bill.countryId,
        preset,
      };

      // Resolved PER BILL, not taken from the stage alone: nat/priv supersedes to
      // two-thirds and is provision-driven. `evaluatePassRule` is deliberately NOT reused
      // - it bundles Senate cloture, which a concurrent bill never faces (the filibuster
      // route refuses these outright).
      const { rule } = getBillPassRule(
        config.governmentType ??
          getCountryConfig((bill.countryId ?? "US") as CountryId, preset).governmentType,
        billHasNatPrivProvision(bill.provisions),
        billHasDeclareWar(bill.provisions),
        Boolean(bill.usPresidentialAmendment) || billHasConstitutionalReform(bill.provisions)
      );

      const chamberOfficeTypes = stage.chambersFor(ctx);
      const voteFields = chamberOfficeTypes.map((officeType) =>
        stage.voteFieldFor(ctx, officeType)
      );
      const claimRevision = voteRevisionFilter(bill, voteFields);
      let fields: Record<string, unknown> = {};
      let allPassed = true;
      for (const officeType of chamberOfficeTypes) {
        const voteField = stage.voteFieldFor(ctx, officeType);
        const res = await resolvePhaseVotes(
          db,
          bill,
          { voteField, officeType, countryId: bill.countryId ?? "US", officials },
          currentTurn
        );
        // `tallyFields` is parameterised by voteField, so calling it per chamber gives
        // each its own totals AND its own frozen snapshot (#0982).
        fields = { ...fields, ...tallyFields(voteField, res) };
        if (!meetsBillPassRule(res.totals.for, res.totals.against, rule)) allPassed = false;
      }

      if (!allPassed) {
        const claimed = await claimStatusTransition(
          db,
          "bills",
          { _id: bill._id, status: stage.status, ...claimRevision },
          { $set: { status: "failed", ...fields, failedAt: now, updatedAt: now } }
        );
        if (claimed) {
          await resolveNotifier(config)(db, bill, "failed");
          recordTransition(result, "failed", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsFailed++;
        }
        return;
      }

      if (bill.usPresidentialAmendment) {
        const opened = await openPresidentialRatification(
          db,
          bill,
          { _id: bill._id, status: bill.status, ...claimRevision },
          { ...fields, passedOriginAt: now },
          currentTurn,
          now
        );
        if (opened) {
          await resolveNotifier(config)(db, bill, "ratifying");
          recordTransition(result, "ratifying", bill, stage.status, currentTurn);
          result.billsProcessed++;
          result.billsPassed++;
        }
        return;
      }

      // Passed. Reproduce the DISPATCH only - `enterSigned` already contains
      // applyLegislationEffect, onBillEnacted, the notifier, the achievement award,
      // recordTransition and the counters. Calling any of those alongside it double-enacts.
      const execStage = config.stages.find(
        (s): s is ExecutiveActionStage => s.kind === "executiveAction"
      );
      if (
        stage.execActionCheckOnPass &&
        execStage &&
        billRequiresExecutiveAction(bill, config.hasPresidentialExecutive)
      ) {
        await enterExecutive(
          db,
          bill,
          execStage,
          "votes",
          fields,
          now,
          currentTurn,
          result,
          claimRevision
        );
        return;
      }
      // A concurrent close has TWO passage moments. `enterSigned` spreads `...fields`
      // before `[passedAtField]`, so putting the other chamber's stamp in `fields` lets it
      // set `passedOriginAt` itself - no signature change.
      await enterSigned(
        db,
        config,
        bill,
        stage.status,
        "votes",
        { ...fields, passedOtherChamberAt: now },
        now,
        currentTurn,
        result,
        claimRevision
      );
    });
  }
}

async function enterExecutive(
  db: Db,
  bill: Bill,
  execStage: ExecutiveActionStage,
  voteField: "votes" | "otherChamberVotes",
  fields: Record<string, unknown>,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult,
  claimRevision: Record<string, unknown>
): Promise<void> {
  const passedAtField =
    voteField === "otherChamberVotes" ? "passedOtherChamberAt" : "passedOriginAt";
  const claimed = await claimStatusTransition(
    db,
    "bills",
    { _id: bill._id, status: bill.status, ...claimRevision },
    {
      $set: {
        status: "enrolled",
        ...fields,
        [passedAtField]: now,
        sentToPresidentAt: now,
        presidentActionDeadline: new Date(now.getTime() + execStage.windowHours * HOUR_MS),
        presidentActionDeadlineOnTurn: currentTurn + execStage.windowHours,
        updatedAt: now,
      },
    }
  );
  if (claimed) {
    // enterExecutive (enrolled → President) is a US-only path; the US default
    // notifier applies. Parliamentary countries enact via enterSigned instead.
    await defaultNotifySponsor(db, bill, "enrolled");
    await afterCommit(db, () => notifyPresidentBillAwaitingSignature(unboundDb(db), bill));
    recordTransition(result, "enrolled", bill, bill.status, currentTurn);
    result.billsProcessed++;
    result.billsPassed++;
  }
}

async function enterSigned(
  db: Db,
  config: BillLifecycleConfig,
  bill: Bill,
  fromStatus: string,
  voteField: "votes" | "otherChamberVotes",
  fields: Record<string, unknown>,
  now: Date,
  currentTurn: number,
  result: BillLifecycleResult,
  claimRevision: Record<string, unknown>
): Promise<void> {
  const passedAtField =
    voteField === "otherChamberVotes" ? "passedOtherChamberAt" : "passedOriginAt";
  const claimed = await claimStatusTransition(
    db,
    "bills",
    { _id: bill._id, status: fromStatus, ...claimRevision },
    { $set: { status: "signed", ...fields, [passedAtField]: now, enactedAt: now, updatedAt: now } }
  );
  if (!claimed) return;
  // `fields` carries this chamber's fresh tally + vote snapshot, which the
  // in-memory bill predates - onBillEnacted reads them for the vote chart.
  await applyEnactedBillEffects(db, { ...bill, ...(fields as Partial<Bill>) }, currentTurn, {
    effect: "Legislation effect apply failed (engine signed):",
    enactment: "Bill enactment hook failed (engine signed):",
  });
  await resolveNotifier(config)(db, bill, "signed");
  await afterCommit(db, () => awardLawmakerAchievementForSponsor(bill));
  if (bill.category) result.enactedCategories.push(bill.category);
  recordTransition(result, "signed", bill, fromStatus, currentTurn);
  result.billsProcessed++;
  result.billsPassed++;
}
