/**
 * Re-runs the fundamental share-price formula AFTER processBondTurn has updated
 * bond marketPrices, settled matured bonds, and credited/debited corp
 * liquidCapital for coupon flows. Overwrites the placeholder share price
 * written by processCorporationTurn so the persisted price reflects
 * post-bond-turn state and eliminates the one-turn lag for bond cash flows.
 *
 * Called from the turn phase registry as a sequential phase between bondTurn
 * and the later end-of-turn wealth/portfolio snapshots. Splitting the bond
 * batch into bondTurn + recompute ensures every downstream snapshot consumer
 * sees the post-recompute price.
 */
import {
  decodeBondSnapshots,
  decodeCorporationSnapshots,
  decodeSectorSnapshots,
} from "@/lib/db/sectorSnapshot";
import { formalizedSubsidiaryCountByParentId } from "@/lib/corporations/subsidiaries/helpers";
import { ObjectId, type Db, type AnyBulkWriteOperation, type Document } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Bond, CentralBank, CorporateSector, CorporationHistory } from "@/lib/db/types";
import {
  getSectorRiskPremium,
  STOCK_SPLIT_PRICE_SMOOTHING_TURNS,
} from "@/lib/constants/corporations";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { getCountryConfig } from "@/lib/constants/countries";
import {
  annualizedTrailingGrowthRate,
  computeSharePrices,
  quarterlyReportFactor,
  type SharePriceInput,
} from "../../corporations/sharePriceFormula";
import type { SharePriceParts } from "@/lib/corporations/rules/lastTurnMoves";
import { indexFundOwnershipFraction } from "@/lib/corporations/indexOwnership";
import {
  corporateLoanDebtAnchorByCorpId,
  HONEST_LOANS_STAGE,
  loadCorporateLoanDebtRows,
  valuationCashAnchor,
} from "@/lib/corporations/honestBalanceSheets";
import { normalizedEarningsFromHistory } from "./earningsRollingAverage";
import { applyEquityMethodEarnings } from "./equityMethodEarnings";
import {
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  withAuthoredEraRates,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getGameStateCore } from "@/lib/gameState";
import { createTechAssetValuation } from "@/lib/corporations/techAssetValue";
import { corporateCashArrearsAnchor, isCorporateIssuerBond } from "@/lib/bonds/corporateCredit";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { sumConstructionInProgressAnchor } from "@/lib/corporations/sectorProfitBasis";
import { ceoOwnershipFraction } from "@/lib/corporations/ceoOwnership";
import { bankEquity } from "@/lib/banking/rules/balanceSheet";
import { bankNpvFromPerTurnIncome } from "@/lib/banking/valuation";
import { bankIncomeIncludingUnbookedSovereignAssets } from "@/lib/banking/rules/sovereignClaims";
import {
  applyPriceMultipliers,
  loadPriceMultiplierContext,
  type PriceMultiplierOperation,
} from "@/lib/corporations/applyPriceMultipliers";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { partitionBulkOpsById } from "./partitionedBulkWrite";
import { buildPrimeRateByCountry } from "@/lib/centralBank/helpers";
import {
  buildBondAndImfPortfolioAnchorByCorpId,
  buildCrossCorpStockHoldingsByHolderCorpId,
  buildImfPrincipalAnchorByLenderCorpId,
} from "@/lib/corporations/portfolioAnchorValuation";
import { excludePendingFederationFirms } from "@/lib/world/succession/rules/pendingFirmActivity";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { chunkPlan } from "./resume/rules";

export interface RecomputeSharePricesResult {
  corpsRepriced: number;
  corpsSkipped: number;
}

export interface RecomputeSharePricesOptions {
  /**
   * Quarter-hour market tick between turns (src/lib/turn/subhour/marketTick.ts).
   * Re-prices from what moves inside the hour (cash, bonds, FX, rates, index
   * ownership) against the last completed turn's history row, with the same
   * smoothing prior that turn used, so repeated ticks never compound the
   * smoothing and the next turn's price chain is unchanged. Writes only the
   * live corporation price, never corporationHistory, and only when no other
   * writer moved fundamentalSharePrice since it was read.
   */
  intraHour?: boolean;
  applyMultipliers?: boolean;
}

