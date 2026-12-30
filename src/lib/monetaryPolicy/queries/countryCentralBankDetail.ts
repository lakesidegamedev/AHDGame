import { loadSteadyCurrencies } from "@/lib/internationalOrganizations/europeanIntegration/memberTermsService";
import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import {
  computeToolkitPolicyPressurePp,
  resolveEffectiveInflationTarget,
} from "@/lib/centralBank/rules/policyTarget";
import {
  effectiveDiscountWindowRate,
  resolveDiscountWindowSpreadPp,
  resolveIorbRatePercent,
} from "@/lib/banking/rules/standingFacilities";
import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { summarizeSovereignCurve } from "@/lib/moneySupply/rules/openMarketRouter";
import { effectiveInterventionPolicy } from "@/lib/currency/intervention/rules";
import { buildDefencePreviewContext } from "@/lib/currency/intervention/previewContext";
import { activeSubhourBase, restoreAdditive } from "@/lib/turn/subhour/stepBase";
import { policyStockHistory, POLICY_HISTORY_TURNS } from "@/lib/moneySupply/rules/policyGrowth";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  COUNTRY_CURRENCY_MAP,
  getSeedCurrencyCode,
  getCountryIdForCurrency,
  clampForexSpreadStrength,
  FOREX_SPREAD_STRENGTH_DEFAULT,
  FOREX_SPREAD_STRENGTH_MIN,
  FOREX_SPREAD_STRENGTH_MAX,
  FOREX_SPREAD_STRENGTH_COOLDOWN_TURNS,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import { getEraTrendGdpGrowth } from "@/lib/constants/monetaryEra";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getGameStateCore } from "@/lib/gameState";
import { getDb } from "@/lib/mongodb";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { Character } from "@/lib/db/types/character";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { MoneySupplySnapshot } from "@/lib/db/types/moneySupply";
import type { NPP } from "@/lib/db/types/npp";
import type { LocLedgerEntry } from "@/lib/db/types/locLedger";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { SavingsLedgerEntry } from "@/lib/db/types/savingsLedger";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { getRateScale } from "@/lib/db/types/centralBank";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  getHomeCurrency,
  getPersonalBalance,
  getTotalPersonalWealth,
} from "@/lib/currency/characterFunds";
import {
  calculateInflationWithBreakdown,
  classifyInflationRegime,
  computeEffectivePrimeRate,
  computeHousingCostPressure,
  getCostOfLivingNeutralIndex,
  getInflationTarget,
  getNeutralPrimeRate,
  PEGGED_MONEY_GROWTH_COEFF,
} from "@/lib/budget/inflation";
import type { InflationBreakdown } from "@/lib/budget/inflation";
import { reconstructExpectedInflationHistory } from "@/lib/budget/rules/inflationExpectations";
import { simulateBaselineInflationOutlook } from "@/lib/budget/rules/inflationOutlook";
import { computeMonetaryUnionInflationAnchor } from "@/lib/budget/rules/inflationRegimeV2";
import { loadActiveEuroMonetaryScope } from "@/lib/currency/euro/service";
import { moneyGrowthCoefficient, resolveMonetaryRegime } from "@/lib/monetary/brettonWoods";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";
import { calculateFxInflationPressure } from "@/lib/turn/rules/fxInflationPressure";
import {
  commodityPressureForCountry,
  commodityShortagePressureForCountry,
  loadCommodityPressureSnapshots,
} from "@/lib/turn/commodityInflationPressure";
import {
  buildSavingsFlowPipeline,
  savingsFlowPressureRatio,
} from "@/lib/budget/savingsFlowPressure";
import { LOC_DEPOSIT_FRACTION } from "@/lib/lineOfCredit/locMath";
import {
  isNominationWindowOpen,
  CHAIR_ACCEPTANCE_WINDOW_TURNS,
} from "@/lib/turn/centralBankChairSelection";
import {
  countryTurnTariffInflationExposure,
  loadTurnTariffInflationExposure,
} from "@/lib/tariffs/tariffInflationExposure";
import {
  buildCentralBankBootstrapUpdate,
  getCentralBankScope,
  getMonetaryPolicyScope,
  getBankId,
} from "@/lib/centralBank/helpers";
import { isBankGovernmentControlledLive } from "@/lib/centralBank/governance";
import { boardCanCarryMotions } from "@/lib/centralBank/fomc";
import { isFomcEnabled } from "@/lib/centralBank/rules/fomcSystem";
import { isNationalIssuer } from "@/lib/extraction/contractIssuerAuth";
import { buildFullReservePortfolioSummary } from "@/lib/centralBank/reservePortfolio";
import {
  RESERVE_POOL_TRANSFER_COOLDOWN_TURNS,
  computeReservePoolTransferLimits,
  turnsUntilReservePoolTransferReady,
} from "@/lib/centralBank/reservePoolTransfer";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { savingsLedgerCollection } from "@/lib/db/repositories/savingsLedger";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { statesCollection } from "@/lib/db/repositories/states";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { locLedgerCollection } from "@/lib/db/repositories/locLedger";

type ViewerCharacter = Character | null;

export function alignInflationBreakdownToDisplayRate(params: {
  displayRate: number | null | undefined;
  computedRate: number;
  breakdown: InflationBreakdown;
}) {
  const displayRate =
    typeof params.displayRate === "number" && Number.isFinite(params.displayRate)
      ? params.displayRate
      : params.computedRate;
  const delta = displayRate - params.computedRate;

  return {
    currentInflation: displayRate,
    inflationBreakdownTotal: displayRate,
    inflationBreakdown: {
      ...params.breakdown,
      reconciliation: delta,
    },
  };
}

/**
 * Build the chair-data DTO for a central bank, surfacing whether the chair is
 * held by a player/NPP-politician (`"character"`) or by an autonomous technocrat
 * NPP (`"npp"`). When `chairMode === "npp"`, the technocrat NPP is looked up from
 * the `npps` collection by `bank.chairNppId` and its name flows through as the
 * chair's display name. Falls back to the legacy `chairCharacterId` lookup for
 * character chairs.
 */
