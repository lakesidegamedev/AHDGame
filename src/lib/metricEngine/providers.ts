import { createOutputVolumeReader, resolveOutputBasis } from "./rules/outputVolume";
import type { Db } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { warDamageByCountry, type WarDamage } from "@/lib/military/warDamage";
import type { Bond } from "@/lib/db/types/bond";
import { loadSectorRevenueInputs } from "./sectorRevenueInputs";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import { DEFAULT_PRESET } from "@/lib/constants/alignmentSeeds";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import {
  fxRateForCurrencyFromMap,
  loadValuationFxRates,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  effectiveSovereignDebtPrincipal,
  sovereignBondOutstanding,
} from "@/lib/bonds/sovereignPrincipal";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { sumRealizedRevenue } from "@/lib/turn/gdpGrowth";
import { getInflationTarget } from "@/lib/budget/inflation";
import type { CountryId } from "@/lib/constants/countries";
import { loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import type { OrganizationMembership } from "@/lib/db/types/internationalOrganization";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import { regionalFiscalRatios, type FiscalRatios, type RegionalFiscalRatios } from "./fiscalMirror";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { statesCollection } from "@/lib/db/repositories/states";
import {
  backgroundSectorMass,
  type BackgroundSectorMass,
} from "@/lib/metricEngine/backgroundEconomy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";

export interface SectorRevenueTax {
  /** Per-state owned-sector revenue (FX-normalized to ₳) + growth rate. */
  ownedByState: Map<
    string,
    Array<{
      revenue: number;
      currentGrowthRate: number;
      /** Operating lane, so lane-keyed tables (carbon mix, model alignment) resolve. */
      sectorType?: OperatingSectorType;
      realizedRevenue?: number;
      /** Host-currency nameplate, plants GDP signal. */
      hostRevenue: number;
      /** Host-currency realized revenue when the sector has one. */
      hostRealizedRevenue?: number;
      outputVolume?: number;
    }>
  >;
  /** Per-state background-economy revenue by lane (₳-native); see backgroundEconomy. */
  backgroundByState: Map<string, BackgroundSectorMass[]>;
  /** Federal sales-tax rate by countryId. */
  federalSalesTaxByCountry: Map<string, number>;
  /** State sales-tax rate by stateId. */
  stateSalesTaxByState: Map<string, number>;
  /**
   * P2/D7: `marketSystemMode >= "plants"`. Read here (the provider layer) so the
   * `sectorGrowth` node never touches gameConfig itself - same rule as every
   * other cross-collection read. Under plants the node swaps the vestigial
   * `currentGrowthRate` average for the realized-revenue delta.
   */
  plantsEnabled: boolean;
}

function finiteRate(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export type PreloadedMetricInput<T> = T | Promise<T>;

type SectorStates = readonly Pick<State, "_id" | "gdp" | "countryId">[];
type FiscalStateBudgets = readonly (Pick<StateBudget, "_id" | "surplus" | "stateGdp"> & {
  financing?: Pick<NonNullable<StateBudget["financing"]>, "principal">;
})[];
type TradeBudgets = readonly (Pick<FederalBudget, "_id" | "countryId" | "taxRates"> & {
  economicFactors?: Pick<
    NonNullable<FederalBudget["economicFactors"]>,
    "inflationRate" | "expectedInflation"
  >;
})[];
type TradeRates = readonly Pick<ExchangeRate, "_id" | "countryId" | "rate" | "baseRate">[];

interface SectorRevenueTaxPreloads {
  sectorInputs?: ReturnType<typeof loadSectorRevenueInputs>;
  skipSalesTax?: boolean;
  states?: PreloadedMetricInput<SectorStates>;
  fxByCurrency?: PreloadedMetricInput<ReadonlyMap<CurrencyCode, number>>;
  federalBudgets?: PreloadedMetricInput<
    readonly Pick<FederalBudget, "_id" | "countryId" | "taxRates">[]
  >;
  stateBudgets?: PreloadedMetricInput<readonly Pick<StateBudget, "_id" | "taxRates">[]>;
  gameConfig?: PreloadedMetricInput<Pick<GameConfig, "marketSystemMode" | "outputBasis"> | null>;
  gameState?: PreloadedMetricInput<Pick<GameState, "preset"> | null>;
}

/** Prepare sector revenues, background economic activity and sales taxes for the engine. */
export async function sectorRevenueTaxProvider(
  db: Db,
  turn = 0,
  preloaded?: SectorRevenueTaxPreloads
): Promise<SectorRevenueTax> {
  const [
    [ownedSectors, corporations],
    states,
    fxByCurrency,
    federalBudgets,
    stateBudgets,
    marketConfig,
    gameStatePreset,
  ] = await Promise.all([
    preloaded?.sectorInputs ?? loadSectorRevenueInputs(db),
    preloaded?.states ??
      statesCollection(db)
        .find({}, { projection: { _id: 1, gdp: 1, countryId: 1 } })
        .toArray(),
    preloaded?.fxByCurrency ?? loadValuationFxRates(db),
    preloaded?.skipSalesTax
      ? []
      : (preloaded?.federalBudgets ??
        federalBudgetCollection(db)
          .find({})
          .project<Pick<FederalBudget, "_id" | "countryId" | "taxRates">>({
            countryId: 1,
            taxRates: 1,
          })
          .toArray()),
    preloaded?.skipSalesTax
      ? []
      : (preloaded?.stateBudgets ??
        stateBudgetsCollection(db)
          .find({})
          .project<Pick<StateBudget, "_id" | "taxRates">>({
            taxRates: 1,
          })
          .toArray()),
    preloaded?.gameConfig !== undefined
      ? preloaded.gameConfig
      : gameConfigCollection(db)
          .findOne({ _id: "default" }, { projection: { marketSystemMode: 1, outputBasis: 1 } })
          .catch(() => null),
    preloaded?.gameState !== undefined
      ? preloaded.gameState
      : gameStateCollection(db)
          .findOne({ _id: "current" }, { projection: { preset: 1 } })
          .catch(() => null),
  ]);

  const outputBasis = resolveOutputBasis(marketConfig?.outputBasis);

  const plantsEnabled = marketAtLeast(
    isMarketSystemMode(marketConfig?.marketSystemMode) ? marketConfig.marketSystemMode : "off",
    "plants"
  );

  // Host-currency lookup: sector economic fields are stored in the HOST state's
  // currency, not the owning corp's. Convert to ₳ with the host rate
  // so a foreign owner's FX cannot revalue host-market earnings. Raw host
  // amounts ride along for the plants GDP signal, which must compare
  // host-to-host so FX noise cannot annualize into phantom growth.
  const corpById = new Map(corporations.map((c) => [c._id.toString(), c]));

  const ownedByState = new Map<
    string,
    Array<{
      revenue: number;
      realizedRevenue?: number;
      hostRevenue: number;
      hostRealizedRevenue?: number;
      outputVolume?: number;
      currentGrowthRate: number;
      /** Operating lane, so lane-keyed tables (carbon mix, model alignment) resolve. */
      sectorType?: OperatingSectorType;
    }>
  >();
  const readOutput = plantsEnabled ? createOutputVolumeReader(turn, outputBasis) : null;
  for (const sector of ownedSectors) {
    const corpKey = sector.corporationId?.toString();
    const corp = corpKey ? corpById.get(corpKey) : undefined;
    const hostCode = resolveSectorHostCurrencyCode(sector, corp);
    const hostRate = fxRateForCurrencyFromMap(hostCode, fxByCurrency);
    const hostRevenue =
      typeof sector.revenue === "number" && Number.isFinite(sector.revenue) ? sector.revenue : 0;
    const hostRealized =
      typeof sector.realizedRevenue === "number" && Number.isFinite(sector.realizedRevenue)
        ? sector.realizedRevenue
        : undefined;
    const revenueAnchor = readCorpEconomicAnchor(hostRevenue, hostCode, hostRate);
    const realizedAnchor =
      hostRealized !== undefined
        ? readCorpEconomicAnchor(hostRealized, hostCode, hostRate)
        : undefined;
    const outputVolume = readOutput ? readOutput(sector) : null;
    let list = ownedByState.get(sector.stateId);
    if (!list) {
      list = [];
      ownedByState.set(sector.stateId, list);
    }
    // Fallback chain: new field → legacy field → 0 (undefined would propagate NaN).
    const growth = sector.currentGrowthRate ?? sector.growthRate ?? 0;
    list.push({
      revenue: revenueAnchor,
      ...(realizedAnchor !== undefined ? { realizedRevenue: realizedAnchor } : {}),
      hostRevenue,
      ...(hostRealized !== undefined ? { hostRealizedRevenue: hostRealized } : {}),
      ...(outputVolume !== null ? { outputVolume } : {}),
      currentGrowthRate: growth,
      sectorType: sector.sectorType,
    });
  }

  // The background economy is derived from each region's GDP, not stored.
  const preset = gameStatePreset?.preset ?? DEFAULT_PRESET;
  const backgroundByState = new Map<string, BackgroundSectorMass[]>();
  for (const state of states) {
    if (String(state._id).startsWith("NATIONAL_")) continue;
    const stateId = String(state._id);
    // Realized revenue matches econScale in plants worlds; nameplate would understate owned output.
    const ownedRevenue = sumRealizedRevenue(ownedByState.get(stateId) ?? [], plantsEnabled);
    backgroundByState.set(stateId, backgroundSectorMass(state, preset, ownedRevenue));
  }

  const federalSalesTaxByCountry = new Map<string, number>();
  for (const budget of federalBudgets) {
    const countryId =
      budget.countryId || (String(budget._id) === "federal" ? "US" : String(budget._id));
    federalSalesTaxByCountry.set(countryId, finiteRate(budget.taxRates?.salesTax));
  }

  const stateSalesTaxByState = new Map<string, number>();
  for (const budget of stateBudgets) {
    stateSalesTaxByState.set(String(budget._id), finiteRate(budget.taxRates?.salesTax));
  }

  return {
    ownedByState,
    backgroundByState,
    federalSalesTaxByCountry,
    stateSalesTaxByState,
    plantsEnabled,
  };
}

/**
 * Provider #2 (P4): the sitting government's stored national approval per
 * country (`governmentApprovals` - the canonical store). Read LAST turn's
 * snapshot by construction (the approval phase writes after the metric
 * engine), which is what keeps the approval↔trust feedback loop a damped
 * cross-turn cycle rather than a same-turn one.
 */
export async function governmentApprovalProvider(db: Db): Promise<Map<string, number>> {
  const docs = await governmentApprovalsCollection<{ _id: string; approvalRating?: number }>(db)
    .find({})
    .project<{ _id: string; approvalRating?: number }>({ approvalRating: 1 })
    .toArray();
  const byCountry = new Map<string, number>();
  for (const doc of docs) {
    if (typeof doc.approvalRating === "number" && Number.isFinite(doc.approvalRating)) {
      byCountry.set(String(doc._id), doc.approvalRating);
    }
  }
  return byCountry;
}

const clampRange = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Mirror national fiscal ratios against the smoothed GDP denominator. Sovereign
 * debt comes from active, non-defaulted bonds after haircuts. An empty bond
 * ledger means zero outstanding debt, even when stored budget fields show drift.
 */
export async function fiscalRatiosProvider(db: Db): Promise<Map<string, FiscalRatios>> {
  const [budgets, bonds, config] = await Promise.all([
    federalBudgetCollection(db)
      .find({})
      .project<
        Pick<
          FederalBudget,
          "_id" | "countryId" | "gdp" | "gdpSmoothed" | "treasuryBalance" | "revenue" | "spending"
        >
      >({
        countryId: 1,
        gdp: 1,
        gdpSmoothed: 1,
        treasuryBalance: 1,
        revenue: 1,
        spending: 1,
      })
      .toArray(),
    bondsCollection(db)
      .find({ issuerType: "sovereign", matured: false, defaulted: false })
      .project<
        Pick<
          Bond,
          | "countryId"
          | "issuerType"
          | "matured"
          | "defaulted"
          | "totalIssued"
          | "restructureHaircutPercent"
        >
      >({
        countryId: 1,
        // The outstanding helper re-checks these query-filtered fields, so
        // they must be projected: a doc arriving without `issuerType` reads
        // as non-sovereign and contributes 0.
        issuerType: 1,
        matured: 1,
        defaulted: 1,
        totalIssued: 1,
        restructureHaircutPercent: 1,
      })
      .toArray(),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
  ]);
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;

  const outstandingByCountry = new Map<string, number>();
  for (const bond of bonds) {
    if (!bond.countryId) continue;
    const key = String(bond.countryId);
    outstandingByCountry.set(
      key,
      (outstandingByCountry.get(key) ?? 0) + sovereignBondOutstanding(bond)
    );
  }

  const byCountry = new Map<string, FiscalRatios>();
  for (const b of budgets) {
    const countryId = b.countryId || (String(b._id) === "federal" ? "US" : String(b._id));
    const gdpForRatio = resolveRatioGdp({ gdp: b.gdp, gdpSmoothed: b.gdpSmoothed });
    const revenue = b.revenue?.total ?? 0;
    const spending = b.spending?.total ?? 0;

    const outstanding = outstandingByCountry.get(countryId) ?? 0;
    const totalDebt = effectiveSovereignDebtPrincipal(outstanding, b.treasuryBalance, {
      treasuryCashLedgerEnabled,
    });
    const debtToGdpRatio = gdpForRatio > 0 ? totalDebt / gdpForRatio : 0;

    const budgetBalance = gdpForRatio > 0 ? ((revenue - spending) / gdpForRatio) * 100 : 0;
    const structuralDeficitPctGdp =
      gdpForRatio > 0 ? (Math.max(0, spending - revenue) / gdpForRatio) * 100 : 0;

    byCountry.set(countryId, {
      debtToGdp: clampRange(debtToGdpRatio * 100, 0, 300),
      budgetBalance: clampRange(budgetBalance, -100, 100),
      schuldenbremseHeadroom: clampRange(0.35 - structuralDeficitPctGdp, -1, 1),
    });
  }
  return byCountry;
}

/** Each region's own balance and debt ratios, keyed by region id. */
export async function regionalFiscalRatiosProvider(
  db: Db,
  stateBudgets?: PreloadedMetricInput<FiscalStateBudgets>
): Promise<Map<string, RegionalFiscalRatios>> {
  const budgets = await (stateBudgets ??
    stateBudgetsCollection(db)
      .find({})
      .project<FiscalStateBudgets[number]>({ surplus: 1, stateGdp: 1, "financing.principal": 1 })
      .toArray());
  const byRegion = new Map<string, RegionalFiscalRatios>();
  for (const b of budgets) {
    const ratios = regionalFiscalRatios(b);
    if (ratios) byRegion.set(String(b._id), ratios);
  }
  return byRegion;
}

/**
 * Organizations whose membership confers an *economic* bloc (common market /
 * four freedoms) - members trade more freely with each other → higher
 * `tradeGrowth`. Extend as economic unions are added. (NATO/UN are not economic.)
 */
const ECONOMIC_BLOC_ORG_IDS = new Set<string>(["EU"]);

/**
 * The trade and wage nodes share national tax rates, relative currency strength,
 * treaty and bloc membership, and inflation from the last fiscal close. Lagged
 * inflation keeps the wage and inflation feedback loop on separate turns.
 */
export interface FiscalTradeInputs {
  tariff: number; // %
  /** Average active bilateral/sector tariff rate (%) from the tariffs collection, if any. */
  bilateralTariffAvg?: number;
  foreignCorporateTax: number; // %
  forexStrength: number; // rate/baseRate − 1 (>0 = weaker = more export-competitive)
  ftaPartnerCount: number;
  blocMember: boolean;
  inflationRate: number; // % - lagged (last fiscalYear's persisted economicFactors.inflationRate)
  /** Consumer price level index (1.0 = baseline) from economicFactors.householdPriceIndex. */
  householdPriceIndex?: number;
  /** Observed annualized trade volume growth (%) from recent tradeFlowSnapshots. */
  observedTradeGrowthPct?: number;
  /** Consumer expected annual CPI (%), when consumer expectations mode is active. */
  expectedInflation?: number;
  /** Central bank target inflation (%) for expectations deviation checks. */
  targetInflation?: number;
  /** True when gameConfig.consumerInflationExpectationsEnabled is active. */
  consumerExpectationsEnabled?: boolean;
}

export async function fiscalTradeInputsProvider(
  db: Db,
  preloaded?: {
    federalBudgets?: PreloadedMetricInput<TradeBudgets>;
    exchangeRates?: PreloadedMetricInput<TradeRates>;
    gameConfig?: PreloadedMetricInput<Pick<
      GameConfig,
      "consumerInflationExpectationsEnabled"
    > | null>;
    gameState?: PreloadedMetricInput<Pick<GameState, "currentYear"> | null>;
  }
): Promise<Map<string, FiscalTradeInputs>> {
  const [budgets, exRates, ftaPairs, memberships, gc, gs, activeTariffs, recentFlows] =
    await Promise.all([
      preloaded?.federalBudgets ??
        federalBudgetCollection(db)
          .find({})
          .project<TradeBudgets[number]>({
            countryId: 1,
            taxRates: 1,
            "economicFactors.inflationRate": 1,
            "economicFactors.expectedInflation": 1,
            "economicFactors.householdPriceIndex": 1,
          })
          .toArray(),
      preloaded?.exchangeRates ??
        exchangeRatesCollection(db)
          .find({})
          .project<TradeRates[number]>({
            countryId: 1,
            rate: 1,
            baseRate: 1,
          })
          .toArray(),
      loadActiveFtaPairs(db), // enacted org `free_trade_agreement` legislation (SSOT)
      organizationMembershipsCollection(db)
        .find({})
        .project<Pick<OrganizationMembership, "_id" | "countryId" | "organizationId">>({
          countryId: 1,
          organizationId: 1,
        })
        .toArray(),
      preloaded?.gameConfig ?? Promise.resolve(null),
      preloaded?.gameState ?? Promise.resolve(null),
      tariffsCollection(db)
        .find({ rate: { $gt: 0 } })
        .project<{ countryId: CountryId; rate: number }>({ countryId: 1, rate: 1 })
        .toArray()
        .catch(() => [] as Array<{ countryId: CountryId; rate: number }>),
      tradeFlowSnapshotsCollection(db)
        .find({})
        .project<{
          turn: number;
          national?: Record<string, { exports?: number; imports?: number }>;
        }>({ turn: 1, national: 1 })
        .sort({ turn: -1 })
        .limit(12)
        .toArray()
        .catch(
          () =>
            [] as Array<{
              turn: number;
              national?: Record<string, { exports?: number; imports?: number }>;
            }>
        ),
    ]);

  // Average active bilateral/sector tariff rate per importing country.
  const tariffSums = new Map<string, { sum: number; count: number }>();
  for (const t of activeTariffs) {
    if (typeof t.rate !== "number" || !Number.isFinite(t.rate) || t.rate <= 0) continue;
    const entry = tariffSums.get(String(t.countryId)) ?? { sum: 0, count: 0 };
    entry.sum += t.rate;
    entry.count += 1;
    tariffSums.set(String(t.countryId), entry);
  }

  // Observed annualized trade-volume growth smoothed across recent snapshots
  // (up to 12 turns / 1 quarter) so a 1-turn blip is not multiplied 48x into the ceiling.
  const observedTradeGrowthByCountry = new Map<string, number>();
  if (recentFlows.length >= 2) {
    const windowSize = recentFlows.length >= 6 ? 3 : 1;
    const recentSlice = recentFlows.slice(0, windowSize);
    const priorSlice = recentFlows.slice(recentFlows.length - windowSize);
    const recentAvgTurn = recentSlice.reduce((s, r) => s + r.turn, 0) / recentSlice.length;
    const priorAvgTurn = priorSlice.reduce((s, r) => s + r.turn, 0) / priorSlice.length;
    const turnDelta = recentAvgTurn - priorAvgTurn;
    const latestNational = recentFlows[0]?.national;
    if (turnDelta > 0 && latestNational) {
      for (const cid of Object.keys(latestNational)) {
        const curVols = recentSlice
          .map((r) => {
            const c = r.national?.[cid];
            return c ? (c.exports ?? 0) + (c.imports ?? 0) : null;
          })
          .filter((v): v is number => v !== null);
        const prevVols = priorSlice
          .map((r) => {
            const c = r.national?.[cid];
            return c ? (c.exports ?? 0) + (c.imports ?? 0) : null;
          })
          .filter((v): v is number => v !== null);
        if (curVols.length === 0 || prevVols.length === 0) continue;
        const curVol = curVols.reduce((a, b) => a + b, 0) / curVols.length;
        const prevVol = prevVols.reduce((a, b) => a + b, 0) / prevVols.length;
        if (prevVol > 0 && curVol >= 0) {
          const rawAnnualPct = ((curVol - prevVol) / prevVol) * (TURNS_PER_YEAR / turnDelta) * 100;
          if (Number.isFinite(rawAnnualPct)) {
            observedTradeGrowthByCountry.set(cid, Math.max(-15, Math.min(15, rawAnnualPct)));
          }
        }
      }
    }
  }

  // FTA partner count per country (each pair key is "A|B").
  const ftaCount = new Map<string, number>();
  for (const key of ftaPairs) {
    for (const c of key.split("|")) ftaCount.set(c, (ftaCount.get(c) ?? 0) + 1);
  }

  // Economic-bloc membership.
  const bloc = new Set<string>();
  for (const m of memberships) {
    if (ECONOMIC_BLOC_ORG_IDS.has(String(m.organizationId))) bloc.add(String(m.countryId));
  }

  // Currency weakness (export competitiveness).
  const forex = new Map<string, number>();
  for (const e of exRates) {
    const id = e.countryId || String(e._id);
    if (typeof e.rate === "number" && typeof e.baseRate === "number" && e.baseRate > 0) {
      forex.set(id, e.rate / e.baseRate - 1);
    }
  }

  const expectationsOn = gc?.consumerInflationExpectationsEnabled === true;
  const currentYear = gs?.currentYear;
  const byCountry = new Map<string, FiscalTradeInputs>();
  for (const b of budgets) {
    const countryId = b.countryId || (String(b._id) === "federal" ? "US" : String(b._id));
    const inflationRate = b.economicFactors?.inflationRate ?? 2;
    const expectedInflation = b.economicFactors?.expectedInflation ?? inflationRate;
    const targetInflation = getInflationTarget(countryId as CountryId, currentYear);
    const rawHpi = (b.economicFactors as { householdPriceIndex?: number } | undefined)
      ?.householdPriceIndex;
    const bilateral = tariffSums.get(countryId);
    const observedTrade = observedTradeGrowthByCountry.get(countryId);
    byCountry.set(countryId, {
      tariff: b.taxRates?.tariffs ?? 0,
      ...(bilateral && bilateral.count > 0
        ? { bilateralTariffAvg: bilateral.sum / bilateral.count }
        : {}),
      foreignCorporateTax: b.taxRates?.foreignCorporateTax ?? 0,
      forexStrength: forex.get(countryId) ?? 0,
      ftaPartnerCount: ftaCount.get(countryId) ?? 0,
      blocMember: bloc.has(countryId),
      inflationRate,
      ...(typeof rawHpi === "number" && Number.isFinite(rawHpi) && rawHpi > 0
        ? { householdPriceIndex: rawHpi }
        : {}),
      ...(observedTrade !== undefined ? { observedTradeGrowthPct: observedTrade } : {}),
      ...(expectationsOn
        ? {
            expectedInflation,
            targetInflation,
            consumerExpectationsEnabled: true,
          }
        : {}),
    });
  }
  return byCountry;
}

/**
 * War damage per country, for the infrastructure nodes.
 *
 * One small read of the live conflicts per turn, shaped by the pure
 * `warDamageByCountry`. Countries at peace, nearly all of them nearly always,
 * are simply absent from the map and the consuming nodes fall through to zero.
 */
export async function warDamageProvider(db: Db): Promise<Map<string, WarDamage>> {
  const conflicts = await conflictsCollection(db)
    .find({ status: { $ne: "resolved" } })
    .project<
      Pick<ConflictDoc, "status" | "hostCountry" | "hostEntities" | "control" | "controlStart">
    >({ status: 1, hostCountry: 1, hostEntities: 1, control: 1, controlStart: 1 })
    .toArray();
  return warDamageByCountry(conflicts);
}
