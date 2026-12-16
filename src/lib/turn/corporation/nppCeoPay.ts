import { logger } from "@/lib/observability/logger";
import { recordAutopilotAssistants } from "./autopilotAssistantRecord";
// Every NPP-run corporation gets a pay review every 24 turns: the CEO
// demands a salary sized to level and trailing profit; owner accepts,
// counters, or replaces. Unanswered windows fall to the operator policy.
// Salary flows via the corporation turn; this pass only sets ceoSalary.
// Runs before sector calcs so today's salary pays this turn.
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation, CorporationCeoPay } from "@/lib/db/types/corporation";
import type { NPP } from "@/lib/db/types/npp";
import type { CountryId } from "@/lib/constants/countries";
import type { CorporationLookups } from "./types";
import {
  CEO_PAY_DEMAND_OPEN_TURNS,
  CEO_PAY_REVIEW_TURNS,
  DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE,
  ceoBaseSalary,
  ceoLevel,
  ceoPayDemand,
  ceoSalaryUnit,
  defaultPayAction,
  nextPayReviewTurn,
} from "@/lib/corporations/rules/nppCeoCareer";
import {
  DEFAULT_CEO_ALIGNMENT,
  archetypeMandateFit,
  ceoAlignmentEffects,
  derivedDebtRatioPct,
  effectiveSubsidiaryGovernanceGrade,
  evaluateMandateKpi,
  stepCeoAlignment,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { applyCeoKpiOutcome } from "@/lib/nppAutonomy/v6/rules/ceoTrackRecord";
import { deriveCeoArchetype } from "@/lib/npp/ceoArchetype";
import {
  corporationLane,
  gatherCaretakerAffiliations,
  pickCaretakerNpp,
} from "@/lib/corporations/caretakerCeo";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { recordNppCeoTrackRecords } from "./nppCeoTrackRecord";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { isSingleplayer } from "@/lib/singleplayer";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import type { Document } from "mongodb";

type NppCareer = Pick<NPP, "_id" | "ceoTrackRecord" | "personality">;

/** Corporations this pass manages. */
export function isNppCeoPayCorp(
  corp: Pick<Corporation, "ceoType" | "ceoId" | "suspended" | "countryOwnerId" | "ownershipState">
): boolean {
  return (
    corp.ceoType === "npp" &&
    corp.ceoId != null &&
    corp.suspended !== true &&
    !isStateOwned(corp as Corporation)
  );
}

/** First review turn allowed: 24 turns after the feature starts. */
export function earliestReviewTurn(startTurn: number): number {
  return startTurn + CEO_PAY_REVIEW_TURNS;
}

/** The CEO's level in the corporation's operating lane. */
export function levelFor(corp: Pick<Corporation, "type">, npp: NppCareer | undefined): number {
  const lane = corporationLane(corp);
  return ceoLevel(lane ? npp?.ceoTrackRecord?.[lane] : undefined);
}

export interface NppCeoPayResult {
  initialised: number;
  demands: number;
  autoAccepted: number;
  replaced: number;
}

export async function processNppCeoPay(
  db: Db,
  lookups: Pick<CorporationLookups, "corporations" | "sectorsByCorp">,
  turn: number,
  startTurn: number | undefined,
  now: Date = new Date()
): Promise<NppCeoPayResult> {
  const result: NppCeoPayResult = { initialised: 0, demands: 0, autoAccepted: 0, replaced: 0 };
  if (startTurn == null || turn < startTurn) return result;
  const earliest = earliestReviewTurn(startTurn);

  const corps = lookups.corporations.filter(isNppCeoPayCorp);
  if (corps.length === 0) return result;

  const ops: AnyBulkWriteOperation<Corporation>[] = [];
  const nppOps: AnyBulkWriteOperation<NPP>[] = [];
  const due: Corporation[] = [];
  const expired: Corporation[] = [];
  const newlySeen: Corporation[] = [];
  const kpiDue: Corporation[] = [];
  const alignmentDue: Corporation[] = [];

  for (const corp of corps) {
    const ceoId = corp.ceoId!.toString();
    const state = corp.ceoPay;
    if (!state || state.ceoId !== ceoId) {
      const fresh: CorporationCeoPay = {
        ceoId,
        appointedTurn: turn,
        nextReviewTurn: nextPayReviewTurn(turn, turn, earliest),
        alignment: DEFAULT_CEO_ALIGNMENT,
        alignmentUpdatedTurn: turn,
      };
      corp.ceoPay = fresh;
      newlySeen.push(corp);
      result.initialised++;
      continue;
    }
    const activeKpi = corp.groupDirection?.kpi;
    if (activeKpi && turn >= activeKpi.endTurn && state.lastGoalOutcome?.id !== activeKpi.id) {
      kpiDue.push(corp);
    }
    const hasSubsidiaryGovernance =
      corp.groupDirection != null ||
      corp.operatorPolicy != null ||
      corp.subsidiaryFormalizedAtTurn != null;
    if (
      hasSubsidiaryGovernance &&
      (state.alignmentUpdatedTurn == null ||
        turn - state.alignmentUpdatedTurn >= CEO_PAY_REVIEW_TURNS)
    ) {
      alignmentDue.push(corp);
    }
    if (state.demand) {
      if (turn >= state.demand.expiresTurn) expired.push(corp);
    } else if (turn >= state.nextReviewTurn) {
      due.push(corp);
    }
  }

  if (
    due.length > 0 ||
    expired.length > 0 ||
    newlySeen.length > 0 ||
    kpiDue.length > 0 ||
    alignmentDue.length > 0
  ) {
    const historyNeeded = [...new Set([...due, ...expired, ...kpiDue])];
    const nppNeeded = [...new Set([...historyNeeded, ...newlySeen, ...alignmentDue])];
    const nppIds = [...new Set(nppNeeded.map((c) => c.ceoId!.toString()))]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const npps =
      nppIds.length > 0
        ? await nppsCollection(db)
            .find({ _id: { $in: nppIds } })
            .project<NppCareer>({ ceoTrackRecord: 1, personality: 1 })
            .toArray()
        : [];
    const nppById = new Map(npps.map((n) => [n._id.toString(), n]));
    const trailing =
      historyNeeded.length > 0
        ? await trailingDailyResults(
            db,
            historyNeeded.map((c) => c._id),
            turn
          )
        : new Map<string, { revenue: number; profit: number; priorProfit: number }>();
    const plantsOf = (corp: Corporation) =>
      (lookups.sectorsByCorp.get(corp._id.toString()) ?? []).reduce(
        (n, s) => n + (Number.isFinite(s.plantCount) ? (s.plantCount as number) : 0),
        0
      );

    for (const corp of newlySeen) {
      const pay = { ...corp.ceoPay!, level: levelFor(corp, nppById.get(corp.ceoId!.toString())) };
      ops.push({ updateOne: { filter: { _id: corp._id }, update: { $set: { ceoPay: pay } } } });
      corp.ceoPay = pay;
    }

    // 1. Step daily CEO alignment for governed/directed subsidiaries.
    for (const corp of alignmentDue) {
      const npp = nppById.get(corp.ceoId!.toString());
      const archetype = npp?.personality ? deriveCeoArchetype(npp.personality) : undefined;
      const fit = archetypeMandateFit(
        archetype,
        corp.groupDirection?.objective,
        corp.groupDirection?.allowInvestment
      );
      const lockedGateCount = Object.values(corp.operatorPolicy?.actions ?? {}).filter(
        (p) => p === "never" || p === "ask"
      ).length;
      const level = corp.ceoPay?.level ?? levelFor(corp, npp);
      const nextAlignment = stepCeoAlignment({
        current: corp.ceoPay?.alignment,
        fit,
        compensationTier: corp.operatorPolicy?.compensationTier,
        lockedGateCount,
        ceoLevel: level,
      });
      corp.ceoPay = {
        ...corp.ceoPay!,
        alignment: nextAlignment,
        alignmentUpdatedTurn: turn,
      };
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $set: {
              "ceoPay.alignment": nextAlignment,
              "ceoPay.alignmentUpdatedTurn": turn,
            },
          },
        },
      });
    }

    // 2. Evaluate completed Mandate KPI goals.
    for (const corp of kpiDue) {
      const kpi = corp.groupDirection!.kpi!;
      const npp = nppById.get(corp.ceoId!.toString());
      const lane = corporationLane(corp);
      const t = trailing.get(corp._id.toString()) ?? { revenue: 0, profit: 0, priorProfit: 0 };
      const trailingMarginPct = t.revenue > 0 ? (t.profit / t.revenue) * 100 : 0;
      const debtRatioPct = derivedDebtRatioPct(corp);
      const evalRes = evaluateMandateKpi(
        kpi,
        {
          trailingMarginPct,
          currentPlantCount: plantsOf(corp),
          dividendRatePct: corp.dividendRate ?? 0,
          debtRatioPct,
          trailingProfitLocal: t.profit,
          excessCashLocal: Math.max(0, corp.liquidCapital ?? 0),
          compensationTier: corp.operatorPolicy?.compensationTier,
        },
        turn
      );

      let nextLevel = corp.ceoPay?.level ?? levelFor(corp, npp);
      if (npp && lane) {
        const updatedRecord = applyCeoKpiOutcome(
          npp.ceoTrackRecord?.[lane],
          {
            status: evalRes.outcome.status,
            turnsBonus: evalRes.turnsBonus,
            relMarginSamplePp: evalRes.relMarginSamplePp,
          },
          turn
        );
        npp.ceoTrackRecord = { ...(npp.ceoTrackRecord ?? {}), [lane]: updatedRecord };
        nextLevel = ceoLevel(updatedRecord);
        const nppUpdate: Record<string, unknown> = {
          $set: { [`ceoTrackRecord.${lane}`]: updatedRecord },
        };
        if ((evalRes.outcome.bonusPaidLocal ?? 0) > 0) {
          nppUpdate.$inc = { funds: evalRes.outcome.bonusPaidLocal };
        }
        nppOps.push({
          updateOne: { filter: { _id: npp._id }, update: nppUpdate },
        });
      }

      const nextAlignment = Math.max(
        0,
        Math.min(100, (corp.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT) + evalRes.alignmentDelta)
      );
      const nextRep = Math.max(
        0,
        Math.min(100, (corp.boardReputation ?? 50) + evalRes.boardReputationDelta)
      );
      const boardSeats = corp.boardOfDirectors ?? [];
      const laneRec = lane ? npp?.ceoTrackRecord?.[lane] : undefined;
      const nextGov = effectiveSubsidiaryGovernanceGrade({
        storedRating: corp.governanceRating,
        boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
        boardSeatTotal: boardSeats.length,
        boardReputation: nextRep,
        boardScandals: corp.boardScandals,
        kpisMet: laneRec?.kpisMet,
        kpisMissed: laneRec?.kpisMissed,
      });

      const corpSet: Record<string, unknown> = {
        "ceoPay.alignment": nextAlignment,
        "ceoPay.level": nextLevel,
        "ceoPay.lastGoalOutcome": evalRes.outcome,
        boardReputation: nextRep,
        governanceRating: nextGov,
      };
      if (evalRes.freezePayDemandUntilTurn != null) {
        corpSet["ceoPay.payDemandFrozenUntilTurn"] = evalRes.freezePayDemandUntilTurn;
      }
      if (evalRes.forCauseRemovalUntilTurn != null) {
        corpSet["ceoPay.forCauseRemovalUntilTurn"] = evalRes.forCauseRemovalUntilTurn;
      }
      const corpUpdate: Record<string, unknown> = {
        $set: corpSet,
        $unset: { "groupDirection.kpi": "" },
      };
      if ((evalRes.outcome.bonusPaidLocal ?? 0) > 0) {
        corpUpdate.$inc = { liquidCapital: -evalRes.outcome.bonusPaidLocal! };
        corp.liquidCapital = (corp.liquidCapital ?? 0) - evalRes.outcome.bonusPaidLocal!;
      }
      ops.push({ updateOne: { filter: { _id: corp._id }, update: corpUpdate } });

      corp.ceoPay = {
        ...corp.ceoPay!,
        alignment: nextAlignment,
        level: nextLevel,
        lastGoalOutcome: evalRes.outcome,
        ...(evalRes.freezePayDemandUntilTurn != null
          ? { payDemandFrozenUntilTurn: evalRes.freezePayDemandUntilTurn }
          : {}),
        ...(evalRes.forCauseRemovalUntilTurn != null
          ? { forCauseRemovalUntilTurn: evalRes.forCauseRemovalUntilTurn }
          : {}),
      };
      corp.boardReputation = nextRep;
      corp.governanceRating = nextGov;
      if (corp.groupDirection) delete corp.groupDirection.kpi;
    }

    // 3. Issue 24-turn pay demands on the convex superstar curve.
    for (const corp of due) {
      const npp = nppById.get(corp.ceoId!.toString());
      const lane = corporationLane(corp);
      const level = levelFor(corp, npp);
      const t = trailing.get(corp._id.toString()) ?? { revenue: 0, profit: 0, priorProfit: 0 };
      const growthRate =
        t.priorProfit > 0 ? (t.profit - t.priorProfit) / t.priorProfit : t.profit > 0 ? 0.1 : 0;
      const boardSeats = corp.boardOfDirectors ?? [];
      const laneRec = lane ? npp?.ceoTrackRecord?.[lane] : undefined;
      const govGrade = effectiveSubsidiaryGovernanceGrade({
        storedRating: corp.governanceRating,
        boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
        boardSeatTotal: boardSeats.length,
        boardReputation: corp.boardReputation,
        boardScandals: corp.boardScandals,
        kpisMet: laneRec?.kpisMet,
        kpisMissed: laneRec?.kpisMissed,
      });
      const payDemandFrozen = (corp.ceoPay?.payDemandFrozenUntilTurn ?? 0) >= turn;
      const amount = ceoPayDemand({
        level,
        trailingProfit: t.profit,
        plantCount: Math.max(1, plantsOf(corp)),
        growthRate,
        ambition: npp?.personality?.ambition ?? 50,
        loyalty: npp?.personality?.loyalty ?? 50,
        eraSalaryUnit: ceoSalaryUnit(t.revenue),
        currentSalary: corp.ceoSalary ?? 0,
        alignment: corp.ceoPay?.alignment,
        governanceRating: govGrade,
        compensationTier: corp.operatorPolicy?.compensationTier,
        payDemandFrozen,
      });
      const demand = {
        amount,
        turn,
        expiresTurn: turn + CEO_PAY_DEMAND_OPEN_TURNS,
        level,
        trailingProfit: Math.round(t.profit),
      };
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $set: { "ceoPay.demand": demand, "ceoPay.level": level } },
        },
      });
      corp.ceoPay = { ...corp.ceoPay!, demand, level };
      result.demands++;
    }

    const replacements: Corporation[] = [];
    for (const corp of expired) {
      const demand = corp.ceoPay!.demand!;
      const explicitShare = corp.operatorPolicy?.ceoPayAutoAcceptShare;
      const share = explicitShare ?? DEFAULT_CEO_PAY_AUTO_ACCEPT_SHARE;
      const action = defaultPayAction(demand.amount, demand.trailingProfit, share);
      const alienated = ceoAlignmentEffects(
        corp.ceoPay?.alignment,
        corp.operatorPolicy?.compensationTier
      ).resignationRisk;
      if (action === "accept" && !alienated) {
        const nextAlignment = Math.min(100, (corp.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT) + 6);
        const pay: CorporationCeoPay = {
          ...corp.ceoPay!,
          demand: undefined,
          nextReviewTurn: turn + CEO_PAY_REVIEW_TURNS,
          level: demand.level,
          alignment: nextAlignment,
          lastDecision: { turn, outcome: "accepted", salary: demand.amount, bySystem: true },
        };
        delete pay.demand;
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: { $set: { ceoSalary: demand.amount, ceoPay: pay } },
          },
        });
        corp.ceoSalary = demand.amount;
        corp.ceoPay = pay;
        result.autoAccepted++;
      } else if (
        corp.subsidiaryFormalizedAtTurn != null &&
        explicitShare === undefined &&
        !alienated
      ) {
        // Parent-controlled subsidiaries keep their appointed CEO on existing
        // pay when a review lapses without an explicit auto-fire threshold,
        // unless alignment has collapsed into resignation territory (<20).
        const heldSalary = corp.ceoSalary ?? 0;
        const nextAlignment = Math.max(0, (corp.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT) - 6);
        const pay: CorporationCeoPay = {
          ...corp.ceoPay!,
          demand: undefined,
          nextReviewTurn: turn + CEO_PAY_REVIEW_TURNS,
          level: demand.level,
          alignment: nextAlignment,
          lastDecision: { turn, outcome: "accepted", salary: heldSalary, bySystem: true },
        };
        delete pay.demand;
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: { $set: { ceoPay: pay } },
          },
        });
        corp.ceoPay = pay;
      } else {
        replacements.push(corp);
      }
    }
    result.replaced += await replaceCeos(
      db,
      replacements,
      turn,
      now,
      ops,
      true,
      (corp) => trailing.get(corp._id.toString())?.revenue ?? 0
    );
  }

  if (nppOps.length > 0) {
    await nppsCollection(db).bulkWrite(nppOps, { ordered: false });
  }
  if (ops.length > 0) {
    await corporationsCollection(db).bulkWrite(ops, { ordered: true });
  }
  return result;
}