export async function buildCentralBankChairData(
  db: Db,
  bank: CentralBank
): Promise<{
  chairData: {
    name: string;
    avatarUrl?: string;
    partyId?: string;
    partyName?: string;
    characterId: string;
    sequentialId?: number;
  } | null;
  chairMode: "character" | "npp";
  chairNppId: string | null;
}> {
  const chairMode: "character" | "npp" = bank.chairMode === "npp" ? "npp" : "character";
  const chairNppId = bank.chairNppId ? bank.chairNppId.toString() : null;

  if (chairMode === "npp") {
    // Autonomous technocrat chair: resolve the NPP by id. If the NPP doc is
    // missing (stale chairNppId), return the empty-chair state rather than
    // falling through to the character lookup — otherwise a leftover
    // chairCharacterId would render a player name under the "Autonomous Chair
    // (AI)" badge (M1). chairMode "npp" never resolves to a character.
    const npp = bank.chairNppId
      ? await nppsCollection(db).findOne(
          { _id: bank.chairNppId },
          { projection: { _id: 1, name: 1, avatarUrl: 1 } }
        )
      : null;
    return {
      chairData: npp
        ? {
            characterId: npp._id.toHexString(),
            name: npp.name,
            avatarUrl: npp.avatarUrl,
          }
        : null,
      chairMode,
      chairNppId,
    };
  }

  let chairData: {
    name: string;
    avatarUrl?: string;
    partyId?: string;
    partyName?: string;
    characterId: string;
    sequentialId?: number;
  } | null = null;

  if (bank.chairCharacterId) {
    const character = await charactersCollection(db).findOne({
      _id: new ObjectId(bank.chairCharacterId),
    });
    if (character) {
      const chairParty =
        character.party != null
          ? await politicalPartiesCollection(db).findOne({
              sequentialId: Number(character.party),
              countryId: character.countryId,
            })
          : null;
      chairData = {
        characterId: character._id.toHexString(),
        sequentialId: character.sequentialId,
        name: character.name,
        avatarUrl: character.avatarUrl,
        partyId: character.party,
        partyName: chairParty?.name,
      };
    }
  }

  return { chairData, chairMode, chairNppId };
}

