import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { isDeepStrictEqual } from "node:util";
import { ObjectId, type Db, type Filter, type UpdateFilter, type UpdateOneModel } from "mongodb";
import { aggregateIncomeTaxRate } from "@/lib/budget/rules/incomeTaxTiers";
import {
  treasuryAccrualWithBankCouponReserve,
  treasuryAnchorValuation,
} from "@/lib/budget/rules/treasuryAccrual";
import { substepMarker } from "@/lib/observability/phaseSubsteps";
import {
  publishTreasuryAccrualReceipts,
  type TreasuryAccrualPublication,
} from "@/lib/budget/treasuryAccrualReceipt";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { advanceTaxRatePhaseIn } from "@/lib/budget/taxRatePhaseIn";
import { getDb } from "@/lib/mongodb";
import {
  loadCouponCashWitnessContext,
  loadCouponNppCurrencies,
} from "@/lib/banking/fundedCouponPayeeWitness";
import type { FederalBudget, TreasuryAccrualReceipt } from "@/lib/db/types/budget";

import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { readOpenCouponBounds } from "@/lib/banking/sovereignCouponPrefetch";
import { sovereignDebtTerms } from "@/lib/bonds/sovereignPrincipal";
import {
  SOVEREIGN_COUPON_BOOK_PROJECTION,
  sovereignCouponBooksByCountry,
} from "@/lib/bonds/sovereignCouponBook";
import { sovereignStockAnnualService } from "@/lib/budget/rules/sovereignDebtService";
import { ensureFederalBudgets } from "@/lib/turn/ensureFederalBudget";
import {
  getBankId,
  getCentralBankScope,
  getConfiguredSharedBankMemberCountries,
} from "@/lib/centralBank/helpers";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getRegisteredCountryIdSet } from "@/lib/country/registeredCountries";
import { enforcementTreasuryCostPerTurn } from "@/lib/unions/enforcementCosts";
import {
  planSovereignCouponWaveBudget,
  settleSovereignCouponWave,
} from "@/lib/banking/sovereignCouponBatchPayout";
import {
  prepareBankSovereignClaimPass,
  settleBankSovereignClaims,
} from "@/lib/banking/bankSovereignClaims";
import { bankCouponClaim, bankCouponPlanForCountry } from "@/lib/banking/rules/sovereignClaims";
import {
  type PreparedSovereignCouponSettlement,
  claimIdOfMove,
  loadSovereignCouponReceipts,
  loadSovereignCouponSettlementPrefetch,
  settleableSovereignCouponHolderKeys,
  settleFundedSovereignCoupons,
  sovereignCouponHolderKeys,
} from "@/lib/banking/fundedSovereignCoupons";
import { KeyedQueue, interleaveByKey, runInLanes } from "@/lib/turn/settlementLanes";
import {
  flushSovereignCouponBatchClose,
  loadSovereignCouponPass,
  pruneSovereignCouponClaims,
  type SovereignCouponPassBudget,
} from "@/lib/banking/sovereignCouponPass";
import type { CouponBatchCloseOp } from "@/lib/banking/fundedSovereignCoupons";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { SovereignCouponCorporationQuote } from "@/lib/banking/rules/sovereignCoupons";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { collectFiscalTaxes, measureFiscalScales } from "@/lib/budget/fiscalScaleTurn";
import { disburseActiveStimulusChecksForTurn } from "@/lib/stimulusChecks/disbursement";
import { demandScaleRampActive } from "@/lib/market/producerMarket/rules/demandScaleRamp";
import {
  FISCAL_SCALE_CLAIM_LOAD_LIMIT,
  FISCAL_SCALE_STAGE,
  fiscalScaleClaimLoadBound,
  normalizeFiscalScaleStage,
} from "@/lib/budget/rules/fiscalScale";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { logger } from "@/lib/observability/logger";

/** Concurrent country settlements; a shared payee or pool still orders them. */
const TREASURY_LANES = 12;
/** Bank claims settle against bank escrows and currency insurance funds. */
const bankClaimKey = (bankId: string) => `bankSovereignClaims:${bankId}`;
const bankInsuranceKey = (currencyCode: string) => `bankInsurance:${currencyCode}`;

import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { treasuryProgramEffects } from "@/lib/appropriations/rules/treasuryProgramEffects";
import { fiscalSupply, suppliedSpendingTotal } from "@/lib/appropriations/rules/programFunding";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";

/**
 * The fields this phase reads off a budget, and nothing else.
 *
 * A whole `federalBudget` document also carries the reserve-transfer receipt
 * keys and history, the department sub-ledgers and the reset baselines, none of
 * which the treasury accrual reads. On production those arrays put tens of
 * kilobytes on some budgets, and this read happens once per budget per turn, so
 * the projection is the difference between loading the fiscal position and
 * loading the whole bookkeeping of the country. The frozen-through map is only
 * read by the funded coupon path; a world with that ledger off does not need to
 * decode it.
 */
function treasuryBudgetProjection(
  treasuryCashLedgerEnabled: boolean,
  fiscalScaleStage = 0
): Record<string, number> {
  return {
    countryId: 1,
    currencyCode: 1,
    "revenue.total": 1,
    ...(appropriationsStartTurn() !== null ? { legislativeSupply: 1 } : {}),
    spending: 1,
    surplus: 1,
    "debt.principal": 1,
    taxRates: 1,
    taxRatePhaseIn: 1,
    incomeTaxShares: 1,
    gdp: 1,
    gdpSmoothed: 1,
    "economicFactors.inflationRate": 1,
    investorConfidence: 1,
    imfSovereignBailoutActive: 1,
    sovereignRiskAnchor: 1,
    unionsBanned: 1,
    unionEnforcementPosture: 1,
    treasuryBalance: 1,
    treasuryCashLocal: 1,
    treasuryAccrual: 1,
    bankSovereignClaims: 1,
    sovereignCouponClaims: 1,
    financialCrisisAusterityUntilTurn: 1,
    financialCrisisAusterityBaseSpending: 1,
    ...(treasuryCashLedgerEnabled ? { sovereignCouponFrozenThrough: 1 } : {}),
    ...(fiscalScaleStage >= FISCAL_SCALE_STAGE.MEASURE ? { fiscalScale: 1 } : {}),
    ...(fiscalScaleStage >= FISCAL_SCALE_STAGE.TAX_AND_SPEND
      ? { "revenue.domesticCorporateTax": 1, "revenue.foreignCorporateTax": 1 }
      : {}),
  };
}

