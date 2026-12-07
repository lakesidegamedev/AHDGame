import type { ConflictDoc } from "@/lib/db/types/conflict";
import {
  loadBankFailureEffects,
  bankFailureApprovalModifiers,
} from "@/lib/banking/failurePolitics";
import {
  loadMarketAdjustmentEffects,
  marketAdjustmentApprovalModifiers,
} from "@/lib/crises/marketAdjustment/approvalEffects";
import {
  fiscalConsolidationApprovalModifiers,
  type FiscalConsolidationEffect,
} from "@/lib/budget/fiscalStabilizer";
import { fiscalConsolidationApprovalEffect } from "@/lib/budget/rules/fiscalStabilizer";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { WAR_DEFEAT_WINDOW_TURNS } from "@/lib/military/rules/warDefeat";
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import {
  APPROVAL_SNAPSHOT_PROJECTION,
  loadElectorateGroups,
  snapshotApprovalHistory,
  type ApprovalSnapshotWorldReads,
} from "@/lib/utils/governmentApproval";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type { GovernorAddress } from "@/lib/db/types";
import type { LongHorizonContext } from "@/lib/telemetry/longHorizon/telemetry";
import {
  belligerentsOf,
  guestsToRelease,
  planApprovalSnapshot,
} from "@/lib/utils/approvalSnapshotTargets";
import { statesCollection } from "@/lib/db/repositories/states";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import {
  jointStatementApprovalEffect,
  JOINT_STATEMENT_DURATION_TURNS,
} from "@/lib/internationalOrganizations/jointStatement";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { ObjectId } from "mongodb";
import { createHash } from "node:crypto";
import { createSystemNewsPost } from "@/lib/news";
import { approvalSwingStory } from "@/lib/country/rules/approvalSwing";

export interface ApprovalSnapshotRun {
  /** How many countries were snapshotted this turn. */
  countriesProcessed: number;
  /** Guests whose approval document was released because their war is over. */
  guestsReleased: CountryId[];
}

/**
 * Run the per-turn approval snapshot across every country that needs one.
 *
 * Must include non-`active` belligerents: every country has a reachable
 * approval page, but one without a `governmentApprovals` document falls back to
 * the live recompute, which carries none of the national providers. Guests are
 * released once their war is over and their exhaustion has healed.
 */
