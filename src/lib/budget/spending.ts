import { loadSupplySources, type SupplySources } from "@/lib/appropriations/supplySources";
import { legacyProgramProtected } from "@/lib/appropriations/rules/programFunding";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
/**
 * Federal / state spending projections derived from enacted laws.
 *
 * **Currency (v0.2.6):** Budget, enacted-law costs (see `billEnactment.ts` doc),
 * GDP, and state grants are all in the owning country's currency. This file
 * performs same-currency arithmetic only; cross-country aggregation does not
 * happen here. No FX conversion is required.
 */
import { loadTerrorismSignal } from "@/lib/livingConflict/terrorismSignal";
import { loadRefugeeServiceCosts } from "@/lib/livingConflict/refugeeReception";
import { loadCapacityRepairSpending } from "@/lib/livingConflict/capacityDestruction";
import { CAPACITY_REPAIR_SPENDING_KEY } from "@/lib/livingConflict/rules/capacityDestruction";
import { REFUGEE_SERVICE_SPENDING_KEY } from "@/lib/livingConflict/rules/refugeeReception";
import {
  terrorismAnnualCost,
  TERRORISM_SPENDING_KEY,
} from "@/lib/livingConflict/rules/transnationalTerrorism";
import { usesUKDevolution } from "@/lib/countries/uk/devolution/rules";
import { loadNorthernIrelandSignal } from "@/lib/countries/uk/northernIreland/service";
import {
  NI_SECURITY_SPENDING_KEY,
  northernIrelandSecurityCost,
} from "@/lib/countries/uk/northernIreland/rules";
import type { Db } from "mongodb";
import type { EnactedLaw, FederalBudget, StateBudget } from "@/lib/db/types/budget";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { nationalLawCountryQuery } from "@/lib/policy/nationalPolicyRecords";
import { calculateEnactedLawAnnualCost } from "./costs";
import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { countryFiscalBase, regionFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import { getEraContext, type EraContext } from "@/lib/era/context";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { isLegislationTypeActive } from "@/lib/era/legislationCatalog";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { keepLatestActiveLawPerType } from "./keepLatestActiveLawPerType";
import { nonLawSpendingAmount } from "./rules/nonLawSpending";
import { applyCategoryScale } from "./rules/fiscalStabilizer";
import { applyLawSpendingScale } from "./rules/lawSpendingScale";
import { applyAgingCostScale } from "@/lib/societyPressures/rules/agingCosts";
import { loadSovereignCouponBooks } from "@/lib/bonds/sovereignCouponBook";
import { sovereignStockAnnualService } from "@/lib/budget/rules/sovereignDebtService";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { annualFormulaGrantPool } from "./rules/formulaGrants";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { usesCaProvincialFinance } from "@/lib/countries/ca/rules/provincialServices";
import { loadNationalAppropriationReduction } from "./nationalAppropriationForecast";
import { applyNationalAppropriationReduction } from "./rules/annualAppropriations";

// Re-exported so existing importers of `./spending` keep working.
export { keepLatestActiveLawPerType } from "./keepLatestActiveLawPerType";

export const SECTOR_SUBSIDIES_SPENDING_KEY = "sectorSubsidies";

/**
 * Countries whose central transfer grant pool is derived from a config constant
 * in their regional-budget processor (CN 中央转移支付; DE Länderfinanzausgleich)
 * rather than an enacted `isGrant` national law. For these, the pool is credited
 * to regions but has no enacted law to book it as national spending, so
 * `calculateFederalSpending` must add the actually-distributed total to
 * `stateGrants`. UK joined them once the v2 catalog retired
 * `uk_local_government_funding`; JP is still absent because its Local Allocation
 * Tax Act is a real isGrant law that books the grant itself. The mapped value is
 * the `regionalBudgets` field that holds each region's received grant.
 */
const CONFIG_DERIVED_TRANSFER_FIELD: Partial<
  Record<
    CountryId,
    "centralTransferGrant" | "federalEqualizationGrant" | "westminsterGrant" | "unionGrant"
  >
> = {
  CN: "centralTransferGrant",
  DE: "federalEqualizationGrant",
  // DD funds its Länder from the same config-derived equalization pool DE does
  // (see `federalEqualizationGrantPerCapita` on the DD config). Without booking
  // the grant here, the 16 Länder each receive a transfer that
  // `spending.stateGrants` records as DDM 0, showing regional income with no
  // national expense. Booked under the plan-economy lapse rule below: an
  // allocation a Land never draws down lapses rather than being charged to the
  // centre.
  DD: "federalEqualizationGrant",
  // UK joined this set when the political-legislation v2 catalog retired
  // `uk_local_government_funding`: with no isGrant law left to book it, the
  // Westminster grant is a config-derived pool like CN's and DE's, and the
  // regional processor now draws it from `spending.stateGrants` /
  // `baselineStateGrants`. Booking it back here closes the loop — otherwise
  // regions spend a £250M/yr transfer the national budget never records.
  // Stable, not circular: the per-region shares sum to the pool, so the
  // next sync reads back the same figure it wrote.
  UK: "westminsterGrant",
  // RU distributes its whole regional budget as a population share of the
  // central grants pool and, like CN/DE/UK, has no isGrant law to book it — the
  // union was handing its republics ₽44.00B a year that the national budget
  // recorded as ₽0. Booked under the plan-economy lapse rule below, so what the
  // republics never draw down is not charged to the centre.
  RU: "unionGrant",
};

function sumSpendingByCategory(byCategory: Record<string, number>): number {
  return Object.values(byCategory).reduce((sum, amount) => sum + amount, 0);
}

const EMPTY_FEDERAL_SPENDING: FederalBudget["spending"] = {
  byCategory: {},
  stateGrants: 0,
  debtInterest: 0,
  total: 0,
};

const EMPTY_STATE_SPENDING: StateBudget["spending"] = {
  byCategory: {},
  total: 0,
};

export function normalizeFederalSpending(
  spending: FederalBudget["spending"] | null | undefined
): FederalBudget["spending"] {
  const safeSpending = spending ?? EMPTY_FEDERAL_SPENDING;
  const byCategory = {
    ...(safeSpending.byCategory ?? {}),
    [SECTOR_SUBSIDIES_SPENDING_KEY]: safeSpending.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY] ?? 0,
  };
  const stateGrants = safeSpending.stateGrants ?? 0;
  const debtInterest = safeSpending.debtInterest ?? 0;

  return {
    byCategory,
    stateGrants,
    debtInterest,
    ...(safeSpending.supplyPrograms ? { supplyPrograms: safeSpending.supplyPrograms } : {}),
    total: sumSpendingByCategory(byCategory) + stateGrants + debtInterest,
  };
}