/**
 * Seat a new NPP CEO on each corporation. The new CEO starts its own pay
 * schedule at its own level, on the base salary for that level. A corporation
 * with no free NPP in its country keeps the old CEO on its old salary and is
 * reviewed again next cycle. Returns how many were replaced; pushes writes.
 */
export async function replaceCeos(
  db: Db,
  corps: readonly Corporation[],
  turn: number,
  now: Date,
  ops: AnyBulkWriteOperation<Corporation>[],
  bySystem: boolean,
  dailyRevenueOf: (corp: Corporation) => number
): Promise<number> {
  if (corps.length === 0) return 0;
  const byCountry = new Map<string, Corporation[]>();
  for (const corp of corps) {
    const list = byCountry.get(corp.countryId) ?? [];
    list.push(corp);
    byCountry.set(corp.countryId, list);
  }
  let replaced = 0;
  for (const [countryId, list] of byCountry) {
    const affiliations = await gatherCaretakerAffiliations(db, countryId as CountryId, {
      withTrackRecords: true,
    });
    const taken = new Set<string>();
    for (const corp of list) {
      const pool = affiliations.map((a) => ({
        ...a,
        freeNpps: a.freeNpps.filter((n) => !taken.has(n.id)),
      }));
      const lane = corporationLane(corp);
      const nppId = pickCaretakerNpp(pool, undefined, lane);
      if (!nppId) {
        const pay: CorporationCeoPay = {
          ...corp.ceoPay!,
          demand: undefined,
          nextReviewTurn: turn + CEO_PAY_REVIEW_TURNS,
        };
        delete pay.demand;
        ops.push({ updateOne: { filter: { _id: corp._id }, update: { $set: { ceoPay: pay } } } });
        corp.ceoPay = pay;
        continue;
      }
      taken.add(nppId);
      const nppOid = new ObjectId(nppId);
      const chosenFree = pool.flatMap((a) => a.freeNpps).find((n) => n.id === nppId);
      const hiredLevel = ceoLevel(lane ? chosenFree?.trackRecord?.[lane] : undefined);
      const pay: CorporationCeoPay = {
        ceoId: nppId,
        appointedTurn: turn,
        nextReviewTurn: turn + CEO_PAY_REVIEW_TURNS,
        level: hiredLevel,
        alignment: DEFAULT_CEO_ALIGNMENT,
        alignmentUpdatedTurn: turn,
        lastDecision: { turn, outcome: "replaced", bySystem },
      };
      // A newly hired CEO starts on the base salary matching its earned lane level.
      const salary = Math.round(
        ceoBaseSalary(
          hiredLevel,
          ceoSalaryUnit(dailyRevenueOf(corp)),
          corp.operatorPolicy?.compensationTier
        )
      );
      // Tenure bookkeeping rides the same ordered bulk write: close any open
      // tenure, then append the new NPP's (see corporations/ceoHistory).
      ops.push(
        {
          updateOne: {
            filter: { _id: corp._id, ceoHistory: { $exists: true } },
            update: { $set: { "ceoHistory.$[t].endTurn": turn } },
            arrayFilters: [{ "t.endTurn": { $exists: false } }],
          },
        },
        {
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: { ceoId: nppOid, ceoSalary: salary, ceoPay: pay, updatedAt: now },
              $push: { ceoHistory: { holderId: nppOid, ceoType: "npp", startTurn: turn } },
            },
          },
        }
      );
      corp.ceoId = nppOid;
      corp.ceoSalary = salary;
      corp.ceoPay = pay;
      replaced++;
    }
  }
  return replaced;
}

