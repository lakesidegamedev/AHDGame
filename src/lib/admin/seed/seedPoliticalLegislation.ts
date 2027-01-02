/**
 * Political-legislation v2 seeding (design spec §6/§7): projects the playable
 * countries' typed catalogs into legislationTypes docs, seeds the enacted
 * baseline for the world's YEAR (statePolicies + enactedLaws), and runs one
 * budget sync so day-one budgets reflect the inherited law book.
 *
 * Runs on EVERY preset: law existence and day-one levels resolve by year
 * (catalog.isLawActive / baselineLevelFor), not by the seed preset string.
 * Other countries' catalogs are untouched.
 */

import { tierFor } from "@/lib/world/eraRoster";
import { ObjectId } from "mongodb";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { EnactedLaw, FederalBudget } from "@/lib/db/types/budget";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import type { LegislationType, StatePolicyRecord } from "@/lib/db/types/legislation";
import {
  getAllNewGenerationLawIds,
  getCatalog,
  getCoreCatalog,
  getRegionalCatalog,
  baselineLevelFor,
  getLaw,
} from "@/lib/politicalLegislation/catalog";
import { computeLawCost } from "@/lib/politicalLegislation/costEngine";
import { countryFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import { budgetKeyForLaw } from "@/lib/politicalLegislation/budgetKeys";
import { REGIONAL_SUPPLEMENT_FACTOR, lawTargets } from "@/lib/politicalLegislation/dynamics";
import { projectLawToLegislationType } from "@/lib/politicalLegislation/project";
import {
  REGIONAL_DEFAULT_LEVEL,
  regionalDefaultLaws,
} from "@/lib/politicalLegislation/regionalDefaults";
import { LAW_COUNTRY_IDS, type LawCountryId } from "@/lib/politicalLegislation/types";
import { DD_LAND_STATE_IDS } from "@/lib/countries/dd/data/ddLandLaws";
import { refreshNationalBudgetRevenue } from "@/lib/budget/revenue";
import { fitFoundingProgramBooks } from "@/lib/budget/openingProgramFit";
import { formulaGrantPool, programCostsNetOfGrants } from "@/lib/budget/rules/formulaGrants";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { openingNonLawResidual } from "@/lib/budget/rules/nonLawSpending";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { NATIONAL_POLICY_STATE_IDS } from "@/lib/policy/nationalStateId";
import type { CountryId } from "@/lib/constants/countries";
import { calculateFederalLawAnnualCosts } from "@/lib/budget/spending";
import { PLAYER_RESET_DEFICIT_GDP_SHARE_1991 } from "@/lib/seeds/reference/rules/openingFiscalEnvelope";
import {
  openingProgramCategoryScales,
  openingProgramCostScale,
  scaleProgramCostModel,
  modeledOpeningDeficitShare,
} from "@/lib/seeds/reference/rules/openingProgramCostScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";

/** Player books refit per category to their authored opening composition, by world year. */
const OPENING_COMPOSITION_REFIT: Readonly<Partial<Record<number, readonly LawCountryId[]>>> = {
  1991: ["US", "UK", "JP"],
  2027: ["CA"],
};

/**
 * The projected docs seedLegislationTypes upserts: the whole catalog. A law's
 * era `window` gates FILING at runtime (isLegislationTypeFileable), so a type
 * whose window opens later must already exist when the world reaches that
 * year, and one whose filing has closed must still resolve for enacted laws.
 * The world year some seed callers still pass is accepted and not used.
 */
export function getProjectedPoliticalLegislationTypes(_year?: number): LegislationType[] {
  return LAW_COUNTRY_IDS.flatMap((countryId) =>
    [
      ...getCatalog(countryId),
      // Historical bills still resolve their aggregate instrument after a reseed.
      ...[...getCoreCatalog(countryId), ...getRegionalCatalog(countryId)].filter(
        (law) => law.taxPolicy?.taxType === "incomeTax"
      ),
    ].map(projectLawToLegislationType)
  );
}

/**
 * Deterministic per-law ObjectId so baseline reseeding is idempotent (mirrors
 * the SEED_BILL_ID pattern in budgets.ts). 12-byte hex derived from the law id.
 */
export function baselineEnactedLawId(lawId: string): ObjectId {
  let hash = 0;
  for (let i = 0; i < lawId.length; i++) {
    hash = (hash * 31 + lawId.charCodeAt(i)) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, "0");
  return new ObjectId(`60b15e11${hex}00000000`.slice(0, 24));
}

const BASELINE_BILL_ID = new ObjectId("60b15e110000000000000001");

/**
 * §7 authored 1953 enacted baseline: one national statePolicies record per
 * program law (explicit policyOptionId "l<level>" — level 0 included so the
 * readback layer sees an explicit repealed state), plus an enactedLaws record
 * for every law above level 0 (costed at national scope through the cost
 * engine). Tax laws seed NEITHER — their state is federalBudget.taxRates,
 * written by the budget seed from SEED_TAX_RATES_1953.
 */
export async function seedPoliticalLegislationBaseline(
  db: Db,
  log: (msg: string) => void,
  year: number
): Promise<void> {
  const now = new Date();
  let policyCount = 0;
  let lawCount = 0;
  const policyOps: AnyBulkWriteOperation<StatePolicyRecord>[] = [];
  const lawOps: AnyBulkWriteOperation<EnactedLaw>[] = [];

  // Purge leftover old-generation national enacted laws for political-legislation
  // countries. Country budget seeders may have already written uk_nhs_funding /
  // us_defense_spending / etc. from generateDefaultEnactedLaws before this runs;
  // leaving them would double-count (or misprice) against the v2 baseline book.
  const oldLawPurge = await enactedLawsCollection(db).deleteMany({
    countryId: { $in: [...LAW_COUNTRY_IDS] },
    scope: "national",
    legislationTypeId: {
      $nin: getAllNewGenerationLawIds(),
    },
  });
  if (oldLawPurge.deletedCount > 0) {
    log(
      `Purged ${oldLawPurge.deletedCount} old-generation national enacted law(s) before political baseline`
    );
  }

  for (const countryId of LAW_COUNTRY_IDS) {
    // East Germany has a law book but does not exist in 2027.
    if (year === 2027 && tierFor("2027-default", countryId) === "absent") continue;
    const base = await countryFiscalBase(db, countryId);
    for (const law of getCatalog(countryId, year)) {
      if (law.kind === "tax") continue;
      // Regional-only sidecars seed per-state below — never as national.
      if (law.allowedScope === "regional") continue;
      const level = baselineLevelFor(law, year);
      const doc = projectLawToLegislationType(law);
      const option = doc.policyOptions![level];

      // Keyed on the canonical national stateId (US "federal", UK
      // "uk_national", RU "su_national") so a later bill enactment's
      // {stateId, legislationTypeId} upsert MATCHES this record instead of
      // inserting a stale-baseline duplicate (audit pass 1 finding).
      const nationalStateId = NATIONAL_POLICY_STATE_IDS[countryId];
      policyOps.push({
        updateOne: {
          filter: { scope: "national", stateId: nationalStateId, legislationTypeId: law.id },
          update: {
            $set: {
              scope: "national",
              stateId: nationalStateId,
              legislationTypeId: law.id,
              economic: option.economic,
              social: option.social,
              policyOptionId: option.id,
              policyOptionIndex: level,
              effectDirection: option.effectDirection,
              updatedAt: now,
            },
          },
          upsert: true,
        },
      });
      policyCount++;

      if (level === 0) continue;
      const fiscal = computeLawCost(law.levels![level], base, countryId as LawCountryId, null);
      const enacted: EnactedLaw = {
        _id: baselineEnactedLawId(law.id),
        billId: BASELINE_BILL_ID,
        legislationTypeId: law.id,
        title: law.title,
        scope: "national",
        countryId,
        budgetCost: 0,
        costModelV2: option.costModelV2,
        ...(fiscal.revenue > 0 && { annualRevenueV2: fiscal.revenue }),
        policyOptionIndex: level,
        budgetCategory: budgetKeyForLaw(law),
        enactedAt: now,
        enactedYear: year,
      };
      lawOps.push({
        replaceOne: { filter: { _id: enacted._id }, replacement: enacted, upsert: true },
      });
      lawCount++;
    }

    // Regional statePolicies baselines, no enactedLaws or budget sync. Two
    // sets share this loop, differing only in level:
    //   - Regional sidecars at their authored `baselineLevelFor` (a region
    //     really does start with these enacted).
    //   - `both` laws at level 0 (`regionalDefaultLaws`): the region has no
    //     program of its own yet but may propose one, so it needs a current-law
    //     row to propose against or the whole Current law -> Proposed block
    //     renders nothing. See regionalDefaults.ts for why level 0.
    //
    // Live regions intersect the authored Land id list so a drifted world
    // cannot invent phantom Bezirke.
    const regionalLaws = getRegionalCatalog(countryId, year).filter((law) => law.kind !== "tax");
    const defaultLaws = regionalDefaultLaws(countryId, year);
    if (regionalLaws.length > 0 || defaultLaws.length > 0) {
      const allowed = countryHasFeature("ddAdmin", countryId)
        ? new Set<string>(DD_LAND_STATE_IDS)
        : null;
      const states = await statesCollection<{ _id: string }>(db)
        .find({ countryId }, { projection: { _id: 1 } })
        .toArray();
      const regionIds = states
        .map((s) => String(s._id))
        .filter((id) => (allowed ? allowed.has(id) : true));
      for (const stateId of regionIds) {
        for (const law of [...regionalLaws, ...defaultLaws]) {
          const level =
            law.allowedScope === "regional" ? baselineLevelFor(law, year) : REGIONAL_DEFAULT_LEVEL;
          const doc = projectLawToLegislationType(law);
          const option = doc.policyOptions![level];
          policyOps.push({
            updateOne: {
              filter: { scope: "state", stateId, legislationTypeId: law.id },
              update: {
                $set: {
                  scope: "state",
                  stateId,
                  legislationTypeId: law.id,
                  economic: option.economic,
                  social: option.social,
                  policyOptionId: option.id,
                  policyOptionIndex: level,
                  effectDirection: option.effectDirection,
                  updatedAt: now,
                },
              },
              upsert: true,
            },
          });
          policyCount++;
        }
      }
    }
  }

  // Flushed before the budget sync below, which READS `enactedLaws` — batching
  // must not let that sync run ahead of the law book it is summing.
  if (policyOps.length > 0) {
    await statePoliciesCollection<StatePolicyRecord>(db).bulkWrite(policyOps, { ordered: true });
  }
  if (lawOps.length > 0) {
    await enactedLawsCollection(db).bulkWrite(lawOps, { ordered: true });
  }

  // Recalibrate from the new 1991 law book on every seed. A prior run's
  // non-law envelope must not be counted while measuring that book's cost.
  if (year === 1991) {
    await federalBudgetCollection(db).updateOne(
      { _id: getNationalBudgetId("RU") },
      { $unset: { nonLawSpendingGdpShareBaseline: "" } }
    );
  }

  // One budget sync so day-one budgets reflect the inherited law book
  // (recomputes revenue.lawRevenue AND spending.byCategory from enacted laws).
  // Map through getNationalBudgetId — US lives at `_id: "federal"`, not "US".
  // Passing country codes made the US sync a silent no-op (defense stayed on
  // the modern underweight ladder; surplus never flipped to Korean War deficit).
  await refreshNationalBudgetRevenue(
    db,
    LAW_COUNTRY_IDS.map((cc) => getNationalBudgetId(cc as CountryId))
  );

  const refitCountries = OPENING_COMPOSITION_REFIT[year];
  if (refitCountries) await calibratePlayerOpeningPrograms(db, log, year, refitCountries);

  if (year === 1991) {
    const { SUCCESSOR_1991_GENERAL_GOVERNMENT_GDP_PERCENT } =
      await import("@/lib/seeds/reference/successorFiscal1991");
    const budget = await federalBudgetCollection(db).findOne({ _id: getNationalBudgetId("RU") });
    if (!budget) throw new Error("Missing 1991 Russian national budget after law sync");
    const targetSpending = Math.round(
      (budget.gdp * SUCCESSOR_1991_GENERAL_GOVERNMENT_GDP_PERCENT.RU.expenditure) / 100
    );
    // The union grant pool is booked as spending once the regional budgets
    // exist; keep it inside the envelope instead of on top of it.
    const residual = openingNonLawResidual({
      targetSpending,
      measuredTotal: budget.spending.total,
      bookedStateGrants: budget.spending.stateGrants,
      baselineStateGrants: budget.baselineStateGrants,
    });
    if (residual < 0) {
      throw new Error(`1991 Russian law spending exceeds the fiscal envelope by ${-residual}`);
    }
    await federalBudgetCollection(db).updateOne(
      { _id: budget._id },
      { $set: { nonLawSpendingGdpShareBaseline: residual / budget.gdp } }
    );
    await refreshNationalBudgetRevenue(db, [budget._id]);
    log(`Calibrated 1991 Russian non-law spending to ${targetSpending} SUR`);
  }
  if (year === 2027) await calibrateUS2027ProgramBook(db, log);
  if (year === 2027) await fitFoundingProgramBooks(db, log);

  const residualCount = await seedPoliticalMetricsResiduals(db, year);

  log(
    `Seeded political-legislation ${year} baseline: ${policyCount} policy records, ` +
      `${lawCount} enacted laws, ${residualCount} metric residual sets, budgets synced`
  );
}

/**
 * Fit the US 2027 program book, including every proposable level, to its
 * modeled seed composition. Coupons remain owned by the debt ledger;
 * receipts, tax rates and political metric effects are preserved.
 */
export async function calibrateUS2027ProgramBook(
  db: Db,
  log: (message: string) => void
): Promise<void> {
  await calibratePlayerOpeningPrograms(db, log, 2027);
}

async function calibratePlayerOpeningPrograms(
  db: Db,
  log: (msg: string) => void,
  year = 1991,
  countries: readonly LawCountryId[] = year === 2027 ? ["US"] : ["US", "UK", "JP"]
): Promise<void> {
  const { getAuthoredNationalSpending } = await import("@/lib/seeds/reference/budgets");
  for (const countryId of countries) {
    const budgetId = getNationalBudgetId(countryId);
    const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
    if (!budget) {
      if ((await statesCollection<Document>(db).countDocuments({ countryId }, { limit: 1 })) === 0)
        continue;
      throw new Error(`Missing ${year} ${countryId} national budget after law sync`);
    }
    const { items: initialItems, activeLaws } = await calculateFederalLawAnnualCosts(db, budget);
    let items = initialItems;
    if (year === 2027 && countryHasFeature("usSeeds", countryId)) {
      // Reconstruct catalog expense models before fitting. Replays must retain
      // absolute scales for future bills, not overwrite them with a factor of 1.
      const rawModels: AnyBulkWriteOperation<EnactedLaw>[] = activeLaws.flatMap((law) => {
        const source = getLaw(law.legislationTypeId);
        const model =
          source &&
          projectLawToLegislationType(source).policyOptions?.[law.policyOptionIndex ?? -1]
            ?.costModelV2;
        return model
          ? [{ updateOne: { filter: { _id: law._id }, update: { $set: { costModelV2: model } } } }]
          : [];
      });
      if (rawModels.length) await enactedLawsCollection(db).bulkWrite(rawModels);
      ({ items } = await calculateFederalLawAnnualCosts(db, budget));
    }
    const modeledBudget =
      year === 2027 && countryHasFeature("usSeeds", countryId)
        ? (await import("@/lib/seeds/reference/budgets"))
            .getInitialNationalBudgetsForPreset("2027-default")
            .find((b) => b.countryId === countryId)
        : undefined;
    const grantPool = formulaGrantPool(budget.revenue.total, formulaGrants);
    const authored = modeledBudget
      ? programCostsNetOfGrants(modeledBudget.spending.byCategory, grantPool, formulaGrants)
      : getAuthoredNationalSpending(countryId, year);
    // Retain the authored operating envelope plus the actual coupon ledger.
    const maximumDeficitGdpShare = modeledBudget
      ? modeledOpeningDeficitShare(
          modeledBudget.spending.total -
            modeledBudget.spending.debtInterest +
            budget.spending.debtInterest +
            grantPool,
          budget.revenue.total,
          budget.gdp
        )
      : PLAYER_RESET_DEFICIT_GDP_SHARE_1991;
    // The book-wide fit stays the regional (state) program scale and the
    // fallback for any national category the refit does not price.
    const bookProgramCost = items.reduce((sum, item) => sum + item.amount, 0);
    const bookScale = openingProgramCostScale({
      gdp: budget.gdp,
      annualRevenue: budget.revenue.total,
      annualDebtService: budget.spending.debtInterest,
      fixedOperatingCost: modeledBudget
        ? grantPool
        : Math.max(0, budget.spending.total - budget.spending.debtInterest - bookProgramCost),
      programCost: bookProgramCost,
      maximumDeficitGdpShare,
    });
    let scaleFor: (category: string) => number;
    let scaleSet: Partial<FederalBudget>;
    let scaleNote: string;
    if (authored) {
      // The catalog prices a book on its own anchors, which need not match the
      // authored opening mix (the US and UK use 1953 anchors in 1991). Refit
      // each category to the authored composition instead of one book-wide factor.
      const programCostByCategory: Record<string, number> = {};
      for (const { law, amount } of items) {
        if (!law.costModelV2) continue;
        const category = law.budgetCategory || "other";
        programCostByCategory[category] = (programCostByCategory[category] ?? 0) + amount;
      }
      const programCost = Object.values(programCostByCategory).reduce((a, b) => a + b, 0);
      const scales = openingProgramCategoryScales({
        gdp: budget.gdp,
        annualRevenue: budget.revenue.total,
        annualDebtService: budget.spending.debtInterest,
        // Replaying after v2 activation can change the raw pricing base. That
        // difference is not a fixed expense; the modeled grant pool is.
        fixedOperatingCost: modeledBudget
          ? grantPool
          : Math.max(0, budget.spending.total - budget.spending.debtInterest - programCost),
        programCostByCategory,
        targetByCategory: authored,
        // The authored outlays already contain the pool, so it opens no extra gap.
        maximumDeficitGdpShare: modeledBudget
          ? maximumDeficitGdpShare - grantPool / budget.gdp
          : maximumDeficitGdpShare,
      });
      scaleFor = (category) => scales[category] ?? bookScale;
      scaleSet = {
        programCostScaleBaseline: bookScale,
        programCostScaleByCategoryBaseline: scales,
        ...(modeledBudget ? { programCostsExcludeGrants: true } : {}),
      };
      scaleNote = Object.entries(scales)
        .map(([category, scale]) => `${category}=${scale.toFixed(4)}`)
        .join(", ");
    } else {
      scaleFor = () => bookScale;
      scaleSet = { programCostScaleBaseline: bookScale };
      scaleNote = bookScale.toFixed(6);
    }
    await federalBudgetCollection(db).updateOne({ _id: budgetId }, { $set: scaleSet });
    const costOps: AnyBulkWriteOperation<EnactedLaw>[] = items.flatMap(({ law }) =>
      law.costModelV2
        ? [
            {
              updateOne: {
                filter: { _id: law._id },
                update: {
                  $set: {
                    costModelV2: scaleProgramCostModel(
                      law.costModelV2,
                      scaleFor(law.budgetCategory || "other")
                    ),
                  },
                },
              },
            },
          ]
        : []
    );
    if (costOps.length > 0) await enactedLawsCollection(db).bulkWrite(costOps);

    const typeOps: AnyBulkWriteOperation<LegislationType>[] = getCatalog(countryId, year)
      .filter((law) => law.kind !== "tax")
      .map((law) => {
        const doc = projectLawToLegislationType(law);
        return {
          updateOne: {
            filter: { _id: doc._id },
            update: {
              $set: {
                policyOptions: doc.policyOptions!.map((option) => ({
                  ...option,
                  costModelV2: scaleProgramCostModel(
                    option.costModelV2!,
                    scaleFor(budgetKeyForLaw(law))
                  ),
                })),
              },
            },
          },
        };
      });
    if (typeOps.length > 0) await legislationTypesCollection(db).bulkWrite(typeOps);
    await refreshNationalBudgetRevenue(db, [budgetId]);
    log(`Calibrated ${year} ${countryId} program expense fractions by ${scaleNote}`);
  }
}

/**
 * SP2 residual initialization (dynamics spec §4): residual = seed − dayOneTarget
 * per region per metric, so every region starts EXACTLY at equilibrium — the
 * §5b seed-vs-law gaps ARE the residuals, and day one drifts nothing.
 *
 * Day-one target = national law book + REGIONAL_SUPPLEMENT_FACTOR × regional
 * sidecar baselines (DD Land laws). Idempotent.
 */
export async function seedPoliticalMetricsResiduals(db: Db, year: number): Promise<number> {
  const now = new Date();
  let count = 0;
  const residualOps: AnyBulkWriteOperation<PoliticalMetricsDoc>[] = [];
  for (const countryId of LAW_COUNTRY_IDS) {
    const levels = new Map(
      getCatalog(countryId, year)
        .filter((law) => law.kind !== "tax" && law.allowedScope !== "regional")
        .map((law) => [law.id, baselineLevelFor(law, year)])
    );
    const national = lawTargets(countryId, levels);

    const regionalLaws = getRegionalCatalog(countryId, year).filter((law) => law.kind !== "tax");
    const regionalBaseline = new Map(
      regionalLaws.map((law) => [law.id, baselineLevelFor(law, year)])
    );
    const regionalSupplement =
      regionalBaseline.size > 0 ? lawTargets(countryId, regionalBaseline) : null;

    const docs = await politicalMetricsCollection(db).find({ countryId }).toArray();
    for (const doc of docs) {
      const residuals = {} as Record<PoliticalMetricId, number>;
      for (const [metricId, points] of Object.entries(national)) {
        const id = metricId as PoliticalMetricId;
        const supplementPoints = regionalSupplement?.[id] ?? 0;
        residuals[id] =
          (doc.values[id] ?? 0) - (points + REGIONAL_SUPPLEMENT_FACTOR * supplementPoints);
      }
      residualOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: { residuals, lawCapacityBasis: 2, lastUpdated: now } },
        },
      });
      count++;
    }
  }
  if (residualOps.length > 0) {
    await politicalMetricsCollection(db).bulkWrite(residualOps, { ordered: true });
  }
  return count;
}

export { getAllNewGenerationLawIds };