// Last-resort cost-of-capital input when a corp's countryId has no
// CountryConfig entry so one unknown country cannot abort the phase.
const FALLBACK_PRIME_RATE_PERCENT = 5;

// How many prior corporationHistory turns feed the plants trailing-growth
// estimator. 3 matches the earnings rolling-average window
// (FUNDAMENTAL_ROLLING_AVG_TURNS): the premium reacts to the same recent
// past the earnings component prices. One query, no per-corp reads.
const TRAILING_GROWTH_WINDOW_TURNS = 3;
const SHARE_PRICE_WRITE_BATCH_SIZE = 1000;
const SHARE_PRICE_WRITE_LANES = 12;

/**
 * Bulk re-price every corporation using fresh post-bondTurn state.
 *
 * Skips a corporation when its same-turn `corporationHistory` snapshot is missing
 * (e.g., the corp turn errored for that corp, or the snapshot writer hasn't run).
 * In that case the fundamental price stays at its corporation-turn value.
 */
type ProjectedSharePriceSector = Pick<
  CorporateSector,
  | "corporationId"
  | "countryId"
  | "sectorType"
  | "revenue"
  | "currentGrowthRate"
  | "growthRate"
  | "constructionInProgressAnchor"
>;

async function loadSharePriceRecomputeLookups(
  database: Db,
  gameState: Promise<Awaited<ReturnType<typeof getGameStateCore>>>
) {
  const configRead = gameConfigCollection(database).findOne(
    { _id: "default" },
    { projection: { fundedValuationStage: 1, honestBalanceSheetsStage: 1, marketSystemMode: 1 } }
  );
  const honestBalanceSheetsStageRead = configRead.then((config) => {
    const stage = config?.honestBalanceSheetsStage;
    return typeof stage === "number" ? stage : 0;
  });
  const [valuationRows, cfg, honestBalanceSheetsStage, corporateLoanRows] = await Promise.all([
    Promise.all([
      corporationsCollection(database)
        .find<Buffer>(
          {},
          {
            raw: true,
            batchSize: 4_000,
            projection: {
              countryId: 1,
              countryOwnerId: 1,
              headquartersState: 1,
              federationPendingHeadquartersId: 1,
              type: 1,
              secondaryType: 1,
              liquidCurrencyCode: 1,
              liquidCapital: 1,
              operatingReserveBalance: 1,
              sharePrice: 1,
              fundamentalSharePrice: 1,
              totalShares: 1,
              isPrivate: 1,
              lastShareStructureTurn: 1,
              ceoType: 1,
              ceoId: 1,
              shareholders: 1,
              subsidiaryFormalizedAtTurn: 1,
              superShareMultiplier: 1,
              publicFloat: 1,
              priceMultiplierRevision: 1,
              orderFlowMultiplier: 1,
              orderFlowWindowBuyValue: 1,
              orderFlowWindowSellValue: 1,
              ceoOusterPricePenalty: 1,
              pendingShareIssuance: 1,
              pendingIpoShares: 1,
              earningsHistory: 1,
              quarterlyReports: 1,
              unlockedTechNodeIds: 1,
              techDecadeLane: 1,
              bankCharter: 1,
              imfBailoutActive: 1,
              imfBailoutImfCorporationId: 1,
              imfFacilityPrincipalOutstanding: 1,
              "producerPayables.claims": 1,
              operatingCashArrearsByCurrency: 1,
              federalTaxArrearsAnchorByCountry: 1,
            },
          }
        )
        .toArray()
        .then(decodeCorporationSnapshots),
      corporateSectorsCollection(database)
        .find<Buffer>(
          {},
          {
            raw: true,
            batchSize: 20_000,
            projection: {
              corporationId: 1,
              countryId: 1,
              sectorType: 1,
              revenue: 1,
              currentGrowthRate: 1,
              growthRate: 1,
              constructionInProgressAnchor: 1,
            },
          }
        )
        .toArray()
        .then(decodeSectorSnapshots),
      bondsCollection(database)
        .find<Buffer>(
          { matured: false },
          {
            raw: true,
            batchSize: 8_000,
            projection: {
              issuerType: 1,
              corporationId: 1,
              countryId: 1,
              currencyCode: 1,
              defaulted: 1,
              totalIssued: 1,
              marketPrice: 1,
              "holders.corporationId": 1,
              "holders.units": 1,
            },
          }
        )
        .toArray()
        .then(decodeBondSnapshots),
      centralBanksCollection(database)
        .find(
          {},
          { projection: { countryId: 1, memberCountryIds: 1, primeRate: 1, primeRateSmoothed: 1 } }
        )
        .toArray(),
      exchangeRatesCollection(database)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
    ]),
    configRead,
    honestBalanceSheetsStageRead,
    honestBalanceSheetsStageRead.then((stage) =>
      stage >= HONEST_LOANS_STAGE ? loadCorporateLoanDebtRows(database) : []
    ),
  ]);

  const [rawCorporations, allSectors, activeBonds, centralBanks, exchangeRateDocs] = valuationRows;

  const { firms: corporations, facilities: sectors } = excludePendingFederationFirms(
    rawCorporations,
    allSectors
  );
  const corpById = new Map(corporations.map((c) => [c._id.toString(), c]));
  const sectorsByCorp = new Map<string, ProjectedSharePriceSector[]>();
  for (const sector of sectors) {
    const cid = sector.corporationId.toString();
    const list = sectorsByCorp.get(cid);
    if (list) list.push(sector);
    else sectorsByCorp.set(cid, [sector]);
  }

  const exchangeRatesByCurrency = new Map<CurrencyCode, number>(
    exchangeRateDocs.map((r) => [r.currencyCode as CurrencyCode, r.rate])
  );
  const worldPreset = resolvePresetIdFromGameState(await gameState);
  withAuthoredEraRates(exchangeRatesByCurrency, worldPreset);

  const bondsByCorpId = new Map<string, Bond[]>();
  const bondsHeldByCorpId = new Map<string, { bond: Bond; units: number }[]>();
  for (const b of activeBonds) {
    if (isCorporateIssuerBond(b)) {
      const cid = b.corporationId.toString();
      const list = bondsByCorpId.get(cid);
      if (list) list.push(b);
      else bondsByCorpId.set(cid, [b]);
    }
    for (const h of b.holders ?? []) {
      const holderCorpId = h.corporationId?.toString();
      if (!holderCorpId) continue;
      const held = bondsHeldByCorpId.get(holderCorpId);
      if (held) held.push({ bond: b, units: h.units });
      else bondsHeldByCorpId.set(holderCorpId, [{ bond: b, units: h.units }]);
    }
  }

  const issuedBondDebtByCorpId = new Map<string, number>();
  for (const [corpId, bonds] of bondsByCorpId) {
    const issuer = corpById.get(corpId);
    if (issuer?.countryOwnerId) continue;
    let totalAnchor = 0;
    for (const b of bonds) {
      if (b.defaulted) continue;
      const bondCcy = (b.currencyCode ??
        (b.countryId && b.countryId in COUNTRY_CURRENCY_MAP
          ? COUNTRY_CURRENCY_MAP[b.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
          : undefined)) as CurrencyCode | undefined;
      const bondFxRate = bondCcy ? (exchangeRatesByCurrency.get(bondCcy) ?? 1) : 1;
      totalAnchor += corpCapitalToAnchor(b.totalIssued, bondCcy, bondFxRate);
    }
    if (totalAnchor > 0) issuedBondDebtByCorpId.set(corpId, totalAnchor);
  }

  const imfPrincipalAnchorByLenderCorpId = buildImfPrincipalAnchorByLenderCorpId(
    corporations,
    exchangeRatesByCurrency
  );
  const bondAndImfPortfolioAnchorByCorpId = buildBondAndImfPortfolioAnchorByCorpId(
    bondsHeldByCorpId,
    imfPrincipalAnchorByLenderCorpId,
    exchangeRatesByCurrency
  );
  const crossCorpStockHoldingsByHolderCorpId =
    buildCrossCorpStockHoldingsByHolderCorpId(corporations);

  const primeRateByCountry = buildPrimeRateByCountry(centralBanks);
  const primeRateSmoothedByCountry = buildPrimeRateByCountry(
    centralBanks.map((b) => ({
      ...b,
      primeRate:
        typeof (b as CentralBank).primeRateSmoothed === "number" &&
        Number.isFinite((b as CentralBank).primeRateSmoothed)
          ? ((b as CentralBank).primeRateSmoothed as number)
          : b.primeRate,
    }))
  );

  const fundedValuationStage =
    typeof cfg?.fundedValuationStage === "number" ? cfg.fundedValuationStage : 0;
  const corporateLoanDebtByCorpId = corporateLoanDebtAnchorByCorpId(
    corporateLoanRows,
    exchangeRatesByCurrency
  );

  return {
    rawCorporations,
    corporations,
    sectors,
    sectorsByCorp,
    exchangeRatesByCurrency,
    issuedBondDebtByCorpId,
    corporateLoanDebtByCorpId,
    bondAndImfPortfolioAnchorByCorpId,
    crossCorpStockHoldingsByHolderCorpId,
    primeRateByCountry,
    primeRateSmoothedByCountry,
    honestBalanceSheetsStage,
    fundedValuationStage,
    marketMode: await getMarketSystemMode(cfg),
  };
}

export async function recomputeSharePricesAfterBondTurn(
  turn: number,
  db?: Db,
  options?: RecomputeSharePricesOptions & {
    onLoadedSectors?: (sectors: ProjectedSharePriceSector[]) => void;
  }
): Promise<RecomputeSharePricesResult> {
  const intraHour = options?.intraHour === true;
  const database = db ?? (await getDb());
  const gameStateRead = getGameStateCore(database);
  const lookupsRead = loadSharePriceRecomputeLookups(database, gameStateRead);
  const multiplierContextRead = options?.applyMultipliers
    ? loadPriceMultiplierContext(database)
    : Promise.resolve(undefined);

  const historiesRead = corporationHistoryCollection(database)
    .find(
      { turn: { $gte: turn - TRAILING_GROWTH_WINDOW_TURNS, $lte: turn } },
      { batchSize: 20_000 }
    )
    .project<
      Pick<
        CorporationHistory,
        | "corporationId"
        | "turn"
        | "currencyCode"
        | "sharePrice"
        | "sharePriceParts"
        | "marketCap"
        | "sectorNPV"
        | "realOutputAnchor"
        | "perTurnBondCouponIncome"
        | "perTurnBondDragOnNetIncome"
        | "cashSnapshotAt"
      >
    >({
      corporationId: 1,
      turn: 1,
      currencyCode: 1,
      sharePrice: 1,
      sharePriceParts: 1,
      marketCap: 1,
      sectorNPV: 1,
      realOutputAnchor: 1,
      perTurnBondCouponIncome: 1,
      perTurnBondDragOnNetIncome: 1,
      cashSnapshotAt: 1,
    })
    .toArray();
  const [gameState, lookups, historyRows, multiplierContext] = await Promise.all([
    gameStateRead,
    lookupsRead,
    historiesRead,
    multiplierContextRead,
  ]);
  const marketMode = lookups.marketMode;
  options?.onLoadedSectors?.(lookups.sectors);
  if (lookups.rawCorporations.length === 0) return { corpsRepriced: 0, corpsSkipped: 0 };

  const currentYear = gameState?.currentYear;
  const plantsEnabled = marketAtLeast(marketMode, "plants");
  const realGrowth = lookups.fundedValuationStage >= 1;
  const histByCorpId = new Map<string, (typeof historyRows)[number]>();
  const priorsByCorpId = new Map<
    string,
    { turn: number; sharePrice: number; sectorNPV?: number; realOutputAnchor?: number }[]
  >();
  for (const h of historyRows) {
    const key = h.corporationId.toString();
    if (h.turn === turn) {
      histByCorpId.set(key, h);
      continue;
    }
    if (h.turn >= turn) continue;
    const list = priorsByCorpId.get(key);
    if (list) list.push(h);
    else priorsByCorpId.set(key, [h]);
  }
  for (const list of priorsByCorpId.values()) list.sort((a, b) => a.turn - b.turn);
  const prevPriceByCorpId = new Map<string, number>();
  for (const [key, list] of priorsByCorpId) {
    const prior = list[list.length - 1];
    if (prior.turn === turn - 1) prevPriceByCorpId.set(key, prior.sharePrice);
  }

  // Equity-adjusted earnings: corp.earningsHistory was already updated this turn
  // by processCorporationTurn. buildCorporationLookups was just called so corp
  // documents reflect the post-corp-turn state.
  const baseEarningsMap = new Map<string, number>();
  const totalSharesById = new Map<string, number>();
  const corpById = new Map<string, (typeof lookups.corporations)[number]>();
  for (const corp of lookups.corporations) {
    const id = corp._id.toString();
    corpById.set(id, corp);
    const charter = corp.bankCharter?.status === "active" ? corp.bankCharter : null;
    const bankIncomeAnchor = charter
      ? bankIncomeIncludingUnbookedSovereignAssets(charter) /
        (lookups.exchangeRatesByCurrency.get(charter.currency) ?? 1)
      : 0;
    baseEarningsMap.set(
      id,
      normalizedEarningsFromHistory(corp.earningsHistory ?? []) + bankIncomeAnchor * TURNS_PER_YEAR
    );
    totalSharesById.set(id, corp.totalShares ?? 10_000_000);
  }
  const adjustedEarningsMap = applyEquityMethodEarnings(
    baseEarningsMap,
    lookups.crossCorpStockHoldingsByHolderCorpId,
    totalSharesById
  );

  const subsidiaryCountByParentId = formalizedSubsidiaryCountByParentId(lookups.corporations);
  const techValue = createTechAssetValuation(currentYear);
  const inputs: SharePriceInput[] = [];
  const corpCurrencyById = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
  let skipped = 0;
  for (const corp of lookups.corporations) {
    const id = corp._id.toString();
    const hist = histByCorpId.get(id);
    if (!hist) {
      // Snapshot not present. Leave the placeholder price untouched.
      skipped++;
      continue;
    }

    // Normalize live cash to anchor units. It includes the bond coupon moves.
    const homeCurrency = resolveCorpLiquidCurrencyCode(corp);
    const fxRate = fxRateForCorpFromMap(corp, lookups.exchangeRatesByCurrency);
    corpCurrencyById.set(id, { code: homeCurrency, rate: fxRate });
    const liquidCapitalAnchor = corpCapitalToAnchor(
      corp.liquidCapital + Math.max(0, corp.operatingReserveBalance ?? 0),
      homeCurrency,
      fxRate
    );

    const activeBankCharter = corp.bankCharter?.status === "active" ? corp.bankCharter : null;
    const bankFxRate = activeBankCharter
      ? (lookups.exchangeRatesByCurrency.get(activeBankCharter.currency) ?? 1)
      : 1;
    const bankEquityAnchor = activeBankCharter
      ? corpCapitalToAnchor(bankEquity(activeBankCharter), activeBankCharter.currency, bankFxRate)
      : 0;
    const bankNpvAnchor = activeBankCharter
      ? bankNpvFromPerTurnIncome(
          bankIncomeIncludingUnbookedSovereignAssets(activeBankCharter) / bankFxRate
        )
      : 0;

    // Revenue-weighted sector growth rate from current sector state. Ratio is
    // currency-neutral since all sector revenues for a given corp share a home
    // currency. Under plants, `currentGrowthRate` is the CEO's growth slider
    // and no longer buys capacity, so it would pay a permanent unearned premium;
    // instead estimate g from trailing sector-NPV growth (annualized, floored
    // at 0, capped at costOfCapital - buffer by the terminal-value formula).
    const sectors = lookups.sectorsByCorp.get(id) ?? [];
    let growthNumer = 0;
    let growthDenom = 0;
    for (const sector of sectors) {
      const rev = typeof sector.revenue === "number" ? sector.revenue : 0;
      const gr = sector.currentGrowthRate ?? sector.growthRate ?? 0;
      growthNumer += (gr / 100) * rev;
      growthDenom += rev;
    }
    const growthSeries = realGrowth ? "realOutputAnchor" : "sectorNPV";
    const currentGrowthBasis = hist[growthSeries];
    const sectorGrowthRate = plantsEnabled
      ? annualizedTrailingGrowthRate(
          typeof currentGrowthBasis === "number" ? currentGrowthBasis : 0,
          (priorsByCorpId.get(id) ?? []).map((p) => ({
            turn: p.turn,
            sectorNpv: p[growthSeries] ?? 0,
          })),
          turn,
          TURNS_PER_YEAR
        )
      : growthDenom > 0
        ? growthNumer / growthDenom
        : 0;

    // Capitalized build spend is stored in anchor units.
    const constructionInProgressAnchor = sumConstructionInProgressAnchor(sectors);

    // An unrecognized country falls back to the default rate so other firms can still reprice.
    let countryPrimeRate = getCountryConfig(corp.countryId)?.centralBank.defaultPrimeRate;
    if (countryPrimeRate === undefined) {
      console.warn(
        `[recomputeSharePrices] unrecognized countryId "${corp.countryId}" on corp ${id}. falling back to ${FALLBACK_PRIME_RATE_PERCENT}% prime rate`
      );
      countryPrimeRate = FALLBACK_PRIME_RATE_PERCENT;
    }
    // Discount by the SMOOTHED prime rate (EMA, fomcMeetingTurn): with hourly
    // turns an active FOMC moves spot +-0.75pp every few turns, and instant
    // full transmission whipsawed every corp's earnings component with it.
    // Spot remains the basis everywhere money actually reprices immediately
    // (loans, coupons, growth costs).
    const corpPrimeRate =
      (lookups.primeRateSmoothedByCountry.get(corp.countryId) ??
        lookups.primeRateByCountry.get(corp.countryId) ??
        countryPrimeRate) / 100;
    const riskPremium = getSectorRiskPremium(corp.type);

    // hist.sectorNPV is stored in local currency (converted by marketCapSnapshot);
    // normalize to ₳ to match the formula's anchor space.
    const sectorNPVAnchor =
      corpCapitalToAnchor(hist.sectorNPV ?? 0, homeCurrency, fxRate) + bankNpvAnchor;

    inputs.push({
      corpId: id,
      // Issuance already scales the per-share price when new shares are created.
      // Cash that subsequently arrives is a real retained asset and belongs in
      // tangible book; subtracting it again double-counts dilution.
      liquidCapitalAnchor: valuationCashAnchor(
        liquidCapitalAnchor,
        lookups.honestBalanceSheetsStage ?? 0
      ),
      bankEquityAnchor,
      sectorNPVAnchor,
      issuedBondDebt:
        (lookups.issuedBondDebtByCorpId.get(id) ?? 0) +
        (lookups.corporateLoanDebtByCorpId?.get(id) ?? 0) +
        corporateCashArrearsAnchor({
          producerPayables: corp.producerPayables?.claims,
          operatingByCurrency: corp.operatingCashArrearsByCurrency,
          federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
          fxByCurrency: lookups.exchangeRatesByCurrency,
        }),
      heldShares: lookups.crossCorpStockHoldingsByHolderCorpId.get(id),
      bondHoldingsAnchor: lookups.bondAndImfPortfolioAnchorByCorpId.get(id) ?? 0,
      normalizedEarningsAnchor: adjustedEarningsMap.get(id) ?? 0,
      // Annualised bond-coupon income. hist value is per-turn local currency;
      // anchor-normalize (formula space is ₳) then annualize.
      bondCouponEarningsAnchor:
        Math.max(0, corpCapitalToAnchor(hist.perTurnBondCouponIncome ?? 0, homeCurrency, fxRate)) *
        TURNS_PER_YEAR,
      // Issuer-side interest, same units and normalization: nets against
      // coupons in the formula so leveraged operators are not priced as bond
      // funds (see sharePriceFormula reliance block).
      bondInterestExpenseAnchor:
        Math.max(
          0,
          corpCapitalToAnchor(hist.perTurnBondDragOnNetIncome ?? 0, homeCurrency, fxRate)
        ) * TURNS_PER_YEAR,
      sectorGrowthRate,
      constructionInProgressAnchor,
      costOfCapital: corpPrimeRate + riskPremium,
      totalShares: corp.totalShares ?? 10_000_000,
      ceoOwnershipFraction: ceoOwnershipFraction(corp),
      // Suggestion #62: index-fund ownership earns a bounded price premium.
      indexFundOwnershipFraction: indexFundOwnershipFraction(corp),
      isPrivate: corp.isPrivate ?? false,
      // Smoothing-prior selection:
      //   - In split cooldown: use corp.sharePrice (the post-split-scaled value
      //     written by the consolidate route on the split turn). Using turn-1
      //     history here would be the PRE-SPLIT price, undoing the scaling.
      //   - Outside cooldown: use turn-1 history as the true prior (avoids
      //     double-applying smoothing already baked into corp.sharePrice this turn).
      //   - Intra-hour tick in cooldown: the turn's own persisted price, a
      //     fixed prior, so ticks cannot compound on each other's output.
      previousSharePrice: readCorpEconomicAnchor(
        isInSplitCooldown(corp.lastShareStructureTurn ?? null, turn)
          ? intraHour
            ? (hist.sharePrice ?? corp.sharePrice ?? 0.1)
            : (corp.sharePrice ?? 0.1)
          : (prevPriceByCorpId.get(id) ?? corp.sharePrice ?? 0.1),
        homeCurrency,
        fxRate
      ),
      imfBailoutActive: corp.imfBailoutActive === true,
      lastShareStructureTurn: corp.lastShareStructureTurn ?? null,
      subsidiaryCount: subsidiaryCountByParentId.get(id) ?? 0,
      techAssetValueAnchor: techValue(corp),
      quarterlyReportFactor: quarterlyReportFactor(corp.quarterlyReports),
    });
  }

  const partsByCorpId = intraHour ? undefined : new Map<string, SharePriceParts>();
  const newPrices = computeSharePrices(inputs, turn, partsByCorpId);

  // Store the local-currency fundamental in the live row and the same-turn
  // history. Only the live share price includes the multipliers.
  const corpOps = new Map<string, PriceMultiplierOperation>();
  const fundamentalPrices = new Map<string, number>();
  const histOps: AnyBulkWriteOperation<CorporationHistory>[] = [];
  const now = new Date();
  for (const input of inputs) {
    const oid = new ObjectId(input.corpId);
    const anchorPrice = newPrices.get(input.corpId);
    if (anchorPrice == null) continue;
    const corp = corpById.get(input.corpId);
    const cachedCurrency = corpCurrencyById.get(input.corpId);
    const code = cachedCurrency?.code;
    const rate = cachedCurrency?.rate ?? 1;
    const localPrice = writeCorpEconomicLocal(anchorPrice, code, rate);
    fundamentalPrices.set(input.corpId, localPrice);
    corpOps.set(input.corpId, {
      updateOne: {
        // An IPO, share issue or vote effect may write fundamentalSharePrice
        // between this pass's read and its write, between turns and during a
        // turn alike. Its write wins; this pass skips that corp until the next.
        filter: { _id: oid, fundamentalSharePrice: corp?.fundamentalSharePrice },
        update: {
          $set: { sharePrice: localPrice, fundamentalSharePrice: localPrice, updatedAt: now },
        },
      },
    });
    if (intraHour) continue;
    const hist = histByCorpId.get(input.corpId);
    const cashSnapshot =
      corp && hist?.currencyCode === corp.liquidCurrencyCode && !hist?.cashSnapshotAt
        ? { liquidCapital: corp.liquidCapital, cashSnapshotAt: now }
        : {};
    const parts = partsByCorpId?.get(input.corpId);
    const nextParts = parts ? localPriceParts(parts, code, rate) : undefined;
    const nextMarketCap = Math.round(localPrice * input.totalShares);
    const hasCashSnapshot = Object.keys(cashSnapshot).length > 0;
    if (
      !hasCashSnapshot &&
      hist?.sharePrice === localPrice &&
      hist?.marketCap === nextMarketCap &&
      sameSharePriceParts(hist?.sharePriceParts, nextParts)
    ) {
      continue;
    }
    histOps.push({
      updateOne: {
        filter: { corporationId: oid, turn },
        update: {
          $set: {
            sharePrice: localPrice,
            ...(nextParts ? { sharePriceParts: nextParts } : {}),
            marketCap: nextMarketCap,
            ...cashSnapshot,
          },
        },
      },
    });
  }

  const standaloneOps: PriceMultiplierOperation[] = [];
  const multiplierOpIds = new Set<string>();
  if (options?.applyMultipliers) {
    const multiplierOps: PriceMultiplierOperation[] = [];
    await applyPriceMultipliers(database, {
      preloadedCorps: lookups.rawCorporations.filter(
        (corp) => corp.fundamentalSharePrice !== undefined
      ),
      preloadedContext: multiplierContext,
      preloadedSectors: lookups.sectors,
      operations: multiplierOps,
      fundamentalPrices,
      currentTurn: turn,
    });
    for (const op of multiplierOps) {
      const id = String(op.updateOne.filter._id);
      multiplierOpIds.add(id);
      if (corpOps.has(id)) corpOps.set(id, op);
      else standaloneOps.push(op);
    }
  }
  let unchangedCorps = 0;
  for (const [id, op] of corpOps) {
    if (multiplierOpIds.has(id)) continue;
    void op;
    const corp = corpById.get(id);
    const nextPrice = fundamentalPrices.get(id);
    if (
      corp &&
      nextPrice !== undefined &&
      corp.sharePrice === nextPrice &&
      corp.fundamentalSharePrice === nextPrice
    ) {
      corpOps.delete(id);
      unchangedCorps++;
    }
  }

  // Keep matched counts for fundamental reprices independent of multiplier-only writes.
  const balancedBatches = <T extends Document>(ops: AnyBulkWriteOperation<T>[]) => {
    const laneCount = Math.min(SHARE_PRICE_WRITE_LANES, Math.max(1, Math.ceil(ops.length / 100)));
    if (laneCount <= 1) return chunkPlan(ops, SHARE_PRICE_WRITE_BATCH_SIZE);
    const groups = partitionBulkOpsById(ops, laneCount);
    if (!groups) return chunkPlan(ops, SHARE_PRICE_WRITE_BATCH_SIZE);
    return groups.flatMap((group) => chunkPlan(group, SHARE_PRICE_WRITE_BATCH_SIZE));
  };
  const corpBatches = [
    ...balancedBatches([...corpOps.values()]).map((ops) => ({
      ops,
      reprices: true,
    })),
    ...balancedBatches(standaloneOps).map((ops) => ({
      ops,
      reprices: false,
    })),
  ];
  const totalCorpOps = corpOps.size + unchangedCorps;
  let corpsRepriced = unchangedCorps;
  const corps = corpBatches.length > 0 ? corporationsCollection(database) : undefined;
  const history = histOps.length > 0 ? corporationHistoryCollection(database) : undefined;
  await Promise.all([
    corps &&
      runInLanes(corpBatches, SHARE_PRICE_WRITE_LANES, async ({ ops, reprices }) => {
        const result = await corps.bulkWrite(ops, { ordered: false });
        if (reprices) corpsRepriced += result.matchedCount;
      }),
    history &&
      runInLanes(balancedBatches(histOps), SHARE_PRICE_WRITE_LANES, async (ops) => {
        await history.bulkWrite(ops, { ordered: false });
      }),
  ]);
  return { corpsRepriced, corpsSkipped: skipped + totalCorpOps - corpsRepriced };
}

export async function recomputeTurnSharePrices(
  turn: number,
  db?: Db
): Promise<RecomputeSharePricesResult> {
  const database = db ?? (await getDb());
  const result = await recomputeSharePricesAfterBondTurn(turn, database, {
    applyMultipliers: true,
  });
  return result;
}

function sameSharePriceParts(
  a: SharePriceParts | undefined,
  b: SharePriceParts | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.cash === b.cash &&
    a.sites === b.sites &&
    a.holdings === b.holdings &&
    a.debt === b.debt &&
    a.earnings === b.earnings &&
    a.growth === b.growth
  );
}

function localPriceParts(
  parts: SharePriceParts,
  code: CurrencyCode | undefined,
  rate: number
): SharePriceParts {
  const local = (value: number) =>
    Math.round(Math.sign(value) * writeCorpEconomicLocal(Math.abs(value), code, rate) * 1e4) / 1e4;
  return {
    cash: local(parts.cash),
    sites: local(parts.sites),
    holdings: local(parts.holdings),
    debt: local(parts.debt),
    earnings: local(parts.earnings),
    growth: local(parts.growth),
    heldShares: local(parts.heldShares ?? 0),
  };
}

/**
 * Returns true when a corp is within the post-structure-change smoothing
 * cooldown window. Mirrors the same check inside computeSharePrices so the
 * recompute pass can select its smoothing prior (corp.sharePrice during
 * cooldown vs turn-1 history outside it).
 */
function isInSplitCooldown(
  lastShareStructureTurn: number | null | undefined,
  currentTurn: number
): boolean {
  if (lastShareStructureTurn == null) return false;
  const elapsed = currentTurn - lastShareStructureTurn;
  return elapsed >= 0 && elapsed <= STOCK_SPLIT_PRICE_SMOOTHING_TURNS;
}