/**
 * Trailing one-day (24 turn) revenue and pre-dividend profit per corporation,
 * in the company's currency, plus the prior day's profit for growth. One
 * aggregate over corporationHistory.
 */
export async function trailingDailyResults(
  db: Db,
  corpIds: readonly ObjectId[],
  turn: number
): Promise<Map<string, { revenue: number; profit: number; priorProfit: number }>> {
  const out = new Map<string, { revenue: number; profit: number; priorProfit: number }>();
  if (corpIds.length === 0) return out;
  const window = CEO_PAY_REVIEW_TURNS;
  const rows = await corporationHistoryCollection<Document>(db)
    .aggregate<{ _id: ObjectId; revenue: number; profit: number; priorProfit: number }>([
      {
        $match: {
          corporationId: { $in: [...corpIds] },
          turn: { $gt: turn - 2 * window, $lte: turn },
        },
      },
      {
        $group: {
          _id: "$corporationId",
          revenue: {
            $sum: { $cond: [{ $gt: ["$turn", turn - window] }, { $ifNull: ["$revenue", 0] }, 0] },
          },
          profit: {
            $sum: {
              $cond: [
                { $gt: ["$turn", turn - window] },
                { $ifNull: ["$incomePreDividends", 0] },
                0,
              ],
            },
          },
          priorProfit: {
            $sum: {
              $cond: [
                { $lte: ["$turn", turn - window] },
                { $ifNull: ["$incomePreDividends", 0] },
                0,
              ],
            },
          },
        },
      },
    ])
    .toArray();
  for (const r of rows) out.set(r._id.toString(), r);
  return out;
}

