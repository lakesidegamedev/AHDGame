import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { invalidateCachedCountryState } from "@/lib/countryState/cache";
import { gdpToAnchor, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { listActiveConflicts } from "@/lib/db/collections/conflicts";
import { bilateralStandingCollection } from "@/lib/db/repositories/bilateralStanding";
import { countryAlignmentsCollection } from "@/lib/db/repositories/countryAlignments";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import type { CountryState } from "@/lib/db/types/countryState";
import type { BilateralStandingDoc } from "@/lib/db/types/diplomacy";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { NationalGoals } from "@/lib/db/types/nationalGoals";
import { opposedBelligerents } from "@/lib/military/occupation";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import {
  alignmentSimilarity,
  bilateralTradeDependence,
  memberOrganizations,
} from "@/lib/nppAutonomy/foreignPolicyShared";
import {
  NATIONAL_GOALS_TURNS,
  NATIONAL_GOAL_APPROVAL,
  chooseNationalGoals,
  chooseTies,
  goalMet,
  readingFor,
  type CountryReading,
  type TieEvidence,
} from "./rules/nationalGoals";

/** One read of everything goals are measured against, shared by every country. */
async function loadWorld(db: Db) {
  const [preset, budgets, approvals, wars, standings] = await Promise.all([
    loadWorldPreset(db),
    federalBudgetCollection(db)
      .find(
        {},
        {
          projection: {
            countryId: 1,
            gdp: 1,
            debtToGdpRatio: 1,
            "economicFactors.inflationRate": 1,
            "economicFactors.gdpGrowth": 1,
          },
        }
      )
      .toArray(),
    governmentApprovalsCollection(db)
      .find({}, { projection: { approvalRating: 1 } })
      .toArray(),
    listActiveConflicts(db),
    bilateralStandingCollection<BilateralStandingDoc>(db)
      .find({}, { projection: { countryA: 1, countryB: 1, score: 1 } })
      .toArray(),
  ]);
  const countryIds = budgets.map((b) => b.countryId as CountryId);
  const docIds = new Map(countryIds.map((id) => [getNationalDocId(id), id]));
  const metrics = await macroMetricsCollection(db)
    .find(
      { _id: { $in: [...docIds.keys()].filter((id): id is string => id !== undefined) } },
      { projection: { "economic.unemploymentRate.value": 1 } }
    )
    .toArray();
  return {
    preset,
    budgets: new Map(budgets.map((b) => [b.countryId as CountryId, b])),
    approvals: new Map(approvals.map((a) => [a._id, a.approvalRating])),
    wars: wars.filter((war) => !isConflictConcluded(war.status)),
    standings: new Map(standings.map((s) => [`${s.countryA}:${s.countryB}`, s.score])),
    unemployment: new Map(
      metrics.map((m) => [docIds.get(m._id), m.economic?.unemploymentRate?.value])
    ),
  };
}
type World = Awaited<ReturnType<typeof loadWorld>>;

function standingBetween(world: World, a: CountryId, b: CountryId): number {
  return world.standings.get(a < b ? `${a}:${b}` : `${b}:${a}`) ?? 0;
}

function finite(value: number | undefined | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readCountry(
  world: World,
  countryId: CountryId,
  ties: Pick<NationalGoals, "rival" | "partner">
): CountryReading {
  const budget = world.budgets.get(countryId);
  const debt = finite(budget?.debtToGdpRatio);
  return {
    unemployment: finite(world.unemployment.get(countryId)),
    inflation: finite(budget?.economicFactors?.inflationRate),
    debt: debt === null ? null : debt * 100,
    growth: finite(budget?.economicFactors?.gdpGrowth),
    approval: finite(world.approvals.get(countryId)),
    rivalGrowth: ties.rival
      ? finite(world.budgets.get(ties.rival.countryId)?.economicFactors?.gdpGrowth)
      : null,
    partnerStanding: ties.partner ? standingBetween(world, countryId, ties.partner.countryId) : 0,
    atWar: world.wars.some(
      (war) => war.sideA.countries.includes(countryId) || war.sideB.countries.includes(countryId)
    ),
  };
}

async function loadTieContext(db: Db, currentTurn: number) {
  const [alignments, memberships, embargoes, [trade]] = await Promise.all([
    countryAlignmentsCollection(db).find({}).toArray(),
    organizationMembershipsCollection(db).find({ status: "active" }).toArray(),
    tradeEmbargoesCollection(db)
      .find({
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      })
      .toArray(),
    tradeFlowSnapshotsCollection(db)
      .find({}, { projection: { commodities: 1, national: 1 } })
      .sort({ turn: -1 })
      .limit(1)
      .toArray(),
  ]);
  return {
    alignments: new Map(alignments.map((a) => [a.entityId as string, a])),
    memberships,
    embargoes,
    trade: trade ?? null,
  };
}

function tiesFor(
  world: World,
  context: Awaited<ReturnType<typeof loadTieContext>>,
  countryId: CountryId
): Pick<NationalGoals, "rival" | "partner"> {
  const sizeOf = (id: CountryId) => gdpToAnchor(world.budgets.get(id)?.gdp ?? 0, id, world.preset);
  const ownSize = sizeOf(countryId);
  const ownClubs = memberOrganizations(context.memberships, countryId);
  const evidence = [...world.budgets.keys()]
    .filter((id) => id !== countryId)
    .map((id): TieEvidence => {
      const clubs = memberOrganizations(context.memberships, id);
      return {
        countryId: id,
        atWar: world.wars.some((war) => opposedBelligerents(war, countryId, id)),
        sameWarSide: world.wars.some((war) =>
          [war.sideA.countries, war.sideB.countries].some(
            (side) => side.includes(countryId) && side.includes(id)
          )
        ),
        embargoed: context.embargoes.some(
          (e) =>
            (e.sourceCountry === countryId && e.targetCountry === id) ||
            (e.sourceCountry === id && e.targetCountry === countryId)
        ),
        standing: standingBetween(world, countryId, id),
        similarity: alignmentSimilarity(
          context.alignments.get(countryId),
          context.alignments.get(id)
        ),
        sharedOrganizations: [...ownClubs].filter((club) => clubs.has(club)).length,
        tradeShare: bilateralTradeDependence(context.trade, countryId, id),
        sizeRatio: ownSize > 0 ? sizeOf(id) / ownSize : 0,
      };
    });
  return chooseTies(evidence);
}

/**
 * Set goals for governments that have none, credit the ones reached this turn,
 * and replace a set once its two years are up. A government is any country with
 * an approval record, whoever runs it.
 */
export async function advanceNationalGoals(
  db: Db,
  currentTurn: number
): Promise<{ set: number; met: number }> {
  const states = getCountryStateCollection(db);
  const [world, rows] = await Promise.all([
    loadWorld(db),
    states.find({}, { projection: { nationalGoals: 1 } }).toArray(),
  ]);
  const governed = rows.filter((row) => world.approvals.has(row._id) && world.budgets.has(row._id));
  const needsSet = (row: Pick<CountryState, "nationalGoals">) =>
    !row.nationalGoals || currentTurn >= row.nationalGoals.dueTurn;
  const context = governed.some(needsSet) ? await loadTieContext(db, currentTurn) : null;

  const stateWrites: AnyBulkWriteOperation<CountryState>[] = [];
  const approvalWrites: AnyBulkWriteOperation<GovernmentApproval>[] = [];
  const touched: CountryId[] = [];
  let set = 0;
  let met = 0;
  for (const row of governed) {
    const countryId = row._id;
    let next: NationalGoals | null = null;
    if (context && needsSet(row)) {
      const ties = tiesFor(world, context, countryId);
      next = {
        setTurn: currentTurn,
        dueTurn: currentTurn + NATIONAL_GOALS_TURNS,
        goals: chooseNationalGoals(readCountry(world, countryId, ties)),
        ...ties,
      };
      set += 1;
    } else if (row.nationalGoals) {
      const current = row.nationalGoals;
      const reading = readCountry(world, countryId, current);
      let reached = 0;
      const goals = current.goals.map((goal) => {
        if (goal.metTurn != null || !goalMet(goal, readingFor(goal.kind, reading))) return goal;
        reached += 1;
        return { ...goal, metTurn: currentTurn };
      });
      if (reached > 0) {
        next = { ...current, goals };
        met += reached;
        // The stamp keeps a repeated turn from paying for the same goal twice.
        approvalWrites.push({
          updateOne: {
            filter: { _id: countryId, nationalGoalsPaidTurn: { $ne: currentTurn } },
            update: approvalDeltaUpdate(reached * NATIONAL_GOAL_APPROVAL, {
              nationalGoalsPaidTurn: currentTurn,
            }),
          },
        });
      }
    }
    if (!next) continue;
    touched.push(countryId);
    stateWrites.push({
      updateOne: { filter: { _id: countryId }, update: { $set: { nationalGoals: next } } },
    });
  }
  if (approvalWrites.length > 0)
    await governmentApprovalsCollection(db).bulkWrite(approvalWrites, { ordered: false });
  if (stateWrites.length > 0) await states.bulkWrite(stateWrites, { ordered: false });
  for (const countryId of touched) invalidateCachedCountryState(db, countryId);
  return { set, met };
}

/** The goals a country is working on, with today's figure beside each. */
export async function loadNationalGoals(
  db: Db,
  countryId: CountryId
): Promise<{ goals: NationalGoals; values: (number | null)[] } | null> {
  const row = await getCountryStateCollection(db).findOne(
    { _id: countryId },
    { projection: { nationalGoals: 1 } }
  );
  const goals = row?.nationalGoals;
  if (!goals) return null;
  const reading = readCountry(await loadWorld(db), countryId, goals);
  return { goals, values: goals.goals.map((goal) => readingFor(goal.kind, reading)) };
}