export async function snapshotApprovalsForTurn(
  db: Db,
  turn: number,
  telemetryCtx?: LongHorizonContext,
  bankFailurePolitics = false,
  marketAdjustmentStage = 0
): Promise<ApprovalSnapshotRun> {
  const activeIds = COUNTRY_ORDER.filter((id) => COUNTRY_CONFIGS[id].status === "active");
  const approvals = governmentApprovalsCollection(db);

  const [
    conflicts,
    documentedDocs,
    bankFailures,
    marketAdjustment,
    gameStateDoc,
    worldStates,
    worldMetrics,
    groupsByState,
    addresses,
    formations,
    cabinetMembers,
    budgets,
    regionalHistory,
    orgStatements,
  ] = await Promise.all([
    getConflictsCollection(db)
      .find({
        $or: [
          { status: { $ne: "resolved" } },
          {
            status: "resolved",
            endTurn: { $gte: turn - (WAR_DEFEAT_WINDOW_TURNS - 1), $lte: turn },
          },
        ],
      })
      .toArray(),
    // Existing documents keep healing exhaustion until a guest can be released.
    approvals.find({}, { projection: APPROVAL_SNAPSHOT_PROJECTION }).toArray(),
    loadBankFailureEffects(db, turn, bankFailurePolitics),
    loadMarketAdjustmentEffects(db, turn, marketAdjustmentStage),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentYear: 1,
          currentTurn: 1,
          startingYear: 1,
          manuallyEnabledSeats: 1,
          preset: 1,
        },
      }
    ),
    statesCollection<{ _id: string; countryId: string; population?: number }>(db)
      .find({}, { projection: { _id: 1, countryId: 1, population: 1 } })
      .toArray(),
    findMergedRegionMetricsMany(db, { _id: { $nin: [...NATIONAL_SCOPE_IDS] } }),
    loadElectorateGroups(db, {}),
    governorAddressesCollection<GovernorAddress>(db)
      .find(
        { "approvalEffect.expiresAtTurn": { $gt: turn } },
        {
          projection: {
            countryId: 1,
            stateId: 1,
            title: 1,
            deliveredByName: 1,
            approvalEffect: 1,
          },
        }
      )
      .toArray(),
    getGovernmentFormationsCollection(db)
      .find({}, { projection: { formedTurn: 1 } })
      .toArray(),
    cabinetMembersCollection(db)
      .find({}, { projection: { countryId: 1, acting: 1, positionId: 1 } })
      .toArray(),
    federalBudgetCollection(db)
      .find(
        {},
        {
          projection: {
            countryId: 1,
            unionsBanned: 1,
            unionEnforcementPosture: 1,
            "fiscalConsolidation.lastPackage.appliedTurn": 1,
            "fiscalConsolidation.lastPackage.approvalCost": 1,
          },
        }
      )
      .toArray(),
    stateApprovalHistoryCollection(db)
      .find({}, { projection: { countryId: 1, stateId: 1, approvalAdjustment: 1 } })
      .toArray(),
    organizationLegislationCollection(db)
      .find(
        {
          type: "joint_statement",
          status: "active",
          jointStatementExpiresOnTurn: { $gt: turn },
        },
        {
          projection: {
            organizationId: 1,
            jointStatementSubjectCountryId: 1,
            jointStatementStance: 1,
            jointStatementExpiresOnTurn: 1,
            proposingCountryId: 1,
          },
        }
      )
      .toArray(),
  ]);

  const fiscalConsolidation = new Map<string, FiscalConsolidationEffect>();
  for (const budget of budgets) {
    const last = budget.fiscalConsolidation?.lastPackage;
    if (!last) continue;
    const { approvalCost, appliedTurn } = last;
    const effect = fiscalConsolidationApprovalEffect(
      approvalCost,
      turn - appliedTurn,
      TURNS_PER_YEAR
    );
    if (effect < 0) {
      fiscalConsolidation.set(String(budget.countryId ?? budget._id), {
        effect,
        appliedTurn,
        expiresTurn: appliedTurn + TURNS_PER_YEAR,
      });
    }
  }

  const orgStatementModifiersByCountry = new Map<string, ActiveModifier[]>();
  for (const statement of orgStatements) {
    const countryId = statement.jointStatementSubjectCountryId;
    if (!countryId) continue;
    const stance = statement.jointStatementStance ?? "endorse";
    const endorse = stance !== "condemn";
    const expiresTurn = statement.jointStatementExpiresOnTurn;
    const modifier: ActiveModifier = {
      id: `org_statement:${statement._id.toString()}`,
      label: `${statement.organizationId} ${endorse ? "endorsement" : "condemnation"}`,
      effect: jointStatementApprovalEffect(stance),
      detail: `${statement.organizationId} joint statement ${endorse ? "endorsing" : "condemning"} this country, passed by a member vote${statement.proposingCountryId ? ` proposed by ${statement.proposingCountryId}` : ""}. This is separate from candidate endorsements.`,
      ...(typeof expiresTurn === "number"
        ? { expiresTurn, sinceTurn: expiresTurn - JOINT_STATEMENT_DURATION_TURNS }
        : {}),
    };
    const modifiers = orgStatementModifiersByCountry.get(countryId) ?? [];
    modifiers.push(modifier);
    orgStatementModifiersByCountry.set(countryId, modifiers);
  }
  const statesByCountry = groupByCountry(worldStates);
  const world: ApprovalSnapshotWorldReads = {
    gameStateDoc,
    statesByCountry,
    metricsByCountry: groupByCountry(worldMetrics),
    groupsByState,
    addressesByCountry: groupByCountry(addresses),
    formationsByCountry: new Map(formations.map((formation) => [formation._id, formation])),
    approvalsByCountry: new Map(documentedDocs.map((doc) => [doc._id, doc])),
    cabinetsByCountry: groupByCountry(cabinetMembers),
    unionBudgetsByCountry: groupByCountry(budgets),
    regionalHistoryByCountry: groupByCountry(regionalHistory),
    orgStatementModifiersByCountry,
  };

  const known = (id: unknown): id is CountryId => typeof id === "string" && id in COUNTRY_CONFIGS;
  const conflictsByCountry = new Map<CountryId, ConflictDoc[]>();
  for (const conflict of conflicts) {
    for (const country of belligerentsOf([conflict]).filter(known)) {
      const current = conflictsByCountry.get(country) ?? [];
      current.push(conflict);
      conflictsByCountry.set(country, current);
    }
  }
  const belligerents = [...conflictsByCountry.keys()];
  const documented = documentedDocs.map((doc) => doc._id).filter(known);
  const seeded = [...statesByCountry.keys()].filter(known);

  const plan = planApprovalSnapshot(activeIds, belligerents, documented, seeded);
  const ratingBefore = new Map(
    documentedDocs.flatMap((doc) =>
      typeof doc.approvalRating === "number" ? [[doc._id, doc.approvalRating] as const] : []
    )
  );
  await boundedParallelMap(plan.ids, 8, (id) => {
    const modifiers = [
      ...bankFailureApprovalModifiers(bankFailures.get(id)),
      ...marketAdjustmentApprovalModifiers(marketAdjustment.get(id)),
      ...fiscalConsolidationApprovalModifiers(fiscalConsolidation.get(id)),
    ];
    return snapshotApprovalHistory(
      db,
      id,
      turn,
      telemetryCtx,
      modifiers,
      conflictsByCountry.get(id) ?? [],
      world
    );
  });

  const updated = plan.ids.length
    ? await approvals
        .find({ _id: { $in: plan.ids } }, { projection: { approvalRating: 1, warExhaustion: 1 } })
        .toArray()
    : [];
  const ratingAfter = new Map(updated.map((doc) => [doc._id, doc.approvalRating]));
  announceApprovalSwings(db, turn, plan.ids, ratingBefore, ratingAfter);
  const exhaustion = new Map(updated.map((doc) => [doc._id, doc.warExhaustion ?? 0]));

  return {
    countriesProcessed: plan.ids.length,
    guestsReleased: await releaseApprovalGuests(db, plan.guests, belligerents, exhaustion),
  };
}