/**
 * The corporation turn's NPP CEO step: fold each NPP CEO's results into its
 * track record, then run pay reviews. Each pass changes no decision the rest
 * of the turn depends on, so a failure is logged and the turn continues.
 */
export async function runNppCeoCareerPasses(
  db: Db,
  lookups: Pick<CorporationLookups, "corporations" | "sectorsByCorp" | "nppCeoPayStartTurn">,
  turn: number
): Promise<void> {
  if (!isSingleplayer()) {
    const [state, config] = await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { fastMode: 1, subhourNppTurns: 1 } }
      ),
      gameConfigCollection(db).findOne({ _id: "default" }, { projection: { simSandbox: 1 } }),
    ]);
    const completed = (
      state as typeof state & { subhourNppTurns?: { completed?: { nppCeoCareerPasses?: number } } }
    )?.subhourNppTurns?.completed?.nppCeoCareerPasses;
    if (completed === turn && !state?.fastMode && !config?.simSandbox) return;
  }
  try {
    await recordAutopilotAssistants(db, lookups, turn);
  } catch (error) {
    logger.error("corporationTurn", "Autopilot assistant record pass failed", error);
  }
  try {
    await recordNppCeoTrackRecords(db, lookups, turn);
  } catch (error) {
    logger.error("corporationTurn", "NPP CEO track record pass failed", error);
  }
  try {
    await processNppCeoPay(db, lookups, turn, lookups.nppCeoPayStartTurn);
  } catch (error) {
    logger.error("corporationTurn", "NPP CEO pay pass failed", error);
  }
}

export async function runNppCeoCareerSubhour(db: Db, turn: number): Promise<{ completed: true }> {
  const [corporations, sectors, state] = await Promise.all([
    corporationsCollection(db).find({}).toArray(),
    corporateSectorsCollection(db)
      .find(
        {},
        {
          projection: {
            corporationId: 1,
            countryId: 1,
            sectorType: 1,
            revenue: 1,
            realizedRevenue: 1,
            profitMargin: 1,
            effectiveProfitMargin: 1,
            mothballed: 1,
            plantsPnl: 1,
            plantCount: 1,
          },
        }
      )
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { nppCeoPayStartTurn: 1 } }),
  ]);
  const sectorsByCorp = new Map<string, typeof sectors>();
  for (const sector of sectors) {
    const key = sector.corporationId.toString();
    const group = sectorsByCorp.get(key) ?? [];
    group.push(sector);
    sectorsByCorp.set(key, group);
  }
  const lookups = { corporations, sectorsByCorp };
  await recordAutopilotAssistants(db, lookups, turn);
  await recordNppCeoTrackRecords(db, lookups, turn);
  await processNppCeoPay(db, lookups, turn, state?.nppCeoPayStartTurn);
  return { completed: true };
}
