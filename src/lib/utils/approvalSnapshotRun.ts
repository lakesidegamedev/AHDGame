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
import { projectSovereignDefaultAftermath } from "@/lib/sovereignDefault/rules/aftermath";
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
import type { GovernorAddress } from "@/lib/db/types/governorAddress";
import type { LongHorizonContext } from "@/lib/telemetry/longHorizon/telemetry";
import {
  belligerentsOf,
  guestsToRelease,
  planApprovalSnapshot,
} from "@/lib/utils/approvalSnapshotTargets";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { getHeadOfGovernmentCharacterIds } from "@/lib/api/headOfGovernment";
import { primeCountryStates } from "@/lib/countryState";
import { preloadManifestoDeliveryModifiers } from "@/lib/elections/manifestos/deliveryApproval";
import { usesPublicCampaignManifestos } from "@/lib/elections/manifestos/campaigns";
import { governmentLeaderReference, type LeaderReference } from "@/lib/government/leaderReference";
import {
  REDISTRICT_AUTHORITY_LAW,
  REDISTRICT_COMPACTNESS_LAW,
  REDISTRICT_FAIRNESS_LAW,
  type FairnessGapPreload,
} from "@/lib/redistricting/fairnessApproval";
import type { CongressionalDistrict } from "@/lib/db/types";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { getPoliticalCabinetContributionCollection } from "@/lib/db/collections/politicalCabinetContribution";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { stimulusCheckProgramsCollection } from "@/lib/db/repositories/stimulusCheckPrograms";
import {
  collectStimulusChecksApprovalModifiers,
  STIMULUS_CHECKS_APPROVAL_TAPER_TURNS,
  type StimulusApprovalProgramInput,
} from "@/lib/stimulusChecks/rules";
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
import { logger } from "@/lib/observability/logger";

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
  marketAdjustmentStage = 0,
  consumerInflationExpectationsEnabled = false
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
    politicalMetrics,
    congressionalDistricts,
    redistrictPolicies,
    presidents,
    stimulusPrograms,
    cabinetApproval,
  ] = await Promise.all([
    getConflictsCollection(db)
      .find(
        {
          $or: [
            { status: { $ne: "resolved" } },
            {
              status: "resolved",
              endTurn: { $gte: turn - (WAR_DEFEAT_WINDOW_TURNS - 1), $lte: turn },
            },
          ],
        },
        {
          projection: {
            status: 1,
            startTurn: 1,
            endTurn: 1,
            control: 1,
            controlStart: 1,
            controlSample: 1,
            "sideA.countries": 1,
            "sideB.countries": 1,
            "joinTurns.countryId": 1,
            "joinTurns.turn": 1,
            "joinTurns.control": 1,
            "treatyEntries.countryId": 1,
            "treatyEntries.joinedTurn": 1,
            "outcome.winner": 1,
          },
        }
      )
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
          resetWorldId: 1,
          resetVersionSeeds: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          isProcessing: 1,
          processingKind: 1,
          processingTargetTurn: 1,
        },
      }
    ),
    statesCollection<{
      _id: string;
      countryId: string;
      population?: number;
      cachedEconomicLean?: number;
      cachedSocialLean?: number;
      gdp?: number;
    }>(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            countryId: 1,
            population: 1,
            cachedEconomicLean: 1,
            cachedSocialLean: 1,
            gdp: 1,
          },
        }
      )
      .toArray(),
    findMergedRegionMetricsMany(
      db,
      { _id: { $nin: [...NATIONAL_SCOPE_IDS] } },
      { projectFields: true }
    ),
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
            "approvalEffect.amount": 1,
          },
        }
      )
      .toArray(),
    getGovernmentFormationsCollection(db)
      .find({}, { projection: { formedTurn: 1, pmCharacterId: 1, pmNppId: 1 } })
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
            marketPowerPressure: 1,
            legislativeSupply: 1,
            lastDefaultTurn: 1,
            crisisChoice: 1,
            "economicFactors.inflationRate": 1,
            "economicFactors.offTargetInflationStreak": 1,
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
    politicalMetricsCollection(db)
      .find({}, { projection: { countryId: 1, values: 1 }, batchSize: 10_000 })
      .toArray(),
    congressionalDistrictsCollection(db)
      .find({}, { projection: { countryId: 1, stateId: 1, squares: 1 }, batchSize: 10_000 })
      .toArray() as Promise<CongressionalDistrict[]>,
    statePoliciesCollection<{
      stateId?: string;
      legislationTypeId?: string;
      policyOptionIndex?: number;
    }>(db)
      .find(
        {
          legislationTypeId: {
            $in: [REDISTRICT_AUTHORITY_LAW, REDISTRICT_COMPACTNESS_LAW, REDISTRICT_FAIRNESS_LAW],
          },
        },
        { projection: { stateId: 1, legislationTypeId: 1, policyOptionIndex: 1 } }
      )
      .toArray(),
    electedOfficialsCollection(db)
      .find(
        { officeType: "president" },
        { projection: { _id: 0, countryId: 1, characterId: 1, electedAt: 1 } }
      )
      .toArray(),
    stimulusCheckProgramsCollection<StimulusApprovalProgramInput<ObjectId>>(db)
      .find(
        {
          status: { $in: ["active", "completed"] },
          startTurn: { $lte: turn },
          endTurn: { $gt: turn - STIMULUS_CHECKS_APPROVAL_TAPER_TURNS },
        },
        {
          projection: {
            _id: 1,
            countryId: 1,
            gdpPercent: 1,
            durationTurns: 1,
            startTurn: 1,
            endTurn: 1,
            "disbursements.turn": 1,
            "disbursements.paidLocal": 1,
            "disbursements.targetCashOutlayLocal": 1,
          },
        }
      )
      .toArray(),
    getPoliticalCabinetContributionCollection(db)
      .find({}, { projection: { approvalPoints: 1, turn: 1 } })
      .toArray(),
  ]);

  const fiscalConsolidation = new Map<string, FiscalConsolidationEffect>();
  const sovereignDefault = new Map<string, ActiveModifier>();
  for (const budget of budgets) {
    const countryId = String(budget.countryId ?? budget._id);
    const aftermath = projectSovereignDefaultAftermath(budget, turn);
    if (aftermath) {
      sovereignDefault.set(countryId, {
        id: "sovereign_default",
        label: "Sovereign default",
        effect: aftermath.approvalPoints,
        sinceTurn: aftermath.defaultTurn,
        expiresTurn: aftermath.expiresTurn,
        detail: "Public confidence is recovering after the sovereign debt write-down",
        marginEffect: 0,
        source: "fiscal",
      });
    }
    const last = budget.fiscalConsolidation?.lastPackage;
    if (!last) continue;
    const { approvalCost, appliedTurn } = last;
    const effect = fiscalConsolidationApprovalEffect(
      approvalCost,
      turn - appliedTurn,
      TURNS_PER_YEAR
    );
    if (effect < 0) {
      fiscalConsolidation.set(countryId, {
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
  const redistrictPoliciesByState = new Map<
    string,
    { authority?: number; compactness?: number; fairness?: number }
  >();
  for (const policy of redistrictPolicies) {
    if (!policy.stateId || !policy.legislationTypeId) continue;
    const entry = redistrictPoliciesByState.get(policy.stateId) ?? {};
    if (policy.legislationTypeId === REDISTRICT_AUTHORITY_LAW) {
      entry.authority = policy.policyOptionIndex;
    } else if (policy.legislationTypeId === REDISTRICT_COMPACTNESS_LAW) {
      entry.compactness = policy.policyOptionIndex;
    } else if (policy.legislationTypeId === REDISTRICT_FAIRNESS_LAW) {
      entry.fairness = policy.policyOptionIndex;
    }
    redistrictPoliciesByState.set(policy.stateId, entry);
  }
  const districtsByCountry = groupByCountry(congressionalDistricts);
  const fairnessByCountry = new Map<string, FairnessGapPreload>();
  for (const id of activeIds) {
    fairnessByCountry.set(id, {
      districts: districtsByCountry.get(id) ?? [],
      policiesByState: redistrictPoliciesByState,
    });
  }
  const presidentElectedAtByKey = new Map<string, Date | undefined>();
  for (const row of presidents) {
    if (row.countryId && row.characterId) {
      presidentElectedAtByKey.set(`${row.countryId}:${row.characterId.toString()}`, row.electedAt);
    }
  }
  const formationsByCountry = new Map(formations.map((formation) => [formation._id, formation]));
  const world: ApprovalSnapshotWorldReads = {
    gameStateDoc,
    statesByCountry,
    metricsByCountry: groupByCountry(worldMetrics),
    groupsByState,
    addressesByCountry: groupByCountry(addresses),
    formationsByCountry,
    approvalsByCountry: new Map(documentedDocs.map((doc) => [doc._id, doc])),
    cabinetsByCountry: groupByCountry(cabinetMembers),
    cabinetApprovalByCountry: new Map(cabinetApproval.map((doc) => [doc._id, doc])),
    unionBudgetsByCountry: groupByCountry(budgets.map(withNationalBudgetCountry)),
    regionalHistoryByCountry: groupByCountry(regionalHistory),
    orgStatementModifiersByCountry,
    politicalMetricsByCountry: groupByCountry(politicalMetrics),
    fairnessByCountry,
    presidentElectedAtByKey,
    consumerInflationExpectationsEnabled,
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
  for (const id of plan.ids) {
    if (!fairnessByCountry.has(id)) {
      fairnessByCountry.set(id, {
        districts: districtsByCountry.get(id) ?? [],
        policiesByState: redistrictPoliciesByState,
      });
    }
  }
  try {
    const [, headCharsByCountry] = await Promise.all([
      primeCountryStates(db, plan.ids),
      getHeadOfGovernmentCharacterIds(db, plan.ids, {
        preset: gameStateDoc?.preset,
        formations: formationsByCountry,
        presidents,
      }),
    ]);
    const headRefByCountry = new Map<CountryId, LeaderReference | null>();
    for (const id of plan.ids) {
      const charId = headCharsByCountry.get(id) ?? null;
      headRefByCountry.set(
        id,
        charId ?? governmentLeaderReference(formationsByCountry.get(id) ?? null)
      );
    }
    world.headRefByCountry = headRefByCountry;
    const manifestoEntries = plan.ids
      .filter((id) => usesPublicCampaignManifestos(id))
      .map((id) => {
        const head = headRefByCountry.get(id) ?? null;
        const leaderKey = head
          ? "kind" in head
            ? `npp:${head.id.toString()}`
            : head.toString()
          : null;
        return { countryId: id, leaderKey };
      });
    if (manifestoEntries.length > 0) {
      world.manifestoDeliveryByCountry = await preloadManifestoDeliveryModifiers(
        db,
        manifestoEntries,
        turn
      );
    }
  } catch {
    // Fall back to per-country lookup inside snapshotApprovalHistory when batched state cannot be read.
    await primeCountryStates(db, plan.ids);
  }
  const stimulusModifiersByCountry = collectStimulusChecksApprovalModifiers(stimulusPrograms, turn);
  const ratingBefore = new Map(
    documentedDocs.flatMap((doc) =>
      typeof doc.approvalRating === "number" ? [[doc._id, doc.approvalRating] as const] : []
    )
  );
  await boundedParallelMap(plan.ids, 16, (id) => {
    const defaultModifier = sovereignDefault.get(id);
    const modifiers = [
      ...bankFailureApprovalModifiers(bankFailures.get(id)),
      ...marketAdjustmentApprovalModifiers(marketAdjustment.get(id)),
      ...fiscalConsolidationApprovalModifiers(fiscalConsolidation.get(id)),
      ...(defaultModifier ? [defaultModifier] : []),
      ...(stimulusModifiersByCountry.get(id) ?? []),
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

  const releaseCandidates = new Set(plan.guests.filter((id) => !conflictsByCountry.has(id)));
  const rereadIds = plan.ids.filter((id) => ratingBefore.has(id) || releaseCandidates.has(id));
  const updated = rereadIds.length
    ? await approvals
        .find({ _id: { $in: rereadIds } }, { projection: { approvalRating: 1, warExhaustion: 1 } })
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
  logger.info(
    "approvalSnapshot",
    `released approval documents for ${release.join(", ")}: war over, exhaustion healed`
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