function groupByCountry<T extends { countryId?: string | null }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.countryId) continue;
    const group = groups.get(row.countryId) ?? [];
    group.push(row);
    groups.set(row.countryId, group);
  }
  return groups;
}

/**
 * Drop approval documents of guests whose war is finished.
 *
 * `loadNationalApproval` prefers a stored rating over live recompute, and
 * nothing refreshes a non-active country at peace. A document left behind
 * would pin that country's page to its last wartime number permanently.
 * A document written by another system without a snapshot keeping it current
 * is stale by construction; a stale rating is worse than none.
 *
 * Active countries are re-filtered as a cheap guard before deleting live
 * production documents.
 */
async function releaseApprovalGuests(
  db: Db,
  guests: CountryId[],
  belligerents: CountryId[],
  exhaustion: Map<CountryId, number>
): Promise<CountryId[]> {
  if (guests.length === 0) return [];

  const release = guestsToRelease(guests, belligerents, exhaustion).filter(
    (id) => COUNTRY_CONFIGS[id]?.status !== "active"
  );
  if (release.length === 0) return [];

  // Deleting a live document is worth a line in the turn log, so an operator
  // reading back a turn can see why a country's approval page went from a stored
  // rating to a recomputed one.
  console.info(
    `[approvalSnapshot] released approval documents for ${release.join(", ")}: war over, exhaustion healed`
  );
  await governmentApprovalsCollection(db).deleteMany({ _id: { $in: release } });
  return release;
}

/** One wire story per country whose approval moved a long way this turn. */
function announceApprovalSwings(
  db: Db,
  turn: number,
  ids: CountryId[],
  before: ReadonlyMap<CountryId, number>,
  after: ReadonlyMap<CountryId, number>
): void {
  const posts: Array<() => Promise<void>> = [];
  for (const id of ids) {
    const was = before.get(id);
    const now = after.get(id);
    if (was === undefined || typeof now !== "number") continue;
    const story = approvalSwingStory({
      countryName: COUNTRY_CONFIGS[id]?.name ?? id,
      before: was,
      after: now,
    });
    if (!story) continue;
    // A stable id makes a retried turn post the story once.
    const storyId = new ObjectId(
      createHash("sha1").update(`approval-swing:${id}:${turn}`).digest("hex").slice(0, 24)
    );
    posts.push(() =>
      createSystemNewsPost(story.content, "general", { title: story.title, id: storyId, db })
    );
  }
  if (posts.length > 0) {
    deferAfterTurn("approvalSnapshot.approvalSwings", async () => {
      await Promise.all(posts.map((post) => post()));
    });
  }
}