/**
 * Per-turn fiscal accrual. For each country's federalBudget, move a
 * 1/TURNS_PER_YEAR slice of the primary balance (revenue minus spending
 * excluding debt interest) into treasuryBalance, then deduct live debt-service
 * on the bond-owned principal stock. treasuryBalance only; `debt.principal`
 * belongs to the bond ledger (bonds/sovereignPrincipal.ts) and is never
 * re-derived here.
 */
export async function processTreasuryTurn(_turn: number): Promise<{ countriesProcessed: number }> {
  const db = await getDb();
  // Persisted per-stage timings and round trips for this phase (#2689).
  const steps = substepMarker();

  // Self-heal: a country with a live central bank but no federalBudget doc
  // (e.g. a world bootstrapped via a partial seed path) would otherwise never
  // appear in the query below and would silently never accrue fiscal history.
  const configRead = gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        ledgerShadow: 1,
        privateBankingEnabled: 1,
        treasuryCashLedgerEnabled: 1,
        fiscalScaleStage: 1,
        producerDemandScaleRampStage: 1,
        sovereignCouponGroupedAccrualEnabled: 1,
      },
    }
  );
  const readTreasuryBudgets = async () => {
    const config = await configRead;
    return federalBudgetCollection(db)
      .find(
        {},
        {
          projection: treasuryBudgetProjection(
            config?.treasuryCashLedgerEnabled === true,
            normalizeFiscalScaleStage(config?.fiscalScaleStage)
          ),
          batchSize: 500,
        }
      )
      .toArray();
  };
  const budgetSeed = Promise.all([
    centralBanksCollection(db)
      .find({}, { projection: { countryId: 1 } })
      .toArray(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
          worldEpochId: 1,
        },
      }
    ),
    readTreasuryBudgets(),
  ]).then(async ([banks, gameStateDoc, storedBudgets]) => {
    const countriesByScope = new Map<string, CountryId>();
    const possibleCountries = new Set<CountryId>();
    for (const bank of banks) {
      const country = bank.countryId as CountryId;
      const bankId = getBankId(country);
      const intorg = COUNTRY_CLIENT_CONFIGS[country]?.centralBank.centralBankIntorgId;
      countriesByScope.set(intorg ? `${intorg}:${bankId}` : country, country);
      possibleCountries.add(country);
      if (intorg) {
        for (const member of getConfiguredSharedBankMemberCountries(bankId, intorg)) {
          possibleCountries.add(member);
        }
      }
    }
    const budgetIds = [...possibleCountries].map((country) => getNationalBudgetId(country));
    const presentIds = new Set(storedBudgets.map((budget) => String(budget._id)));
    if (budgetIds.length === 0 || budgetIds.every((id) => presentIds.has(id)))
      return { gameStateDoc, storedBudgets };
    const memberScopes = await Promise.all(
      [...countriesByScope.values()].map((country) => getCentralBankScope(db, country))
    );
    await ensureFederalBudgets(
      db,
      memberScopes.flatMap((scope) => scope.memberCountries),
      gameStateDoc?.preset ?? DEFAULT_SEED_PRESET
    );
    return { gameStateDoc, storedBudgets: await readTreasuryBudgets() };
  });
  const budgetRead = budgetSeed.then(({ storedBudgets }) => storedBudgets);
  const resetTreasuryTargetsRead = budgetSeed.then(({ gameStateDoc, storedBudgets }) =>
    loadResetTreasuryCashTargetsFromGameState(
      db,
      gameStateDoc,
      storedBudgets.map((b) => String(b.countryId ?? b._id))
    )
  );
  const ratesRead = exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
    .find({}, { projection: { currencyCode: 1, rate: 1 }, batchSize: 500 })
    .toArray()
    .then((rates) => new Map(rates.map((rate) => [rate.currencyCode, rate.rate])));
  const couponReads = configRead.then(async (config) => {
    if (config?.treasuryCashLedgerEnabled !== true) return undefined;
    const [witness, receipts, rates] = await Promise.all([
      loadCouponCashWitnessContext(db, new Map(), []),
      loadSovereignCouponReceipts(db, _turn),
      ratesRead,
    ]);
    return { witness: { ...witness, rates }, ...receipts };
  });
  const bondsRead = configRead.then((config) =>
    bondsCollection(db)
      .find(
        {
          issuerType: "sovereign",
          defaulted: { $ne: true },
          matured: { $ne: true },
          maturityTurn: { $gte: _turn },
        },
        {
          projection: {
            ...SOVEREIGN_COUPON_BOOK_PROJECTION,
            currencyCode: 1,
            ...(config?.privateBankingEnabled === true || config?.treasuryCashLedgerEnabled === true
              ? { holders: 1, publicFloat: 1 }
              : {}),
          },
          batchSize: 500,
        }
      )
      .toArray()
  );
  // The queue is unchanged by fiscal measurement and tax collection. Read
  // its bounds alongside the bond book. Cash must still come from the
  // post-tax budget or reset treasury when settlement is prepared below.
  const openingBounds = Promise.all([configRead, budgetRead]).then(([config, budgets]) =>
    config?.treasuryCashLedgerEnabled === true
      ? readOpenCouponBounds(
          db,
          budgets.map(({ _id }) => String(_id))
        )
      : []
  );
  void openingBounds.catch(() => undefined);
  const [reads, seed] = await Promise.allSettled([
    Promise.all([
      configRead,
      ratesRead,
      isForexEnabled(),
      getRegisteredCountryIdSet(db),
      couponReads,
      budgetRead,
      bondsRead,
      resetTreasuryTargetsRead,
    ]),
    budgetSeed,
  ]);
  if (seed.status === "rejected") throw seed.reason;
  if (reads.status === "rejected") throw reads.reason;
  const [
    config,
    rateByCurrency,
    forexEnabled,
    liveCountries,
    couponInputs,
    storedBudgets,
    sovereignBonds,
    resetTreasuryTargets,
  ] = reads.value;
  const allBudgets = storedBudgets.map(withNationalBudgetCountry);
  const gameStateDoc = seed.value.gameStateDoc;
  const preset = gameStateDoc?.preset ?? DEFAULT_SEED_PRESET;
  const ledgerShadow = config?.ledgerShadow === true;
  const bankTreasury = config?.privateBankingEnabled === true;
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
  const fiscalScaleStage = normalizeFiscalScaleStage(config?.fiscalScaleStage);
  const demandScaleRampOn = demandScaleRampActive({
    demandScaleRampStage: config?.producerDemandScaleRampStage,
  });
  const groupedCouponAccrual = config?.sovereignCouponGroupedAccrualEnabled === true;
  const resetTargetForBudget = (b: Pick<FederalBudget, "_id" | "countryId">) =>
    resetTreasuryTargets.get(String(b.countryId ?? b._id));
  const liveCashForBudget = (b: Pick<FederalBudget, "_id" | "countryId" | "treasuryCashLocal">) => {
    const resetTarget = resetTargetForBudget(b);
    return resetTarget ? resetTarget.cashLocal : b.treasuryCashLocal;
  };

  const priorPayouts = couponInputs?.priorPayouts;
  const unfinishedBatchClaimIds = couponInputs?.unfinishedBatchClaimIds ?? [];
  const bondsByCountry = new Map<string, typeof sovereignBonds>();
  for (const bond of sovereignBonds) {
    const country = String(bond.countryId);
    const group = bondsByCountry.get(country) ?? [];
    group.push(bond);
    bondsByCountry.set(country, group);
  }
  const couponBooks = sovereignCouponBooksByCountry(sovereignBonds);
  const corporationIdMap = new Map<string, ObjectId>();
  for (const bond of sovereignBonds) {
    for (const holder of bond.holders ?? []) {
      if (holder.corporationId) {
        corporationIdMap.set(holder.corporationId.toHexString(), holder.corporationId);
      }
    }
  }
  const corporationIds = [...corporationIdMap.values()];
  const corporationQuotes = new Map<string, SovereignCouponCorporationQuote>();
  const corporationsPromise =
    treasuryCashLedgerEnabled && corporationIds.length > 0
      ? corporationsCollection(db)
          .find(
            { _id: { $in: corporationIds } },
            {
              projection: {
                _id: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                "bankCharter.status": 1,
                "bankCharter.currency": 1,
              },
              batchSize: 500,
            }
          )
          .toArray()
      : Promise.resolve([]);
  void corporationsPromise.catch(() => {});
  function valuationFor(
    budget: FederalBudget
  ): Pick<TreasuryAccrualReceipt, "anchorRate" | "anchorRateSource" | "anchorRatePreset"> {
    const currencyCode = resolveCountryCurrencyCode(budget) ?? "USD";
    try {
      return treasuryAnchorValuation({
        countryId: String(budget.countryId ?? budget._id),
        currencyCode,
        preset,
        observedRate: rateByCurrency.get(currencyCode),
      });
    } catch (error) {
      if (ledgerShadow) throw error;
      // Native fiscal cash does not trade currencies. Legacy flag-off worlds
      // retain native receipts without inventing an unavailable anchor value.
      return { anchorRate: null, anchorRateSource: "unpriced", anchorRatePreset: preset };
    }
  }
  steps.mark("load");
  const taxBudgets = allBudgets.filter((b) => liveCountries.has(String(b.countryId ?? b._id)));
  const worldEpoch = gameStateDoc?.worldEpochId ?? undefined;
  const taxKey = (b: FederalBudget) =>
    `fiscal-scale-tax:${worldEpoch}:${_turn}:${String(b.countryId ?? b._id)}`;
  const priorTaxKeysRead =
    fiscalScaleStage >= FISCAL_SCALE_STAGE.TAX_AND_SPEND &&
    treasuryCashLedgerEnabled &&
    worldEpoch &&
    taxBudgets.length
      ? bankMoneyMovesCollection<{ _id: string }>(db)
          .find({ _id: { $in: taxBudgets.map(taxKey) } }, { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]);
  void priorTaxKeysRead.catch(() => undefined);
  // Stage 1 of the fiscal scale: measure and store each live country's scale
  // before any money moves. Measuring moves no money.
  const fiscalScaleByBudget = new Map<string, number>();
  if (fiscalScaleStage >= FISCAL_SCALE_STAGE.MEASURE) {
    const measured = await measureFiscalScales(db, {
      turn: _turn,
      stage: fiscalScaleStage,
      budgets: taxBudgets,
      rateByCurrency,
      worldEpoch: gameStateDoc?.worldEpochId ?? undefined,
      useDemandScaleRampFloor: demandScaleRampOn,
    });
    for (const [budgetId, state] of measured.states) fiscalScaleByBudget.set(budgetId, state.scale);
    steps.mark("fiscalScale");
  }
  // Stage 2: real taxes from household wallets into Treasury cash, before the
  // coupon pass reads the cash it can settle from.
  if (fiscalScaleStage >= FISCAL_SCALE_STAGE.TAX_AND_SPEND && treasuryCashLedgerEnabled) {
    const priorTaxKeys = await priorTaxKeysRead;
    const collected = await collectFiscalTaxes(db, {
      turn: _turn,
      worldEpoch,
      budgets: taxBudgets,
      scaleByBudget: fiscalScaleByBudget,
      rateByCurrency,
      resetTreasuryTargets,
    });
    const replayed = new Set(priorTaxKeys.map(({ _id }) => _id));
    const refreshResetTargets: Array<{
      budget: FederalBudget;
      target: NonNullable<ReturnType<typeof resetTargetForBudget>>;
    }> = [];
    const refreshBudgets: FederalBudget[] = [];
    for (const b of taxBudgets) {
      if (!replayed.has(taxKey(b))) continue;
      const target = resetTargetForBudget(b);
      if (target) refreshResetTargets.push({ budget: b, target });
      else refreshBudgets.push(b);
    }
    const [refreshedBudgetCash, refreshedResetRows] = await Promise.all([
      refreshBudgets.length
        ? federalBudgetCollection(db)
            .find(
              { _id: { $in: refreshBudgets.map(({ _id }) => _id) } },
              { projection: { treasuryCashLocal: 1 } }
            )
            .toArray()
        : Promise.resolve([]),
      refreshResetTargets.length
        ? resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db)
            .find(
              {
                _id: { $in: refreshResetTargets.map(({ target }) => target!.filter._id) },
                worldId: {
                  $in: [...new Set(refreshResetTargets.map(({ target }) => target!.worldId))],
                },
              },
              { projection: { _id: 1, worldId: 1, cash: 1 } }
            )
            .toArray()
        : Promise.resolve([]),
    ]);
    const cashByBudget = new Map(
      refreshedBudgetCash.map((row) => [String(row._id), row.treasuryCashLocal])
    );
    const resetCashByKey = new Map(
      refreshedResetRows.map((row) => [`${row._id}:${row.worldId}`, row.cash])
    );
    for (const budget of taxBudgets) {
      const id = String(budget._id);
      const resetTarget = resetTargetForBudget(budget);
      const delta = collected.get(id);
      const cash = replayed.has(taxKey(budget))
        ? resetTarget
          ? resetCashByKey.get(`${resetTarget.filter._id}:${resetTarget.worldId}`)
          : cashByBudget.get(id)
        : delta === undefined
          ? undefined
          : (liveCashForBudget(budget) ?? 0) + delta;
      if (typeof cash === "number" && Number.isFinite(cash)) {
        if (resetTarget) resetTarget.cashLocal = cash;
        else budget.treasuryCashLocal = cash;
      }
    }
    steps.mark("fiscalTaxes");
  }
  const budgetSteps = substepMarker();
  const receiptClaimIds = [
    ...(priorPayouts ?? [])
      .filter((move) => move.status === "partial")
      .map((move) => claimIdOfMove(move._id)),
    ...unfinishedBatchClaimIds,
  ];
  const couponPrefetchPromise = treasuryCashLedgerEnabled
    ? loadSovereignCouponSettlementPrefetch(db, {
        budgets: allBudgets,
        turn: _turn,
        receiptClaimIds,
        openingBounds,
        resetTreasuryTargets,
      })
    : Promise.resolve(undefined);
  void couponPrefetchPromise.catch(() => {});
  for (const corp of await corporationsPromise) {
    const charter = corp.bankCharter;
    const bankPropCharterActive = charter?.status === "active";
    const bankPropCurrencyCode = bankPropCharterActive
      ? (charter.currency as CurrencyCode | undefined)
      : undefined;
    const bankPropLocalPerAnchor =
      bankPropCurrencyCode !== undefined ? rateByCurrency.get(bankPropCurrencyCode) : undefined;
    const liquidCurrency = resolveCorpLiquidCurrencyCode(corp);
    const currencyCode = liquidCurrency ?? bankPropCurrencyCode;
    if (!currencyCode || !rateByCurrency.has(currencyCode)) continue;
    const localPerAnchor = liquidCurrency
      ? fxRateForCorpFromMap(corp, rateByCurrency as Map<CurrencyCode, number>)
      : bankPropLocalPerAnchor;
    if (
      typeof localPerAnchor !== "number" ||
      !Number.isFinite(localPerAnchor) ||
      localPerAnchor <= 0
    )
      continue;
    corporationQuotes.set(corp._id.toHexString(), {
      id: corp._id.toHexString(),
      countryId: String(corp.countryId ?? ""),
      currencyCode,
      localPerAnchor,
      currencyFieldPresent: corp.liquidCurrencyCode !== undefined,
      currencyFieldValue: corp.liquidCurrencyCode ?? null,
      currencyUsesCountryFallback:
        corp.liquidCurrencyCode == null || String(corp.liquidCurrencyCode).trim() === "",
      ...(bankPropCharterActive
        ? {
            bankPropCharterActive: true,
            ...(bankPropCurrencyCode !== undefined ? { bankPropCurrencyCode } : {}),
            ...(typeof bankPropLocalPerAnchor === "number" &&
            Number.isFinite(bankPropLocalPerAnchor) &&
            bankPropLocalPerAnchor > 0
              ? { bankPropLocalPerAnchor }
              : {}),
          }
        : {}),
    });
  }
  let countriesProcessed = 0;
  // Countries settle in bounded lanes while holding locks on their budget, bond
  // pool, coupon payees and shared bank claims; partial receipts always resume.
  const debtSplitScale = (budgetId: string): number | undefined =>
    fiscalScaleStage >= FISCAL_SCALE_STAGE.DEBT_SERVICE_SPLIT
      ? fiscalScaleByBudget.get(budgetId)
      : undefined;
  // Prefetch coupon facts once; stage 3 scales claims to Treasury book value.
  const loadedCouponPrefetch = await couponPrefetchPromise;
  const couponPrefetch =
    loadedCouponPrefetch && fiscalScaleStage >= FISCAL_SCALE_STAGE.DEBT_SERVICE_SPLIT
      ? {
          ...loadedCouponPrefetch,
          cashLocalByBudget: new Map(
            [...loadedCouponPrefetch.cashLocalByBudget].map(([budgetId, cash]) => [
              budgetId,
              fiscalScaleClaimLoadBound(cash, debtSplitScale(budgetId)),
            ])
          ),
        }
      : loadedCouponPrefetch;
  const budgetsOwingCoupons: ReadonlySet<string> =
    couponPrefetch?.budgetsWithOpenClaims ?? new Set<string>();
  const owesCoupons = (b: FederalBudget) =>
    (b.sovereignCouponClaims?.length ?? 0) > 0 || budgetsOwingCoupons.has(String(b._id));
  const budgets = allBudgets.filter(
    (b) => liveCountries.has(String(b.countryId ?? b._id)) || owesCoupons(b)
  );
  // Bound claim loads by opening cash so a later credit cannot introduce
  // a payee outside the locked set. Accrual leaves cash alone, and bank
  // claims can only debit it.
  const couponCashBounds = new Map<string, number>();
  if (treasuryCashLedgerEnabled) {
    for (const b of allBudgets) {
      if (!budgetsOwingCoupons.has(String(b._id))) continue;
      const cash = liveCashForBudget(b);
      couponCashBounds.set(
        String(b._id),
        fiscalScaleClaimLoadBound(
          typeof cash === "number" && Number.isFinite(cash) ? Math.max(0, cash) : 0,
          debtSplitScale(String(b._id))
        )
      );
    }
  }
  // Shadow qualification validates the entire cohort before any cash accrues.
  // A missing rate cannot partially advance an earlier, valid treasury.
  if (ledgerShadow) for (const budget of budgets) valuationFor(budget);
  // One preparation for the whole cohort. The queue read, the frozen-claim
  // install and the payee readiness are keyed by budget id, so they answer for
  // every country in one pass instead of one probe per country; the lanes are
  // then left with the money moves only they can order. A budget whose native
  // quote is missing stays on the per-budget path, so the error is still raised
  // where it always was.
  const passableBudgets: SovereignCouponPassBudget[] = [];
  for (const budget of budgets) {
    if (!treasuryCashLedgerEnabled || !couponPrefetch) break;
    if (!liveCountries.has(String(budget.countryId ?? budget._id))) continue;
    // A legacy array claim keeps the per-budget path: the migration decides
    // inside the lane which of them a journal receipt already owns.
    if ((budget.sovereignCouponClaims?.length ?? 0) > 0) continue;
    const anchorRate = valuationFor(budget).anchorRate;
    if (!Number.isFinite(anchorRate) || (anchorRate ?? 0) <= 0) continue;
    passableBudgets.push({
      budget,
      anchorRate: anchorRate!,
      bonds: bondsByCountry.get(String(budget.countryId ?? budget._id)) ?? [],
    });
  }
  budgetSteps.mark("budgets.prepare");
  const preparedBudgetIds = new Set(passableBudgets.map(({ budget }) => String(budget._id)));
  const fallbackCashBounds = new Map(
    [...couponCashBounds].filter(([budgetId]) => !preparedBudgetIds.has(budgetId))
  );
  const settleableClaimKeys = fallbackCashBounds.size
    ? await settleableSovereignCouponHolderKeys(db, fallbackCashBounds, receiptClaimIds)
    : new Map<string, Set<string>>();
  const couponPass =
    treasuryCashLedgerEnabled && couponPrefetch
      ? await loadSovereignCouponPass(db, {
          turn: _turn,
          forexEnabled,
          corporateQuotes: corporationQuotes,
          priorPayouts,
          prefetch: couponPrefetch,
          cashBounds: couponCashBounds,
          budgets: passableBudgets,
          ...(groupedCouponAccrual ? { groupedAccrual: true } : {}),
          ...(fiscalScaleStage >= FISCAL_SCALE_STAGE.DEBT_SERVICE_SPLIT
            ? { claimLoadLimit: FISCAL_SCALE_CLAIM_LOAD_LIMIT }
            : {}),
        })
      : undefined;
  budgetSteps.mark("budgets.couponClaims");
  const bankCouponPlanForBudget = (b: FederalBudget) => {
    const country = String(b.countryId ?? b._id);
    return bankTreasury && liveCountries.has(country) && (b.treasuryAccrual?.turn ?? -1) < _turn
      ? bankCouponPlanForCountry(
          bondsByCountry.get(country) ?? [],
          country,
          resolveCountryCurrencyCode(b) ?? "USD"
        )
      : [];
  };
  const budgetLockKeys = (
    b: FederalBudget,
    prepared: PreparedSovereignCouponSettlement | undefined
  ): string[] => {
    const id = String(b._id);
    const keys = [`federalBudget:${id}`];
    if (prepared) {
      if (!prepared.skipped) {
        for (const claim of prepared.claims) keys.push(...sovereignCouponHolderKeys(claim));
        for (const { record, saved } of prepared.fresh) {
          if (saved?.settledTurn === undefined)
            keys.push(...sovereignCouponHolderKeys(saved?.claim ?? record.claim));
        }
      }
    } else if (treasuryCashLedgerEnabled) {
      for (const key of settleableClaimKeys.get(id) ?? []) keys.push(key);
      const country = String(b.countryId ?? b._id);
      for (const bond of bondsByCountry.get(country) ?? []) {
        if (bond.publicFloat > 0) {
          keys.push(
            `bondMarketPools:${bond.currencyCode ?? resolveCountryCurrencyCode(b) ?? "USD"}`
          );
        }
        for (const holder of bond.holders ?? []) {
          if (holder.characterId) keys.push(`characters:${holder.characterId.toHexString()}`);
          if (holder.imperialCharacterId)
            keys.push(`imperialCharacters:${holder.imperialCharacterId.toHexString()}`);
          if (holder.corporationId) keys.push(`corporations:${holder.corporationId.toHexString()}`);
          if (holder.fundId) keys.push(`indexFunds:${holder.fundId.toHexString()}`);
          if (holder.nppId) keys.push(`npps:${holder.nppId.toHexString()}`);
        }
      }
      for (const claim of b.sovereignCouponClaims ?? []) {
        keys.push(`bondMarketPools:${claim.currencyCode}`, ...sovereignCouponHolderKeys(claim));
      }
    }
    return keys;
  };
  const couponNppCurrenciesPromise = couponInputs?.witness
    ? loadCouponNppCurrencies(
        db,
        [
          ...new Set(
            budgets.flatMap((budget) =>
              budgetLockKeys(budget, couponPass?.get(String(budget._id)))
                .filter((key) => key.startsWith("npps:"))
                .map((key) => key.slice("npps:".length))
            )
          ),
        ]
          .filter((id) => ObjectId.isValid(id))
          .map((id) => new ObjectId(id))
      )
    : undefined;
  void couponNppCurrenciesPromise?.catch(() => undefined);
  const pruneCouponBudgets: string[] = [];
  const couponBatchClose: CouponBatchCloseOp[] = [];
  const accrualPublications: TreasuryAccrualPublication[] = [];
  const lock = new KeyedQueue();
  type AccrualPlan = {
    budget: FederalBudget;
    live: boolean;
    accrued: boolean;
    claim?: UpdateOneModel<FederalBudget>;
    receipt?: TreasuryAccrualReceipt;
  };
  const planAccrual = (
    b: FederalBudget,
    bankCouponPlan: ReturnType<typeof bankCouponPlanForBudget>
  ): AccrualPlan => {
    if (!liveCountries.has(String(b.countryId ?? b._id)))
      return { budget: b, live: false, accrued: false };
    if (b.treasuryAccrual) {
      accrualPublications.push({ budget: b, receipt: b.treasuryAccrual });
      if (b.treasuryAccrual.turn >= _turn) return { budget: b, live: true, accrued: false };
    }
    // Initialize missing fiscal accrual at zero. Bond principal is a separate position.
    let current = b.treasuryBalance;
    if (current == null) {
      current = 0;
      logger.warn(
        "treasuryTurn",
        `${String(b._id)} had null treasuryBalance; initializing to 0 (cash unknown; bond stock untouched). Seed or backfill missed this budget.`
      );
    }

    const expires = b.financialCrisisAusterityUntilTurn;
    const baseSpending = b.financialCrisisAusterityBaseSpending;
    const spending =
      expires !== undefined && _turn >= expires && baseSpending ? baseSpending : b.spending;
    const expired = expires !== undefined && _turn >= expires && baseSpending !== undefined;
    const surplus = expired ? (b.revenue?.total ?? 0) - spending.total : b.surplus;
    const revenue = b.revenue?.total ?? 0;
    const countryId = String(b.countryId ?? b._id);
    // A Cabinet-v2 country settles its revenue and department authority in
    // resetFinance. Keep this legacy shell for debt service, enforcement,
    // bank claims, and tax phase-in only. Accruing its primary fiscal slice
    // here as well would spend the same revenue and appropriations twice.
    const primaryFiscalSliceOwnedByV2 =
      resetSystemVersionsForCountry(gameStateDoc, RESET_V2_READY, countryId).cabinet === "v2";
    const supply =
      isAnnualAppropriationCountry(countryId) && primaryFiscalSliceOwnedByV2
        ? undefined
        : fiscalSupply(
            countryId,
            b.legislativeSupply,
            _turn,
            appropriationsStartTurn(),
            "national"
          );
    const spendingTotal = suppliedSpendingTotal(spending, supply);
    const debtInterest = spending?.debtInterest ?? 0;

    // Live debt-service on the bond-owned stock (the per-turn cash leg of coupon
    // service). Uses the PRE-slice stock so the rate reflects this turn's opening
    // position. Never touches `debt.principal` itself.
    const bondPrincipal = Math.max(0, b.debt?.principal ?? 0);
    const terms = sovereignDebtTerms(bondPrincipal, {
      gdp: b.gdp ?? 0,
      gdpSmoothed: b.gdpSmoothed,
      treasuryBalance: b.treasuryBalance,
      treasuryCashLedgerEnabled,
      usesResetTreasury: primaryFiscalSliceOwnedByV2,
      investorConfidence: b.investorConfidence,
      imfBailoutActive: b.imfSovereignBailoutActive,
      sovereignRiskAnchor: b.sovereignRiskAnchor,
      inflationRate: b.economicFactors?.inflationRate,
    });
    // Outstanding bonds pay locked coupons. Unissued stock pays the marginal ladder rate.
    const debtServiceTurn =
      bondPrincipal > 0
        ? sovereignStockAnnualService({
            principal: bondPrincipal,
            book: couponBooks.get(String(b.countryId ?? b._id)),
            marginalRate: terms.interestRate,
            imfBailoutActive: b.imfSovereignBailoutActive,
          }) / TURNS_PER_YEAR
        : 0;

    const enforcementCost = enforcementTreasuryCostPerTurn(
      b.gdp ?? 0,
      b.unionsBanned === true,
      b.unionEnforcementPosture
    );
    const currencyCode = resolveCountryCurrencyCode(b) ?? "USD";
    const valuation = valuationFor(b);
    const bankCouponAmount = bankCouponPlan.reduce((sum, plan) => sum + plan.amountLocal, 0);
    const accrualInput = {
      turn: _turn,
      openingCash: current,
      currencyCode,
      ...valuation,
      ledgerShadow,
      annualRevenue: primaryFiscalSliceOwnedByV2 ? 0 : revenue,
      annualPrimarySpending: primaryFiscalSliceOwnedByV2 ? 0 : spendingTotal - debtInterest,
      debtService: debtServiceTurn,
      enforcement: enforcementCost,
    };
    const accrualReceipt = treasuryAccrualWithBankCouponReserve(accrualInput, bankCouponAmount);
    const programMetricEffects = primaryFiscalSliceOwnedByV2
      ? []
      : treasuryProgramEffects(spending?.supplyPrograms, supply);
    const receipt: TreasuryAccrualReceipt = {
      ...accrualReceipt,
      ...(programMetricEffects.length ? { programMetricEffects } : {}),
      ...(treasuryCashLedgerEnabled ? { treasuryCashLedgerEnabled: true } : {}),
      ...(bankTreasury
        ? {
            bankCouponPlan: bankCouponPlan.map(
              ({ bankId, charteredTurn, amountLocal, bondIds }) => ({
                bankId,
                charteredTurn,
                amountLocal,
                bondIds,
              })
            ),
          }
        : {}),
    };
    const existingClaims = b.bankSovereignClaims ?? [];
    const claimById = new Map(existingClaims.map((claim) => [claim.id, claim]));
    for (const plan of bankCouponPlan) {
      const claim = bankCouponClaim({
        countryId: String(b.countryId ?? b._id),
        currencyCode,
        turn: _turn,
        plan,
        anchorRate: valuation.anchorRate ?? undefined,
        ledgerShadow,
        treasuryCashLedgerEnabled: receipt.treasuryCashLedgerEnabled === true,
        ledgerCreatedAt: new Date(),
      });
      claimById.set(claim.id, claim);
    }
    const bankSovereignClaims = [...claimById.values()];
    const next = current + receipt.cashDelta;

    // Phase enacted tax rates toward their targets over several turns.
    const ramp = advanceTaxRatePhaseIn(
      { ...b.taxRates },
      b.taxRatePhaseIn as Record<string, number> | undefined
    );
    const rampSet: Record<string, number> = {};
    for (const [taxType, rate] of Object.entries(ramp.rates)) {
      rampSet[`taxRates.${taxType}`] = rate;
    }
    if (ramp.changed && b.taxRates)
      rampSet["taxRates.incomeTax"] = aggregateIncomeTaxRate(
        { ...b.taxRates, ...ramp.rates },
        b.incomeTaxShares
      );
    const rampUnset: Record<string, ""> = {};
    for (const taxType of Object.keys(b.taxRatePhaseIn ?? {})) {
      if (!(taxType in ramp.pending)) rampUnset[`taxRatePhaseIn.${taxType}`] = "";
    }

    const filter: Filter<FederalBudget> = {
      _id: b._id,
      treasuryBalance: b.treasuryBalance ?? null,
      ...(supply ? { legislativeSupply: b.legislativeSupply ?? { $exists: false } } : {}),
      taxRates: b.taxRates ?? null,
      $expr: { $eq: [{ $ifNull: ["$taxRatePhaseIn", null] }, b.taxRatePhaseIn ?? null] },
      $or: [
        { "treasuryAccrual.turn": { $exists: false } },
        { "treasuryAccrual.turn": { $lt: _turn } },
      ],
      financialCrisisAusterityUntilTurn: expires ?? { $exists: false },
      ...(expired ? { financialCrisisAusterityBaseSpending: baseSpending } : {}),
    };
    const update: UpdateFilter<FederalBudget> = {
      $set: {
        treasuryBalance: next,
        treasuryAccrual: receipt,
        ...(bankSovereignClaims.length > 0 ? { bankSovereignClaims } : {}),
        ...(expired ? { spending, surplus } : {}),
        ...rampSet,
      },
      ...(expired || Object.keys(rampUnset).length
        ? {
            $unset: {
              ...rampUnset,
              ...(expired
                ? {
                    financialCrisisAusterityUntilTurn: "",
                    financialCrisisAusterityBaseSpending: "",
                  }
                : {}),
            },
          }
        : {}),
    };
    const claim: UpdateOneModel<FederalBudget> = { filter, update };
    return {
      budget: { ...b, bankSovereignClaims, spending, surplus },
      live: true,
      accrued: true,
      claim,
      receipt,
    };
  };
  const publishAccrual = (plan: ReturnType<typeof planAccrual>, usePrepared: boolean) => {
    const { claim, receipt, ...result } = plan;
    if (claim && receipt) accrualPublications.push({ budget: result.budget, receipt });
    return { ...result, usePrepared };
  };
  const accrueBudgetWithRetry = async (initial: FederalBudget) => {
    let b = initial;
    // bounded-cas-retry(maxAttempts=4): Reload the same budget after a competing accrual or rate update.
    for (let attempt = 0; attempt < 4; attempt++) {
      const plan = planAccrual(b, bankCouponPlanForBudget(b));
      if (
        !plan.claim ||
        (await federalBudgetCollection(db).updateOne(plan.claim.filter, plan.claim.update))
          .matchedCount === 1
      )
        return publishAccrual(plan, false);
      const refreshed = await reloadTreasuryBudgetForRetry(
        db,
        b._id,
        treasuryCashLedgerEnabled,
        fiscalScaleStage
      );
      if (!refreshed) throw new Error(`Treasury budget ${b._id} disappeared during accrual`);
      b = withNationalBudgetCountry(refreshed);
    }
    throw new Error(`Treasury accrual ${b._id}:${_turn} could not claim cash`);
  };
  const orderedBudgets = interleaveByKey(budgets, (b) => resolveCountryCurrencyCode(b) ?? "USD");
  const accruedBudgets = new Map<string, Awaited<ReturnType<typeof accrueBudgetWithRetry>>>();
  const accrualPlans = orderedBudgets.map((budget) =>
    planAccrual(budget, bankCouponPlanForBudget(budget))
  );
  const claims = accrualPlans.flatMap(({ claim }) => (claim ? [{ updateOne: claim }] : []));
  if (
    claims.length &&
    (await federalBudgetCollection(db).bulkWrite(claims, { ordered: false })).matchedCount !==
      claims.length
  ) {
    const refreshed = await federalBudgetCollection(db)
      .find(
        { _id: { $in: accrualPlans.flatMap(({ budget, claim }) => (claim ? [budget._id] : [])) } },
        { projection: treasuryBudgetProjection(treasuryCashLedgerEnabled, fiscalScaleStage) }
      )
      .toArray();
    const byId = new Map(
      refreshed.map((budget) => {
        const normalized = withNationalBudgetCountry(budget);
        return [String(normalized._id), normalized] as const;
      })
    );
    await runInLanes(accrualPlans, TREASURY_LANES, async (plan) => {
      const id = String(plan.budget._id);
      const budget = byId.get(id);
      if (plan.claim && !budget)
        throw new Error(`Treasury budget ${id} disappeared during accrual`);
      if (budget && !isDeepStrictEqual(budget.treasuryAccrual, plan.receipt)) {
        accruedBudgets.set(id, await accrueBudgetWithRetry(budget));
        return;
      }
      accruedBudgets.set(id, publishAccrual(budget ? { ...plan, budget } : plan, !plan.claim));
    });
  } else {
    for (const plan of accrualPlans)
      accruedBudgets.set(String(plan.budget._id), publishAccrual(plan, true));
  }
  budgetSteps.mark("budgets.accrual");
  const bankClaimBudgets = orderedBudgets
    .map(({ _id }) => accruedBudgets.get(String(_id))!)
    .filter(({ budget, live }) => live && budget.bankSovereignClaims?.length);
  const bankClaimPass = await prepareBankSovereignClaimPass(
    db,
    bankClaimBudgets.map(({ budget }) => budget),
    _turn,
    resetTreasuryTargets
  );
  await runInLanes(bankClaimBudgets, TREASURY_LANES, async ({ budget, accrued }) => {
    const keys = [
      `federalBudget:${budget._id}`,
      ...(budget.bankSovereignClaims ?? []).map((claim) => bankClaimKey(claim.bankId)),
    ];
    await lock.run(keys, () =>
      settleBankSovereignClaims(
        db,
        accrued
          ? {
              _id: budget._id,
              countryId: budget.countryId,
              bankSovereignClaims: budget.bankSovereignClaims,
            }
          : budget,
        _turn,
        (currency, settle) => lock.run([bankInsuranceKey(currency)], settle),
        bankClaimPass,
        resetTargetForBudget(budget)
      )
    );
  });

  budgetSteps.mark("budgets.bankClaims");
  const couponCashWitness =
    couponInputs?.witness && couponNppCurrenciesPromise
      ? {
          ...couponInputs.witness,
          nppCurrencies: await couponNppCurrenciesPromise,
        }
      : undefined;
  const waveSettled = new Set<string>();
  if (couponCashWitness && couponPass && typeof db.client?.startSession === "function") {
    const resetClaimBudgets: Array<{
      budget: FederalBudget;
      target: NonNullable<ReturnType<typeof resetTargetForBudget>>;
    }> = [];
    const nonResetClaimBudgets: typeof bankClaimBudgets = [];
    for (const entry of bankClaimBudgets) {
      const target = resetTargetForBudget(entry.budget);
      if (target) resetClaimBudgets.push({ budget: entry.budget, target });
      else nonResetClaimBudgets.push(entry);
    }
    const [budgetCash, resetCashRows] = bankClaimBudgets.length
      ? await Promise.all([
          nonResetClaimBudgets.length
            ? federalBudgetCollection(db)
                .find(
                  { _id: { $in: nonResetClaimBudgets.map(({ budget }) => budget._id) } },
                  { projection: { treasuryCashLocal: 1 } }
                )
                .toArray()
            : Promise.resolve([]),
          resetClaimBudgets.length
            ? resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db)
                .find(
                  {
                    _id: { $in: resetClaimBudgets.map(({ target }) => target!.filter._id) },
                    worldId: {
                      $in: [...new Set(resetClaimBudgets.map(({ target }) => target!.worldId))],
                    },
                  },
                  { projection: { _id: 1, worldId: 1, cash: 1 } }
                )
                .toArray()
            : Promise.resolve([]),
        ])
      : [[], []];
    const cashAfterBankClaims = new Map<string, number>(
      budgetCash.map(({ _id, treasuryCashLocal }) => [String(_id), treasuryCashLocal ?? 0] as const)
    );
    const resetAfterBankByKey = new Map(
      resetCashRows.map((row) => [`${row._id}:${row.worldId}`, row.cash])
    );
    for (const { budget, target } of resetClaimBudgets) {
      const cash = resetAfterBankByKey.get(`${target!.filter._id}:${target!.worldId}`);
      if (typeof cash === "number" && Number.isFinite(cash)) {
        target!.cashLocal = cash;
        cashAfterBankClaims.set(String(budget._id), cash);
      }
    }
    const projectedPoolBalances = new Map(couponCashWitness.bondPoolBalances);
    const planningWitness = { ...couponCashWitness, bondPoolBalances: projectedPoolBalances };
    const waveBudgets = orderedBudgets.flatMap(({ _id }) => {
      const id = String(_id);
      const { budget, live, usePrepared } = accruedBudgets.get(id)!;
      const prepared = usePrepared ? couponPass.get(id) : undefined;
      if (!live || !prepared || budget.sovereignCouponClaims?.length) return [];
      const { anchorRate } = valuationFor(budget);
      if (!anchorRate || !Number.isFinite(anchorRate) || anchorRate <= 0) return [];
      const resetTarget = resetTargetForBudget(budget);
      const planned = planSovereignCouponWaveBudget(
        id,
        prepared,
        cashAfterBankClaims.get(id) ?? liveCashForBudget(budget) ?? 0,
        anchorRate,
        _turn,
        debtSplitScale(id),
        planningWitness,
        resetTarget
      );
      if (!planned) return [];
      if (planned.poolCreditLocal > 0) {
        const currency = planned.claims[0]!.currencyCode;
        const pool = projectedPoolBalances.get(currency);
        projectedPoolBalances.set(currency, {
          ...pool,
          cashLocal: (pool?.cashLocal ?? 0) + planned.poolCreditLocal,
        });
      }
      return [planned];
    });
    const waves = Array.from({ length: Math.ceil(waveBudgets.length / 48) }, (_, index) =>
      waveBudgets.slice(index * 48, (index + 1) * 48)
    );
    await runInLanes(waves, TREASURY_LANES, async (wave) => {
      const keys = wave.flatMap(({ claims }) => claims.flatMap(sovereignCouponHolderKeys));
      await lock.run(keys, async () => {
        if (await settleSovereignCouponWave(db, _turn, wave, couponCashWitness)) {
          for (const { budgetId } of wave) {
            waveSettled.add(budgetId);
            pruneCouponBudgets.push(budgetId);
          }
          return;
        }
        const byCurrency = new Map<string, typeof wave>();
        for (const budget of wave) {
          const currency = budget.claims[0]!.currencyCode;
          const group = byCurrency.get(currency) ?? [];
          group.push(budget);
          byCurrency.set(currency, group);
        }
        if (byCurrency.size > 1) {
          for (const group of byCurrency.values()) {
            if (await settleSovereignCouponWave(db, _turn, group, couponCashWitness)) {
              for (const { budgetId } of group) {
                waveSettled.add(budgetId);
                pruneCouponBudgets.push(budgetId);
              }
            }
          }
        }
      });
    });
  }

  budgetSteps.mark("budgets.couponWaves");
  await runInLanes(orderedBudgets, TREASURY_LANES, async (initial) => {
    const { budget: b, live, accrued, usePrepared } = accruedBudgets.get(String(initial._id))!;
    const id = String(b._id);
    const prepared = usePrepared ? couponPass?.get(id) : undefined;
    const bound = couponCashBounds.get(id);
    if (!usePrepared && preparedBudgetIds.has(id) && bound !== undefined) {
      const keys = await settleableSovereignCouponHolderKeys(
        db,
        new Map([[id, bound]]),
        receiptClaimIds
      );
      settleableClaimKeys.set(id, keys.get(id) ?? new Set());
    }
    if (!live && !(treasuryCashLedgerEnabled && owesCoupons(b))) return;
    if (live && !treasuryCashLedgerEnabled && !b.bankSovereignClaims?.length) {
      if (accrued) countriesProcessed++;
      return;
    }
    if (waveSettled.has(id)) {
      if (accrued) countriesProcessed++;
      return;
    }
    await lock.run(budgetLockKeys(b, prepared), async () => {
      if (!live) {
        await settleFundedSovereignCoupons(db, b, {
          turn: _turn,
          bonds: [],
          anchorRate: b.sovereignCouponClaims?.[0]?.anchorRate ?? 0,
          forexEnabled,
          corporateQuotes: corporationQuotes,
          cashWitness: couponCashWitness,
          priorPayouts,
          lockedCashBoundLocal: bound,
          prefetch: couponPrefetch,
        });
        return;
      }
      if (treasuryCashLedgerEnabled) {
        const couponCountryId = String(b.countryId ?? b._id);
        const { anchorRate } = valuationFor(b);
        if (!Number.isFinite(anchorRate) || (anchorRate ?? 0) <= 0)
          throw new Error(
            `Cannot fund sovereign coupon claims for ${couponCountryId}: missing native FX quote`
          );
        const coupons = await settleFundedSovereignCoupons(db, b, {
          turn: _turn,
          bonds: bondsByCountry.get(couponCountryId) ?? [],
          anchorRate: anchorRate!,
          forexEnabled,
          corporateQuotes: corporationQuotes,
          cashWitness: couponCashWitness,
          priorPayouts,
          lockedCashBoundLocal: bound,
          prefetch: couponPrefetch,
          prepared,
          knownTreasuryCashLocal:
            accrued && !b.bankSovereignClaims?.length ? liveCashForBudget(b) : undefined,
          resetTreasuryTarget: resetTargetForBudget(b),
          fiscalScale: debtSplitScale(id),
          ...(debtSplitScale(id) !== undefined
            ? { claimLoadLimit: FISCAL_SCALE_CLAIM_LOAD_LIMIT }
            : {}),
          ...(groupedCouponAccrual ? { groupedAccrual: true } : {}),
        });
        if (coupons.batchClose) couponBatchClose.push(...coupons.batchClose);
        if (prepared && coupons.completed) pruneCouponBudgets.push(id);
      }
      if (accrued) countriesProcessed++;
    });
  });
  budgetSteps.mark("budgets.remainingCoupons");
  const publications = [
    publishTreasuryAccrualReceipts(db, accrualPublications),
    flushSovereignCouponBatchClose(db, couponBatchClose).then(() =>
      pruneSovereignCouponClaims(db, pruneCouponBudgets, _turn)
    ),
  ];
  try {
    await Promise.all(publications);
  } catch (error) {
    // Keep the remaining publication in the turn if its peer fails.
    await Promise.allSettled(publications);
    throw error;
  }
  budgetSteps.mark("budgets.publication");
  steps.mark("budgets");
  await disburseActiveStimulusChecksForTurn(db, { turn: _turn });
  return { countriesProcessed };
}

async function reloadTreasuryBudgetForRetry(
  db: Db,
  id: FederalBudget["_id"],
  treasuryCashLedgerEnabled: boolean,
  fiscalScaleStage = 0
) {
  return federalBudgetCollection(db).findOne(
    { _id: id },
    { projection: treasuryBudgetProjection(treasuryCashLedgerEnabled, fiscalScaleStage) }
  );
}