export function normalizeStateSpending(
  spending: StateBudget["spending"] | null | undefined
): StateBudget["spending"] {
  const safeSpending = spending ?? EMPTY_STATE_SPENDING;
  const byCategory = {
    ...(safeSpending.byCategory ?? {}),
    [SECTOR_SUBSIDIES_SPENDING_KEY]: safeSpending.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY] ?? 0,
  };
  // Persistent state-prospecting spend line, preserved across the annual
  // recompute (the spending-side mirror of revenue.resourceRoyalties). Folded
  // into `total` so a state-funded survey stays booked as spending.
  const resourceProspecting = safeSpending.resourceProspecting ?? 0;
  const interestPayments = safeSpending.interestPayments ?? 0;

  return {
    byCategory,
    resourceProspecting,
    ...(safeSpending.interestPayments !== undefined ? { interestPayments } : {}),
    total: sumSpendingByCategory(byCategory) + resourceProspecting + interestPayments,
  };
}

async function getCountryPopulation(db: Db, countryId: CountryId): Promise<number> {
  const states = await statesCollection(db)
    .find({ countryId }, { projection: { population: 1 } })
    .toArray();
  return states.reduce((sum, state) => sum + (state.population ?? 0), 0);
}

/**
 * National GDP-per-capita for the cost-scale ramp. Loads the country's national
 * budget GDP and total population. Returns undefined if either is unavailable.
 */
export async function resolveNationalGdpPerCapita(
  db: Db,
  countryId: CountryId
): Promise<number | undefined> {
  const budget = await federalBudgetCollection(db).findOne({ _id: getNationalBudgetId(countryId) });
  if (!budget?.gdp) return undefined;
  const population = await getCountryPopulation(db, countryId);
  return population > 0 ? budget.gdp / population : undefined;
}

/**
 * Live national median income (local currency) for the era perCapita cost
 * base — read from the country's national stateMetrics doc (population-
 * weighted by computeNationalMetrics each turn). Undefined when the doc or
 * value is unavailable; resolveEraSpendingCost then falls back to its
 * share-of-GDP form (never the real-world era anchor).
 */