export async function loadCountryCentralBankDetail(params: {
  db?: Db;
  countryId: CountryId;
  viewer: {
    isAdmin: boolean;
    character: ViewerCharacter;
  } | null;
}) {
  const { countryId, viewer } = params;
  const db = params.db ?? (await getDb());
  const config = COUNTRY_CONFIGS[countryId];
  if (!config) {
    return { ok: false as const, status: 404, error: "Country not found" };
  }

  const [gameState, { bankId, memberCountries, intorgId }, nationalBudget] = await Promise.all([
    getGameStateCore(db),
    getCentralBankScope(db, countryId),
    federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(countryId) } as { _id: "federal" },
      { projection: { _id: 1 } }
    ),
  ]);
  // The turn reads every bank on record, so viewing a country that is not in
  // this world must not add one.
  const bank = await centralBanksCollection(db).findOneAndUpdate(
    { _id: bankId },
    buildCentralBankBootstrapUpdate(countryId, bankId, intorgId, undefined, gameState?.currentYear),
    { upsert: nationalBudget != null, returnDocument: "after" }
  );

  if (!bank && !nationalBudget) {
    return { ok: false as const, status: 404, error: "This country has no central bank yet" };
  }
  if (!bank) {
    return { ok: false as const, status: 500, error: "Failed to load central bank" };
  }

  const visibleChairPending =
    isFedChairCountry(bank.countryId) && !bank.chairSelectionPending?.fomcNominationId
      ? null
      : bank.chairSelectionPending;

  const financialBankId = getBankId(countryId);
  const financialBank =
    financialBankId === bankId
      ? bank
      : await centralBanksCollection(db).findOne({ _id: financialBankId });
  if (!financialBank)
    return { ok: false as const, status: 503, error: "National financial account unavailable" };

  const policyScope = await getMonetaryPolicyScope(db, countryId);
  const policyCurrency = policyScope.currencyCode;
  const policyBank =
    policyScope.bankId === bankId
      ? bank
      : await centralBanksCollection(db).findOne({ _id: policyScope.bankId });
  if (!policyBank)
    return { ok: false as const, status: 503, error: "Monetary authority unavailable" };
  const isPolicyChair =
    viewer?.character != null &&
    String(policyBank.chairCharacterId) === String(viewer.character._id);

  // Governance: who sets the rate here. The pre-1997 Bank of England is
  // government-controlled by default; legislation can override either way.
  // Keyed on the bank's HOME country: SCO/WAL reach the same BoE doc, and its
  // governance (and the government that holds the pen) is the UK's.
  const bankHomeCountryId = (policyBank.countryId ?? countryId) as CountryId;
  // Independent of one another once the bank doc is loaded — one round.
  // Member budgets feed the same real-GDP-weighted union inflation anchor the turn settles.
  const unionMemberIds = policyScope.memberCountries.length > 1 ? policyScope.memberCountries : [];
  const [
    governmentControlled,
    { chairData, chairMode, chairNppId },
    forexEnabled,
    budgetDoc,
    [euroScope, unionMemberBudgets],
  ] = await Promise.all([
    isBankGovernmentControlledLive(policyBank, bankHomeCountryId),
    buildCentralBankChairData(db, bank),
    isForexEnabled(),
    federalBudgetCollection(db).findOne({ _id: getNationalBudgetId(countryId) } as {
      _id: "federal";
    }),
    unionMemberIds.length > 0
      ? Promise.all([
          loadActiveEuroMonetaryScope(db),
          federalBudgetCollection(db)
            .find(
              { _id: { $in: unionMemberIds.map((memberId) => getNationalBudgetId(memberId)) } },
              { projection: { gdp: 1, currencyCode: 1, economicFactors: 1 } }
            )
            .toArray(),
        ])
      : Promise.resolve([undefined, []] as const),
  ]);
  const unionBudgetsById = new Map(
    unionMemberBudgets.map((memberBudget) => [String(memberBudget._id), memberBudget])
  );
  const unionInflationAnchor =
    euroScope && unionMemberIds.length > 1
      ? computeMonetaryUnionInflationAnchor(
          unionMemberIds.flatMap((memberId) => {
            const memberBudget = unionBudgetsById.get(getNationalBudgetId(memberId));
            if (!memberBudget) return [];
            const inflationRate = memberBudget.economicFactors?.inflationRate;
            if (typeof inflationRate !== "number" || !Number.isFinite(inflationRate)) return [];
            const sameAsUnionCurrency =
              !memberBudget.currencyCode || memberBudget.currencyCode === euroScope.anchorCurrency;
            return [
              {
                gdpLocal: memberBudget.gdp ?? 0,
                householdPriceIndex: memberBudget.economicFactors?.householdPriceIndex,
                ledgerUnitsPerAnchorUnit: sameAsUnionCurrency
                  ? 1
                  : euroScope.union?.members[memberId]?.ledgerUnitsPerAnchorUnit,
                inflationRate,
                expectedInflation: memberBudget.economicFactors?.expectedInflation,
              },
            ];
          })
        )
      : undefined;
  const viewerSetsRate =
    governmentControlled && viewer?.character
      ? await isNationalIssuer(db, bankHomeCountryId, viewer.character._id)
      : false;
  // The pending-appointment card told the nominee an offer was
  // waiting and gave them nowhere to accept it. The accept and decline routes
  // already existed; only the button was missing. Flag the nominee so the card
  // can show it to them and to nobody else.
  const viewerIsChairNominee =
    viewer?.character != null &&
    visibleChairPending?.characterId != null &&
    String(visibleChairPending?.characterId) === String(viewer.character._id);

  const isAdmin = viewer?.isAdmin === true;
  let isChair = false;
  let isExecutive = false;
  let userCashOnHand = 0;
  // Preset-aware: 2027 euro members quote EUR. gameState is already loaded
  // above, so no new read. The EUR anchor lookup below then resolves to DE.
  const nationalCurrency = getSeedCurrencyCode(countryId, gameState?.preset ?? "");
  let rateMap: Partial<Record<CurrencyCode, number>> | undefined;
  let forexSpreadStrength = FOREX_SPREAD_STRENGTH_DEFAULT;
  let forexSpreadStrengthLastChangedTurn: number | null = null;
  if (forexEnabled) {
    const rateDocs = await exchangeRatesCollection(db).find({}).toArray();
    rateMap = Object.fromEntries(rateDocs.map((rate) => [rate.currencyCode, rate.rate])) as Partial<
      Record<CurrencyCode, number>
    >;
    // Spread strength lives on the currency's anchor exchangeRates doc.
    const anchorId = getCountryIdForCurrency(policyCurrency ?? nationalCurrency);
    const myRateDoc = rateDocs.find((r) => r._id === anchorId);
    if (myRateDoc) {
      forexSpreadStrength = clampForexSpreadStrength(myRateDoc.forexSpreadStrength);
      forexSpreadStrengthLastChangedTurn = myRateDoc.forexSpreadStrengthLastChangedTurn ?? null;
    }
  }
  let userLobbyLiquid = 0;
  let userHomeCurrency: CurrencyCode = nationalCurrency;
  let userHomeLiquid = 0;

  if (viewer?.character) {
    const myChar = viewer.character;
    if (bank.chairCharacterId && myChar._id.equals(bank.chairCharacterId)) {
      isChair = true;
    }
    userCashOnHand = getTotalPersonalWealth(myChar, forexEnabled, rateMap);
    userHomeCurrency = getHomeCurrency(myChar, gameState?.preset);
    if (forexEnabled) {
      userLobbyLiquid = getPersonalBalance(myChar, nationalCurrency, true);
      userHomeLiquid = getPersonalBalance(myChar, userHomeCurrency, true);
    } else {
      userLobbyLiquid = myChar.cashOnHand ?? 0;
      userHomeLiquid = userLobbyLiquid;
    }

    const execOffice = COUNTRY_CONFIGS[myChar.countryId as CountryId]?.officeTypes.find(
      (office) => office.isExecutive
    );
    if (
      memberCountries.includes(myChar.countryId as CountryId) &&
      execOffice &&
      myChar.currentOffice?.type === execOffice.key
    ) {
      isExecutive = true;
    }
  }

  const rateScale = getRateScale(policyBank.primeRate);
  const recentHistory = policyBank.rateHistory.slice(-20).reverse();

  const currentInflation = budgetDoc?.economicFactors?.inflationRate ?? 2.5;
  // The rate API measures the widened hike cap on the bank's home country, which
  // differs from the viewed country only inside a shared-currency area.
  const anchorBudgetDoc =
    bankHomeCountryId === countryId
      ? budgetDoc
      : await federalBudgetCollection(db).findOne(
          { _id: getNationalBudgetId(bankHomeCountryId) } as { _id: "federal" },
          {
            projection: { "economicFactors.inflationRate": 1 },
          }
        );
  const rateInflationValue = anchorBudgetDoc?.economicFactors?.inflationRate ?? null;
  const currentTurn = gameState?.currentTurn ?? 0;

  const nationalDocId = getNationalDocId(countryId);
  const fxCurrencyCode =
    gameState?.preset !== undefined
      ? getSeedCurrencyCode(countryId, gameState.preset)
      : COUNTRY_CURRENCY_MAP[countryId];
  const fxAnchorCountryId = fxCurrencyCode ? getCountryIdForCurrency(fxCurrencyCode) : countryId;
  const [
    gameConfig,
    nationalMetrics,
    commodityPressureSnapshots,
    savingsFlowAgg,
    ownFxDocForBreakdown,
    tariffExposureSnapshot,
  ] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          lineOfCreditEnabled: 1,
          moneySupplyEnabled: 1,
          inflationRegimeV2Enabled: 1,
          consumerInflationExpectationsEnabled: 1,
          fomcEnabled: 1,
        },
      }
    ),
    nationalDocId
      ? macroMetricsCollection(db).findOne({ _id: nationalDocId })
      : Promise.resolve(null),
    loadCommodityPressureSnapshots(db, currentTurn),
    savingsLedgerCollection(db)
      .aggregate<{
        _id: { type: string };
        total: number;
      }>(buildSavingsFlowPipeline(currentTurn, bankHomeCountryId))
      .toArray(),
    exchangeRatesCollection(db).findOne({ _id: countryId }),
    loadTurnTariffInflationExposure(db, currentTurn),
  ]);
  const fxDocForBreakdown =
    ownFxDocForBreakdown ??
    (fxAnchorCountryId !== countryId
      ? await exchangeRatesCollection(db).findOne({ _id: fxAnchorCountryId })
      : null);

  const breakdownUnemployment = nationalMetrics?.economic?.unemploymentRate?.value ?? 5.0;
  const breakdownGdpGrowth =
    nationalMetrics?.economic?.gdpGrowth?.value ??
    getEraTrendGdpGrowth(countryId, gameState?.currentYear) ??
    2.5;
  const tariffExposure = countryTurnTariffInflationExposure(tariffExposureSnapshot, countryId);
  const breakdownTariffRate = tariffExposure.tariffRate;
  // Same rate-of-change commodity signal the turn uses (never level vs seed basePrice).
  const breakdownCommodityPressure = commodityPressureForCountry(
    commodityPressureSnapshots,
    countryId
  );
  const breakdownShortagePressure = commodityShortagePressureForCountry(
    commodityPressureSnapshots,
    countryId
  );
  const savingsDeposits = savingsFlowAgg.find((row) => row._id.type === "deposit")?.total ?? 0;
  const savingsWithdrawals = savingsFlowAgg.find((row) => row._id.type === "withdraw")?.total ?? 0;
  const totalSavingsBalance = bank.nationalSavingsBalance ?? 0;
  const breakdownSavingsPressure = savingsFlowPressureRatio(
    savingsWithdrawals - savingsDeposits,
    savingsDeposits + savingsWithdrawals,
    totalSavingsBalance
  );
  // Same finite-window FX pass-through the turn uses (never level vs seed baseRate).
  const breakdownForexPressure = calculateFxInflationPressure(
    fxDocForBreakdown?.rateHistory ?? [],
    currentTurn
  );

  const primeRateHistory = policyBank.interestRateHistory?.map((snapshot) => snapshot.rate) ?? [];
  const effectiveRate = computeEffectivePrimeRate(policyBank.primeRate, primeRateHistory);
  const gdp = budgetDoc?.gdp || 27_000_000_000_000;
  const surplusToGdp = (budgetDoc?.surplus ?? 0) / gdp;
  const breakdownMoneyCurrency = fxCurrencyCode ?? nationalCurrency;
  // Turn inflation reads the last settled snapshot strictly before the turn
  // (`turn < currentTurn`); the money-supply card itself shows the latest row.
  const [latestMoneySupply, moneySeries, gapStates] = await Promise.all([
    moneySupplySnapshotsCollection(db).findOne(
      { currencyCode: nationalCurrency },
      { sort: { turn: -1 } }
    ),
    moneySupplySnapshotsCollection(db)
      .find(
        {
          currencyCode: breakdownMoneyCurrency,
          turn: { $gte: currentTurn - POLICY_HISTORY_TURNS, $lte: currentTurn },
        },
        {
          projection: {
            turn: 1,
            m2: 1,
            governmentLiquid: 1,
            organizationLiquid: 1,
            overnightRepoBalance: 1,
            accountingVersion: 1,
            annualizedM2GrowthPct: 1,
          },
        }
      )
      .toArray(),
    statesCollection(db)
      .find(
        { countryId },
        { projection: { gdp: 1, outputGap: 1, outputTrendGrowth: 1, realOutputStartTurn: 1 } }
      )
      .toArray(),
  ]);
  moneySeries.sort((a, b) => b.turn - a.turn);
  const moneyForBreakdown = moneySeries.find((row) => row.turn < currentTurn);
  const measuredGap = nationalOutputGap(gapStates ?? [], currentTurn);
  const eraTargetInflation = getInflationTarget(countryId, gameState?.currentYear);
  const breakdownTargetInflation = resolveEffectiveInflationTarget(
    eraTargetInflation,
    policyBank.targetInflationOverride
  );
  const breakdownNeutralPrimeRate = getNeutralPrimeRate(countryId, gameState?.currentYear);
  const breakdownMoneyGrowthCoeff = moneyGrowthCoefficient(
    resolveMonetaryRegime(fxDocForBreakdown?.monetaryRegime),
    PEGGED_MONEY_GROWTH_COEFF
  );
  const breakdownCentralBankScrutiny =
    typeof policyBank.chairInfamy === "number" && Number.isFinite(policyBank.chairInfamy)
      ? policyBank.chairInfamy
      : 0;
  const effectivePolicyStancePressure = computeToolkitPolicyPressurePp({
    basePolicyStancePressure: bank.policyInflationPressure ?? 0,
    bankReserveRequirement: policyBank.bankReserveRequirement,
    baselineReserveRequirement: defaultReserveRequirement(getEraUnitScale(gameState?.preset)),
    iorbRate: policyBank.iorbRate,
    overnightRepoBalance: policyBank.overnightRepoBalance,
    externalBroadMoney: policyBank.externalBroadMoney,
    primeRate: policyBank.primeRate,
    forwardGuidance: policyBank.forwardGuidance,
    credibilityMultiplier: transmissionMultiplier(breakdownCentralBankScrutiny),
  });
  const nationalCostOfLiving = nationalMetrics?.economic?.costOfLiving?.value ?? 100;
  const nationalCostOfLivingBaseline = getCostOfLivingNeutralIndex(gameState?.startingYear);
  const breakdownHousingCostPressure = computeHousingCostPressure(
    nationalCostOfLiving,
    nationalCostOfLivingBaseline
  );

  const consumerExpectationsEnabled = gameConfig?.consumerInflationExpectationsEnabled === true;
  const persistedInflation = budgetDoc?.economicFactors?.inflationRate ?? 2.5;
  const reconstructedExpectedHistory = reconstructExpectedInflationHistory({
    inflationHistory: bank.inflationHistory ?? [],
    persistedExpectedHistory: bank.expectedInflationHistory ?? [],
    targetInflation: breakdownTargetInflation,
    chairInfamy: breakdownCentralBankScrutiny,
    forwardGuidance: policyBank.forwardGuidance ?? "neutral",
  });
  const expectedInflationValue =
    typeof budgetDoc?.economicFactors?.expectedInflation === "number" &&
    Number.isFinite(budgetDoc.economicFactors.expectedInflation)
      ? budgetDoc.economicFactors.expectedInflation
      : (reconstructedExpectedHistory.at(-1)?.rate ?? persistedInflation);
  const offTargetInflationStreakValue =
    typeof budgetDoc?.economicFactors?.offTargetInflationStreak === "number" &&
    Number.isFinite(budgetDoc.economicFactors.offTargetInflationStreak)
      ? Math.trunc(budgetDoc.economicFactors.offTargetInflationStreak)
      : 0;
  const moneySupplyGrowthForBreakdown =
    gameConfig?.moneySupplyEnabled === true
      ? (currentMoneyGrowth(moneyForBreakdown) ?? breakdownGdpGrowth)
      : breakdownGdpGrowth;

  const { rate: computedInflationRate, breakdown: computedInflationBreakdown } =
    calculateInflationWithBreakdown({
      targetInflation: breakdownTargetInflation,
      neutralPrimeRate: breakdownNeutralPrimeRate,
      unemployment: breakdownUnemployment,
      gdpGrowth: breakdownGdpGrowth,
      primeRate: policyBank.primeRate,
      primeRateHistory,
      surplusToGdp,
      tariffRate: breakdownTariffRate,
      wageGrowth: budgetDoc?.economicFactors?.wageGrowth ?? 3.0,
      commodityPressure: breakdownCommodityPressure,
      shortagePressure: breakdownShortagePressure,
      regimeV2Enabled: gameConfig?.inflationRegimeV2Enabled === true,
      consumerExpectationsEnabled,
      expectedInflation: expectedInflationValue,
      offTargetInflationStreak: offTargetInflationStreakValue,
      forexPressure: breakdownForexPressure,
      savingsPressure: breakdownSavingsPressure,
      housingCostPressure: breakdownHousingCostPressure,
      previousInflation: persistedInflation,
      policyStancePressure: effectivePolicyStancePressure,
      moneySupplyGrowthPct: moneySupplyGrowthForBreakdown,
      moneyGrowthCoeff: breakdownMoneyGrowthCoeff,
      centralBankScrutiny: breakdownCentralBankScrutiny,
      ...(measuredGap ? { outputGap: measuredGap.gap, outputGapWeight: measuredGap.weight } : {}),
    });
  const {
    currentInflation: displayInflation,
    inflationBreakdownTotal,
    inflationBreakdown,
  } = alignInflationBreakdownToDisplayRate({
    displayRate: currentInflation,
    computedRate: computedInflationRate,
    breakdown: computedInflationBreakdown,
  });
  const halfStep = activeSubhourBase(
    budgetDoc?.subhourStep,
    budgetDoc?.subhourBase?.inflation,
    currentTurn + 1
  );
  const consumerExpectationsOutlook = simulateBaselineInflationOutlook({
    primeRateHistory,
    startOfTurnInflation: halfStep
      ? restoreAdditive(displayInflation, halfStep.inflationRate)
      : displayInflation,
    latestMoneyGrowth: gameConfig?.moneySupplyEnabled ? currentMoneyGrowth(moneySeries[0]) : null,
    moneyHistory: gameConfig?.moneySupplyEnabled ? policyStockHistory(moneySeries) : undefined,
    v2Inputs: {
      targetInflation: breakdownTargetInflation,
      neutralPrimeRate: breakdownNeutralPrimeRate,
      unemployment: breakdownUnemployment,
      gdpGrowth: breakdownGdpGrowth,
      primeRate: policyBank.primeRate,
      effectivePrimeRate: effectiveRate,
      surplusToGdp,
      tariffRate: breakdownTariffRate,
      wageGrowth: budgetDoc?.economicFactors?.wageGrowth ?? 3.0,
      commodityPressure: breakdownCommodityPressure,
      shortagePressure: breakdownShortagePressure,
      forexPressure: breakdownForexPressure,
      savingsPressure: breakdownSavingsPressure,
      previousInflation: displayInflation,
      policyStancePressure: effectivePolicyStancePressure,
      moneySupplyGrowthPct: moneySupplyGrowthForBreakdown,
      moneyGrowthCoeff: breakdownMoneyGrowthCoeff,
      centralBankScrutiny: breakdownCentralBankScrutiny,
      ...(measuredGap ? { outputGap: measuredGap.gap, outputGapWeight: measuredGap.weight } : {}),
      ...(unionInflationAnchor
        ? {
            unionExpectedInflation: unionInflationAnchor.unionExpectedInflation,
            unionRealizedInflation: unionInflationAnchor.unionRealizedInflation,
          }
        : {}),
    },
    expectedInflation: expectedInflationValue,
    offTargetInflationStreak: offTargetInflationStreakValue,
    forwardGuidance: policyBank.forwardGuidance ?? "neutral",
    horizonTurns: 12,
  });

  const nominationWindowOpen = isNominationWindowOpen(bank, currentTurn);
  const chairSelectionPending = visibleChairPending
    ? {
        characterId: visibleChairPending.characterId.toString(),
        characterName: visibleChairPending.characterName,
        pool: visibleChairPending.pool,
        proposedAt: visibleChairPending.proposedAt.toISOString(),
        proposedAtTurn: visibleChairPending.proposedAtTurn ?? null,
        // Turns the nominee has left to accept before the pick auto-lapses and
        // re-selects. Null when proposedAtTurn is absent (legacy pending docs).
        acceptanceTurnsRemaining:
          typeof visibleChairPending.proposedAtTurn === "number"
            ? Math.max(
                0,
                CHAIR_ACCEPTANCE_WINDOW_TURNS - (currentTurn - visibleChairPending.proposedAtTurn)
              )
            : null,
      }
    : null;

  const pendingChairRequiresMyResponse =
    visibleChairPending != null &&
    viewer?.character != null &&
    viewer.character._id.equals(visibleChairPending.characterId);

  const nominations = (bank.nominations ?? []).map((nomination) => ({
    characterId: nomination.characterId.toString(),
    characterName: nomination.characterName,
    nominatedByName: nomination.nominatedByName,
    nominatedAt: nomination.nominatedAt,
  }));

  const lobbyTotalsMap = new Map<
    string,
    { characterId: string; characterName: string; totalAmount: number }
  >();
  for (const entry of bank.lobbyingPool ?? []) {
    const key = entry.targetCharacterId.toString();
    const existing = lobbyTotalsMap.get(key);
    if (existing) {
      existing.totalAmount += entry.amount;
    } else {
      lobbyTotalsMap.set(key, {
        characterId: key,
        characterName: entry.targetCharacterName,
        totalAmount: entry.amount,
      });
    }
  }

  const lobbyCharIds = [...lobbyTotalsMap.keys()].map((id) => new ObjectId(id));
  const lobbyChars =
    lobbyCharIds.length > 0
      ? await charactersCollection(db)
          .find({ _id: { $in: lobbyCharIds } })
          .project<Pick<Character, "_id" | "avatarUrl" | "sequentialId">>({
            _id: 1,
            avatarUrl: 1,
            sequentialId: 1,
          })
          .toArray()
      : [];
  const lobbyAvatarMap = new Map(
    lobbyChars.map((character) => [character._id.toString(), character.avatarUrl ?? null])
  );
  const lobbySeqIdMap = new Map(
    lobbyChars.map((character) => [character._id.toString(), character.sequentialId])
  );
  const lobbyingTotals = Array.from(lobbyTotalsMap.values())
    .map((entry) => ({
      ...entry,
      avatarUrl: lobbyAvatarMap.get(entry.characterId) ?? null,
      sequentialId: lobbySeqIdMap.get(entry.characterId),
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  const homeCurrency = nationalCurrency;
  const [locAgg, savingsInterestAgg, locInterestAccrualAgg, locPaymentInterestAgg] =
    await Promise.all([
      charactersCollection(db)
        .aggregate<{ totalBalance: number; totalArrears: number }>([
          {
            $match: {
              $or: [
                { [`lineOfCredit.balances.${homeCurrency}`]: { $gt: 0 } },
                { [`lineOfCredit.arrears.${homeCurrency}`]: { $gt: 0 } },
              ],
            },
          },
          {
            $group: {
              _id: null,
              totalBalance: {
                $sum: { $ifNull: [`$lineOfCredit.balances.${homeCurrency}`, 0] },
              },
              totalArrears: {
                $sum: { $ifNull: [`$lineOfCredit.arrears.${homeCurrency}`, 0] },
              },
            },
          },
        ])
        .toArray(),
      savingsLedgerCollection(db)
        .aggregate<{ total: number }>([
          { $match: { countryId, type: "interest", currencyCode: homeCurrency } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ])
        .toArray(),
      locLedgerCollection(db)
        .aggregate<{ total: number }>([
          { $match: { countryId, type: "interest", currencyCode: homeCurrency } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ])
        .toArray(),
      locLedgerCollection(db)
        .aggregate<{ total: number }>([
          {
            $match: {
              countryId,
              currencyCode: homeCurrency,
              type: { $in: ["auto_payment", "repay"] },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: { $ifNull: ["$interestPortion", 0] } },
            },
          },
        ])
        .toArray(),
    ]);

  const locRow = locAgg[0];
  const totalDeposits = financialBank.nationalSavingsBalance ?? 0;
  const bankReserves = financialBank.reserveBalance ?? 0;
  const reservePortfolio = buildFullReservePortfolioSummary({
    homeCurrency,
    reserveBalance: bankReserves,
    spreadFeeReserveBalances: financialBank.spreadFeeReserveBalances,
    rates: rateMap,
  });
  const totalLoansOutstanding = (locRow?.totalBalance ?? 0) + (locRow?.totalArrears ?? 0);
  const systemCap = (totalDeposits + bankReserves) * LOC_DEPOSIT_FRACTION;
  const availableCapacity = Math.max(0, systemCap - totalLoansOutstanding);
  const forexRevenue = financialBank.forexRevenue ?? 0;
  const reservePoolTransferLimits = computeReservePoolTransferLimits({
    forexRevenue,
    lendingReserves: bankReserves,
    totalDeposits,
    totalLoansOutstanding,
  });
  const reservePoolTransferCooldownRemaining = turnsUntilReservePoolTransferReady({
    currentTurn,
    lastTransferTurn: financialBank.lastReservePoolTransferTurn,
    isAdmin,
  });
  const reservePoolTransferNextTurn =
    financialBank.lastReservePoolTransferTurn != null
      ? financialBank.lastReservePoolTransferTurn + RESERVE_POOL_TRANSFER_COOLDOWN_TURNS
      : null;
  const savingsInterestExpenseLifetime = savingsInterestAgg[0]?.total ?? 0;
  const locInterestAccruedLifetime = locInterestAccrualAgg[0]?.total ?? 0;
  const locInterestReceivedLifetime = locPaymentInterestAgg[0]?.total ?? 0;
  const [moneySupply, eligibleQeBonds] = await Promise.all([
    Promise.resolve(latestMoneySupply),
    bondsCollection(db)
      .find(
        {
          issuerType: "sovereign",
          countryId,
          matured: false,
          defaulted: false,
        },
        {
          projection: {
            _id: 1,
            issuerName: 1,
            couponRate: 1,
            maturityTurn: 1,
            marketPrice: 1,
            publicFloat: 1,
            centralBankHoldings: 1,
            totalIssued: 1,
            qeSupportRatio: 1,
          },
        }
      )
      .toArray(),
  ]);

  const policyFx =
    policyCurrency === "EUR" && !countryHasFeature("deLib", countryId)
      ? await exchangeRatesCollection(db).findOne({ _id: "DE" })
      : fxDocForBreakdown;

  const interventionPolicy = policyFx ? effectiveInterventionPolicy(policyFx) : null;

  const fomcEnabled = isFomcEnabled(gameConfig);
  const hasBoard = (policyBank.fomcBoard?.length ?? 0) > 0 && !governmentControlled;
  const hasFunctionalBoard = hasBoard && boardCanCarryMotions(policyBank.fomcBoard ?? []);
  const committeeSeated = fomcEnabled && hasFunctionalBoard;
  const committeeDead = fomcEnabled && hasBoard && !hasFunctionalBoard;

  return {
    ok: true as const,
    body: {
      countryId,
      bankName: config.centralBank.name,
      abbreviation: config.centralBank.abbreviation,
      chairTitle: config.centralBank.chairTitle,
      currencyCode: nationalCurrency,
      primeRate: policyBank.primeRate,
      lastRateChangeTurn: policyBank.lastRateChangeTurn ?? null,
      chairControlsLocked: bank.chairControlsLocked === true,
      // A working committee owns the rate: the chair's direct control is gone and
      // the card must send players to the committee room instead of a dead POST.
      // Only a board with no seated governors is dead for this purpose; the
      // chair holds the rate directly until at least one governor is confirmed.
      committeeSeated,
      // A committee exists on the bank but has no seated governors, so the
      // chair sets the rate directly in the interim. Lets the page explain why.
      committeeDead,
      // False means FOMC rate meetings are disabled and the chair sets the rate directly.
      fomcEnabled,
      currentSavingsPressure: bank.currentSavingsPressure ?? 0,
      currentInflation: displayInflation,
      expectedInflation: expectedInflationValue,
      offTargetInflationStreak: offTargetInflationStreakValue,
      consumerExpectationsOutlook,
      inflationRegimeV2Enabled: gameConfig?.inflationRegimeV2Enabled === true,
      consumerInflationExpectationsEnabled: consumerExpectationsEnabled,
      inflationRegime: classifyInflationRegime(displayInflation, breakdownTargetInflation),
      targetInflation: breakdownTargetInflation,
      eraTargetInflation,
      // The pair the rate API measures the widened hike cap against: stored
      // national inflation and the bank's home-country target.
      rateInflation: rateInflationValue,
      rateTargetInflation: resolveEffectiveInflationTarget(
        getInflationTarget(bankHomeCountryId, gameState?.currentYear),
        policyBank.targetInflationOverride
      ),
      policyTools: {
        overnightRepoRate: policyBank.overnightRepoRate ?? null,
        overnightRepoTargetDrain: policyBank.overnightRepoTargetDrain ?? 0,
        overnightRepoBalance: policyBank.overnightRepoBalance ?? 0,
        overnightRepoInterestPaidLifetime: policyBank.overnightRepoInterestPaidLifetime ?? 0,
        iorbRate: resolveIorbRatePercent(policyBank.iorbRate, policyBank.primeRate),
        iorbRateRaw: policyBank.iorbRate ?? null,
        iorbInterestPaidLifetime: policyBank.iorbInterestPaidLifetime ?? 0,
        discountWindowSpreadPp: resolveDiscountWindowSpreadPp(policyBank.discountWindowSpreadPp),
        discountWindowRate: effectiveDiscountWindowRate(
          policyBank.primeRate,
          policyBank.discountWindowSpreadPp
        ),
        regQDepositCorridor: policyBank.regQDepositCorridor ?? null,
        regQLendingCorridor: policyBank.regQLendingCorridor ?? null,
        bankReserveRequirement: policyBank.bankReserveRequirement ?? null,
        targetInflationOverride: policyBank.targetInflationOverride ?? null,
        lastTargetChangeTurn: policyBank.lastTargetChangeTurn ?? null,
        forwardGuidance: policyBank.forwardGuidance ?? "neutral",
        forwardGuidanceNote: policyBank.forwardGuidanceNote ?? null,
        forwardGuidanceTurn: policyBank.forwardGuidanceTurn ?? null,
      },
      neutralPrimeRate:
        policyCurrency === "EUR"
          ? undefined
          : getNeutralPrimeRate(bankHomeCountryId, gameState?.currentYear),
      isSharedPolicyArea: policyCurrency === "EUR",
      inflationBreakdownTotal,
      inflationBreakdown,
      tariffExposure: {
        available: tariffExposure.available,
        mode: tariffExposure.mode,
        coveredCommodities: tariffExposure.coveredCommodities,
        householdFinal: {
          absorptionValue: tariffExposure.householdAbsorptionValue,
          importShare: tariffExposure.importShare,
          settledDuty: tariffExposure.householdTariffPaid,
          deliveredDuty: tariffExposure.householdDeliveredTariffPaid,
        },
        productionInput: {
          absorptionValue: tariffExposure.productionInputAbsorptionValue,
          importShare: tariffExposure.productionInputImportShare,
          settledDuty: tariffExposure.productionInputTariffPaid,
          deliveredDuty: tariffExposure.productionInputDeliveredTariffPaid,
        },
      },
      effectiveRate,
      rateScale,
      chair: chairData,
      chairMode,
      chairNppId,
      chairAppointedAt: bank.chairAppointedAt,
      chairInfamy: bank.chairInfamy ?? 0,
      resolveStreak: bank.resolveStreak ?? 0,
      chairTermExpiresAtTurn: bank.chairTermExpiresAtTurn ?? null,
      currentTurn,
      nominationWindowOpen,
      chairSelectionPending,
      pendingChairRequiresMyResponse,
      nominations,
      lobbyingTotals,
      rateHistory: recentHistory,
      interestRateHistory: policyBank.interestRateHistory ?? [],
      inflationHistory: bank.inflationHistory ?? [],
      expectedInflationHistory: reconstructedExpectedHistory,
      gdpGrowthHistory: bank.gdpGrowthHistory ?? [],
      savingsFlowHistory: bank.savingsFlowHistory ?? [],
      isChair,
      isPolicyChair,
      policyChairControlsLocked: policyBank.chairControlsLocked === true,
      monetaryAuthority: {
        countryId: bankHomeCountryId,
        bankId: policyScope.bankId,
        name: COUNTRY_CONFIGS[bankHomeCountryId]?.centralBank.name ?? policyScope.bankId,
      },
      isAdmin,
      isExecutive,
      governmentControlled,
      viewerSetsRate,
      viewerIsChairNominee,
      userCashOnHand,
      nationalCurrency,
      userLobbyLiquid,
      userHomeCurrency,
      userHomeLiquid,
      lineOfCreditEnabled: gameConfig?.lineOfCreditEnabled === true,
      balanceSheet: {
        homeCurrency,
        totalDeposits,
        bankReserves,
        reservePortfolio,
        forexRevenue,
        totalLoansOutstanding,
        systemCap,
        availableCapacity,
        reservePoolTransferMaxToLending: reservePoolTransferLimits.maxToLending,
        reservePoolTransferMaxToForex: reservePoolTransferLimits.maxToForex,
        reservePoolTransferCooldownRemaining,
        reservePoolTransferNextTurn,
      },
      bankFinancials: {
        homeCurrency,
        savingsInterestExpenseLifetime,
        locInterestAccruedLifetime,
        locInterestReceivedLifetime,
        sbaOutstanding: financialBank.sbaOutstanding ?? 0,
        sbaInterestReceived: financialBank.sbaInterestReceived ?? 0,
        sbaInterestPaid: budgetDoc?.sbaInterestPaid ?? 0,
        netInterestIncomeLifetime:
          locInterestAccruedLifetime +
          (financialBank.sbaInterestReceived ?? 0) -
          savingsInterestExpenseLifetime,
      },
      moneySupply:
        gameConfig?.moneySupplyEnabled === true && moneySupply
          ? {
              ...moneySupply,
              annualizedM2GrowthPct: currentMoneyGrowth(moneySupply),
              operations: financialBank.monetaryOperations ?? [],
              lastOperationTurn: financialBank.lastMonetaryOperationTurn ?? null,
              lastPolicyEvaluation: financialBank.lastMonetaryPolicyEvaluation
                ? {
                    ...financialBank.lastMonetaryPolicyEvaluation,
                    annualizedM2GrowthPct: currentMoneyGrowth(
                      financialBank.lastMonetaryPolicyEvaluation
                    ),
                    moneyGrowthReliable:
                      currentMoneyGrowth(financialBank.lastMonetaryPolicyEvaluation) != null &&
                      financialBank.lastMonetaryPolicyEvaluation.moneyGrowthReliable,
                  }
                : null,
              eligibleBonds: eligibleQeBonds.map((bond) => ({
                ...bond,
                _id: bond._id.toString(),
              })),
              curveSummary: summarizeSovereignCurve(
                eligibleQeBonds.map((bond) => ({
                  _id: bond._id.toString(),
                  couponRate: bond.couponRate,
                  maturityTurn: bond.maturityTurn,
                  marketPrice: bond.marketPrice,
                  publicFloat: bond.publicFloat,
                  centralBankHoldings: bond.centralBankHoldings ?? 0,
                  totalIssued: bond.totalIssued ?? 0,
                  qeSupportRatio: bond.qeSupportRatio ?? 0,
                })),
                currentTurn
              ),
            }
          : null,
      intervention: {
        previewContext:
          (isPolicyChair || isAdmin) && policyFx
            ? buildDefencePreviewContext(
                policyFx,
                policyBank,
                rateMap ?? {},
                currentTurn,
                gameState?.currentYear,
                (await loadSteadyCurrencies(db, gameState?.preset)).get(countryId)
              )
            : null,
        fxRegime: policyFx?.fxRegime ?? (interventionPolicy ? "band" : "float"),
        currencyCode: policyCurrency ?? nationalCurrency,
        baseRate: policyFx?.baseRate ?? null,
        currentRate: policyFx?.rate ?? null,
        policy: interventionPolicy
          ? {
              floor: interventionPolicy.floor,
              ceiling: interventionPolicy.ceiling,
              maxSpendPerTurn: interventionPolicy.maxSpendPerTurn,
              setByCharacterName: interventionPolicy.setByCharacterName,
              setAtTurn: interventionPolicy.setAtTurn,
              lastAdjustedAtTurn: interventionPolicy.lastAdjustedAtTurn,
              recentInterventions:
                isPolicyChair || isAdmin ? interventionPolicy.recentInterventions : [],
            }
          : null,
        forexRevenue: isPolicyChair || isAdmin ? (policyBank.forexRevenue ?? 0) : null,
        reserveBalance: isPolicyChair || isAdmin ? (policyBank.reserveBalance ?? 0) : null,
        // Chair-controlled spread-strength lever (public so all players see the
        // current setting; cooldown info lets the chair UI gate the slider).
        forexSpread: {
          strength: forexSpreadStrength,
          min: FOREX_SPREAD_STRENGTH_MIN,
          max: FOREX_SPREAD_STRENGTH_MAX,
          default: FOREX_SPREAD_STRENGTH_DEFAULT,
          cooldownTurns: FOREX_SPREAD_STRENGTH_COOLDOWN_TURNS,
          lastChangedTurn: forexSpreadStrengthLastChangedTurn,
          nextChangeTurn:
            forexSpreadStrengthLastChangedTurn != null
              ? forexSpreadStrengthLastChangedTurn + FOREX_SPREAD_STRENGTH_COOLDOWN_TURNS
              : currentTurn,
          turnsRemaining:
            forexSpreadStrengthLastChangedTurn != null
              ? Math.max(
                  0,
                  forexSpreadStrengthLastChangedTurn +
                    FOREX_SPREAD_STRENGTH_COOLDOWN_TURNS -
                    currentTurn
                )
              : 0,
          canEdit: isChair || isAdmin,
        },
      },
    },
  };
}