export async function resolveNationalMedianIncome(
  db: Db,
  countryId: CountryId
): Promise<number | undefined> {
  const nationalDocId = getNationalDocId(countryId);
  if (!nationalDocId) return undefined;
  const doc = await macroMetricsCollection(db).findOne(
    { _id: nationalDocId },
    { projection: { "economic.medianIncome.value": 1 } }
  );
  const value = doc?.economic?.medianIncome?.value;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A live annual charge for one active national law, in the country's own currency. */
export interface FederalLawAnnualCost {
  law: EnactedLaw;
  amount: number;
}

/**
 * Resolve the same per-law charges used to build the federal spending rows.
 *
 * The budget page uses this to explain aggregate rows such as "Other Spending"
 * without inventing a second pricing rule in the UI. Keep this in lockstep with
 * `calculateFederalSpending`: a law shown here is exactly a law counted there.
 */
export async function calculateFederalLawAnnualCosts(
  db: Db,
  budget: FederalBudget,
  hoistedEraContext?: EraContext
): Promise<{
  items: FederalLawAnnualCost[];
  activeLaws: EnactedLaw[];
  eraYear: number | null;
  commandEconomyEnabled: boolean;
  preset?: string | null;
}> {
  const budgetCountryId = (budget.countryId ||
    (budget._id === COUNTRY_CONFIGS.UK.id
      ? COUNTRY_CONFIGS.UK.id
      : COUNTRY_CONFIGS.US.id)) as CountryId;
  const nationalQuery: Record<string, unknown> = {
    scope: "national",
    ...nationalLawCountryQuery(budgetCountryId),
    repealedAt: { $exists: false },
  };
  const [rawLaws, population, nationalMedianIncome, eraContext, v2Base, gameConfig] =
    await Promise.all([
      enactedLawsCollection(db).find(nationalQuery).toArray(),
      getCountryPopulation(db, budgetCountryId),
      resolveNationalMedianIncome(db, budgetCountryId),
      hoistedEraContext ? Promise.resolve(hoistedEraContext) : getEraContext(db),
      budgetCountryId in COST_INCOME_ANCHORS
        ? countryFiscalBase(db, budgetCountryId)
        : Promise.resolve(undefined),
      gameConfigCollection<{ _id: string; commandEconomyEnabled?: boolean }>(db).findOne(
        { _id: "default" },
        { projection: { commandEconomyEnabled: 1 } }
      ),
    ]);
  const { year: eraYear, incomeBandIndexByCountry } = eraContext;
  const nationalGdpPerCapita = population > 0 ? budget.gdp / population : undefined;
  const incomeBandIndex = incomeBandIndexByCountry?.[budgetCountryId] ?? null;
  const activeLaws = keepLatestActiveLawPerType(rawLaws).filter((law) =>
    isLegislationTypeActive(law.legislationTypeId, eraYear)
  );
  const items = activeLaws
    .map((law) => ({
      law,
      amount: calculateEnactedLawAnnualCost(law, {
        budgetCapacity: budget.revenue.total,
        gdp: budget.gdp,
        population,
        countryId: budgetCountryId,
        nationalGdpPerCapita,
        nationalMedianIncome,
        year: eraYear,
        v2Base,
        incomeBandIndex,
      }),
    }))
    .filter((item) => Number.isFinite(item.amount) && item.amount !== 0);

  return {
    items,
    activeLaws,
    eraYear,
    commandEconomyEnabled: gameConfig?.commandEconomyEnabled === true,
    preset: eraContext.preset,
  };
}

export async function calculateFederalSpending(
  db: Db,
  budget: FederalBudget,
  debtInterest: number,
  // Optional pre-fetched era context, hoisted by refreshNationalBudgetRevenue
  // so the world-constant gameState read happens once per turn instead of once
  // per budget. Omitted => resolved here (single-budget callers).
  hoistedEraContext?: EraContext,
  hoistedRefugeeServiceCosts?: Readonly<Record<string, number>>,
  hoistedCapacityRepairSpending?: Readonly<Record<string, number>>,
  hoistedSupplySources?: SupplySources | null
): Promise<FederalBudget["spending"]> {
  const budgetCountryId = (budget.countryId ||
    (budget._id === COUNTRY_CONFIGS.UK.id
      ? COUNTRY_CONFIGS.UK.id
      : COUNTRY_CONFIGS.US.id)) as CountryId;
  const [{ items, eraYear, commandEconomyEnabled, preset }, sources, appropriationReduction] =
    await Promise.all([
      calculateFederalLawAnnualCosts(db, budget, hoistedEraContext),
      hoistedSupplySources === undefined
        ? loadSupplySources(db, "national", { includeV2Programs: true })
        : Promise.resolve(hoistedSupplySources),
      loadNationalAppropriationReduction(db, budgetCountryId, budget.fiscalYear),
    ]);
  const currentPrograms = sources?.newPrograms.get(budgetCountryId) ?? [];
  const superseded = sources?.superseded.get(budgetCountryId);
  const fundedItems = superseded?.size
    ? items.filter(({ law }) => !superseded.has(law.legislationTypeId))
    : items;
  const byCategory: Record<string, number> = {};
  let stateGrants = 0;

  for (const { law, amount: cost } of fundedItems) {
    if (law.isGrant) {
      stateGrants += cost;
    } else {
      const category = law.budgetCategory || "other";
      byCategory[category] = (byCategory[category] || 0) + cost;
    }
  }

  // Fallback: if no enacted spending laws exist, use seeded baselines
  // (incompletely-seeded countries like CN, BR, IE).
  const hasEnactedSpending =
    Object.keys(byCategory).length > 0 || stateGrants > 0 || fundedItems.length < items.length;
  if (!hasEnactedSpending) {
    if (budget.baselineSpendingByCategory) {
      for (const [category, amount] of Object.entries(budget.baselineSpendingByCategory)) {
        byCategory[category] = (byCategory[category] || 0) + amount;
      }
    }
    if (budget.baselineStateGrants) {
      stateGrants = budget.baselineStateGrants;
    }
  }

  for (const line of currentPrograms)
    byCategory[line.category] = (byCategory[line.category] ?? 0) + line.annual;

  // Formula receipts are appropriated annually, alongside the regional books.
  if (countryHasFeature("usLib", budgetCountryId) && preset === "2027-default")
    stateGrants = annualFormulaGrantPool(
      budget.spending?.stateGrants,
      budget.revenue.total,
      formulaGrants
    );
  if (usesCaProvincialFinance(budgetCountryId, preset)) stateGrants = budget.spending.stateGrants;

  // The 1991 Russian law catalog covers only a portion of the observed
  // general-government envelope. Keep the calibrated non-law portion alongside
  // enacted costs so later law changes still move total spending.
  if (hasEnactedSpending) {
    const nonLawSpending = nonLawSpendingAmount(budget.gdp, budget.nonLawSpendingGdpShareBaseline);
    if (nonLawSpending > 0) {
      byCategory.other = (byCategory.other ?? 0) + nonLawSpending;
    }
  }

  // An enacted grant law already books the transfer, including in legacy eras.
  // Only use the distributed pool when no such law exists.
  // Config-derived central transfer pools (CN/DE/UK) are credited to regions in
  // the regional-budget processors but — unlike JP's isGrant funding law — have
  // no enacted national law to book them as spending. Sum the actual distributed
  // grants from regionalBudgets so the national budget reflects the transfer as
  // an expense and stays consistent with the Finance Minister's per-region split.
  // Scope by CURRENT state ids (not countryId) so stale orphan regionalBudgets
  // from prior region-id schemes — e.g. CN's pre-rename NORTHEAST/EAST/… docs —
  // are excluded and the pool is not double-counted. Mirrors federalBudgetDetail.
  const transferGrantField = CONFIG_DERIVED_TRANSFER_FIELD[budgetCountryId];
  if (transferGrantField && !items.some(({ law }) => law.isGrant)) {
    const stateIds = (
      await statesCollection(db)
        .find({ countryId: budgetCountryId }, { projection: { _id: 1 } })
        .toArray()
    ).map((s) => s._id);
    const regionalBudgets = await regionalBudgetsCollection(db)
      .find({ _id: { $in: stateIds } })
      .toArray();
    // A PLANNED economy allocates rather than disburses: an allocation a
    // republic never draws down lapses at the end of the year, so the centre is
    // charged for what was actually spent, capped at the allocation. Live RU
    // hands its republics ₽44.00B and they spend ₽24.34B — the ₽19.66B
    // remainder banks into a regional surplus that is never accumulated
    // anywhere, so booking it would charge the union for programmes that do not
    // exist. A MARKET economy's transfer is genuinely disbursed whether the
    // region spends it or not, so it still books in full.
    const lapses = isPlannedEconomy(budgetCountryId, eraYear, commandEconomyEnabled);
    stateGrants += regionalBudgets.reduce((sum, rb) => {
      const allocated = rb[transferGrantField] ?? 0;
      return sum + (lapses ? Math.min(allocated, rb.enactedBillCosts ?? 0) : allocated);
    }, 0);
  }

  // A standing regional security requirement, accrued by the ordinary treasury
  // phase with every other spending line. It is recomputed, never a cash patch.
  if (usesUKDevolution(budgetCountryId)) {
    const signal = await loadNorthernIrelandSignal(db);
    if (signal?.hasOpened && signal.status !== "closed") {
      const region = await statesCollection(db).findOne(
        { _id: "NIR", countryId: budgetCountryId },
        { projection: { gdp: 1 } }
      );
      byCategory[NI_SECURITY_SPENDING_KEY] = northernIrelandSecurityCost(
        signal,
        (region?.gdp ?? 0) * 1_000_000
      );
    }
  }

  const terrorism = await loadTerrorismSignal(db);
  const terrorismCost = terrorismAnnualCost(
    terrorism,
    budgetCountryId,
    budget.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : budget.gdp
  );
  if (terrorismCost > 0) byCategory[TERRORISM_SPENDING_KEY] = terrorismCost;
  const refugeeServiceCosts = hoistedRefugeeServiceCosts ?? (await loadRefugeeServiceCosts(db));
  const refugeeServices = refugeeServiceCosts[budgetCountryId] ?? 0;
  if (refugeeServices > 0) byCategory[REFUGEE_SERVICE_SPENDING_KEY] = refugeeServices;
  // Rebuilding capital a conflict outcome destroyed is paid by the region's sovereign.
  const capacityRepair =
    (hoistedCapacityRepairSpending ?? (await loadCapacityRepairSpending(db)))[budgetCountryId] ?? 0;
  if (capacityRepair > 0) byCategory[CAPACITY_REPAIR_SPENDING_KEY] = capacityRepair;

  const adjusted = applyCategoryScale(
    applyLawSpendingScale(
      applyAgingCostScale(byCategory, budget.agingCostPressure),
      budget.lawLevers
    ),
    budget.fiscalConsolidation?.categoryScale
  );
  const emitSupplyPrograms = sources !== null && sources.appropriationsActive !== false;
  const supplyPrograms = !emitSupplyPrograms
    ? undefined
    : fundedItems.flatMap(({ law, amount }) => {
        if (law.isGrant || amount <= 0) return [];
        const category = law.budgetCategory || "other";
        const before = byCategory[category] ?? 0;
        const annual = before !== 0 ? (amount * (adjusted[category] ?? 0)) / before : amount;
        const owner = sources.owners.get(budgetCountryId)?.get(law.legislationTypeId);
        const type = sources.types.get(law.legislationTypeId);
        const semantics =
          type?.policyOptions?.[law.policyOptionIndex ?? -1]?.implementation?.fundingSemantics ??
          type?.administration?.fundingSemantics;
        return [
          {
            programId: owner?.programId ?? law.legislationTypeId,
            category,
            annual,
            protected:
              owner?.protected ??
              legacyProgramProtected(law.legislationTypeId, category, semantics),
          },
        ];
      });
  if (supplyPrograms)
    for (const line of currentPrograms) {
      const before = byCategory[line.category] ?? 0;
      supplyPrograms.push({
        ...line,
        annual:
          before !== 0 ? (line.annual * (adjusted[line.category] ?? 0)) / before : line.annual,
      });
    }
  const byCategoryAfterReduction = applyNationalAppropriationReduction(
    adjusted,
    appropriationReduction
  );
  // Preserve the live sector-subsidies line across law-book rebuilds (fiscal
  // year rollover, revenue refresh, bill enactment); processSubsidyBudget owns
  // updating or clearing it each turn from active subsidy grants.
  const existingSectorSubsidies = budget.spending?.byCategory?.[SECTOR_SUBSIDIES_SPENDING_KEY];
  const byCategoryWithSubsidies =
    typeof existingSectorSubsidies === "number" &&
    Number.isFinite(existingSectorSubsidies) &&
    existingSectorSubsidies > 0
      ? {
          ...byCategoryAfterReduction,
          [SECTOR_SUBSIDIES_SPENDING_KEY]: existingSectorSubsidies,
        }
      : byCategoryAfterReduction;
  return normalizeFederalSpending({
    ...(supplyPrograms ? { supplyPrograms } : {}),
    // Cuts from an AI government's consolidation package persist as a
    // per-category scale, so they survive this rebuild from enacted laws. In
    // the 2027 world the pension and health lines first follow the age
    // structure (absent elsewhere, so a no-op).
    byCategory: byCategoryWithSubsidies,
    stateGrants,
    debtInterest,
    total: 0,
  });
}

export async function calculateStateSpending(
  db: Db,
  stateId: string,
  countryId: CountryId,
  budget: StateBudget
): Promise<StateBudget["spending"]> {
  return (await calculateStateSpendingDetail(db, stateId, countryId, budget)).spending;
}

export async function calculateStateSpendingDetail(
  db: Db,
  stateId: string,
  countryId: CountryId,
  budget: StateBudget
): Promise<{
  spending: StateBudget["spending"];
  lawCosts: Array<{ law: EnactedLaw; annualCost: number; category: string }>;
}> {
  const enactedLaws = keepLatestActiveLawPerType(
    await enactedLawsCollection(db)
      .find({ scope: "state", stateId, repealedAt: { $exists: false } })
      .toArray()
  );

  const state = await statesCollection(db).findOne({ _id: stateId, countryId });
  // The cost-scale ramp is a national-era factor, so it uses the country's national
  // GDP-per-capita even for state laws (the per-capita cost itself still uses the
  // state population below).
  const nationalGdpPerCapita = await resolveNationalGdpPerCapita(db, countryId);
  // Income levels are a national-era factor (like the cost-scale ramp); the
  // per-capita cost itself still uses the state population in the context.
  const nationalMedianIncome = await resolveNationalMedianIncome(db, countryId);
  const { year: eraYear, incomeBandIndexByCountry } = await getEraContext(db);
  // Political-legislation v2: regional enactments price on the region's own base.
  const v2Base = countryId in COST_INCOME_ANCHORS ? await regionFiscalBase(db, stateId) : undefined;
  const incomeBandIndex = incomeBandIndexByCountry?.[countryId] ?? null;
  const byCategory: Record<string, number> = {};
  const lawCosts: Array<{ law: EnactedLaw; annualCost: number; category: string }> = [];

  for (const law of enactedLaws) {
    // Phantom-line gate (Spec B): skip era-inactive laws while the flag is on.
    if (!isLegislationTypeActive(law.legislationTypeId, eraYear)) continue;
    const cost = calculateEnactedLawAnnualCost(law, {
      budgetCapacity: budget.revenue.total,
      gdp: budget.stateGdp,
      population: state?.population ?? 0,
      countryId,
      nationalGdpPerCapita,
      nationalMedianIncome,
      year: eraYear,
      v2Base,
      incomeBandIndex,
    });
    const category = law.budgetCategory || "other";
    byCategory[category] = (byCategory[category] || 0) + cost;
    lawCosts.push({ law, annualCost: cost, category });
  }

  const scaledByCategory = applyLawSpendingScale(byCategory, budget.lawLevers);
  return {
    spending: normalizeStateSpending({
      byCategory: scaledByCategory,
      // Read the persisted state-prospecting spend back so it survives this
      // rebuild-from-laws recompute (same treatment as revenue.resourceRoyalties).
      resourceProspecting: budget.spending?.resourceProspecting ?? 0,
      ...(budget.spending?.interestPayments !== undefined
        ? { interestPayments: budget.spending.interestPayments }
        : {}),
      total: 0,
    }),
    lawCosts,
  };
}

/**
 * Recompute federalBudget.spending from enacted laws and persist it.
 * Called after a bill is enacted so the budget reflects the new law immediately
 * rather than waiting for the fiscal-year processor or the heal route.
 */
export async function syncFederalBudgetSpending(db: Db, countryId: CountryId): Promise<void> {
  const budgetId = getNationalBudgetId(countryId);
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  if (!budget) return;

  // Same stock-service rule as the turn and fiscal-year paths: bonds
  // at their locked coupons, any uncovered remainder at the marginal rate.
  const couponBooks = await loadSovereignCouponBooks(db, [countryId]);
  const debtInterest = sovereignStockAnnualService({
    principal: budget.debt?.principal ?? 0,
    book: couponBooks.get(String(countryId)) ?? null,
    marginalRate: budget.debt?.interestRate ?? 0,
    imfBailoutActive: budget.imfSovereignBailoutActive,
  });
  const spending = await calculateFederalSpending(db, budget, debtInterest);
  if (spending.total === 0) return;

  const surplus = (budget.revenue?.total ?? 0) - spending.total;
  await federalBudgetCollection(db).updateOne(
    { _id: budgetId },
    { $set: { spending, surplus, updatedAt: new Date() } }
  );
}
