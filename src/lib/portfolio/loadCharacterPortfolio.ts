import {
  personalPortfolioNetWorth,
  recordedPersonalNetWorth,
} from "@/lib/portfolio/rules/netWorth";
import { loadPlayerIncomeTaxSummary } from "@/lib/budget/playerIncomeTaxSummary";
import {
  holdingCostBasis,
  positionHoldingTerms,
  type ShareHoldingTerms,
} from "@/lib/corporations/rules/holdingTerms";
import { loadCharacterFundPortfolio } from "@/lib/indexFunds/corporationPortfolio";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import type { Character } from "@/lib/db/types/character";
import type { PortfolioHistory } from "@/lib/db/types/portfolioHistory";
import { BOND_UNIT_FACE_VALUE, BOND_MATURITY_LABELS } from "@/lib/db/types/bond";
import type { BondMaturityTurns } from "@/lib/db/types/bond";
import { getGameState } from "@/lib/gameState";
import { perTurnCouponPayment } from "@/lib/constants/bonds";
import { getBondIssuerDisplayName, isCorporateBond } from "@/lib/bonds/sovereign";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  getTotalPersonalWealth,
  getTotalPersonalLiquidWealth,
  getTotalSavingsWealth,
  getHomeCurrency,
} from "@/lib/currency/characterFunds";
import { computeLocDebtInternal } from "@/lib/lineOfCredit/netWorth";
import { loadSavingsApyForCharacter } from "@/lib/api/savings/savingsApy";
import {
  estimateSavingsAccrualFromApy,
  savingsAccrualAtApy,
  turnsUntilSavingsCredit,
} from "@/lib/currency/rules/savingsInterest";
import { getPublicShareQuote } from "@/lib/corporations/marketQuote";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  fillAuthoredEraRates,
  loadFxRatesByCurrency,
} from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { maybeAwardDollarBillionaire } from "@/lib/achievements/dollarBillionaire";
import { logger } from "@/lib/observability/logger";
import { portfolioHistoryCollection } from "@/lib/db/repositories/portfolioHistory";

type PortfolioHistoryReading = Pick<
  PortfolioHistory,
  | "turn"
  | "totalValue"
  | "netValue"
  | "stockValue"
  | "shortTermStockValue"
  | "longTermStockValue"
  | "bondValue"
  | "fundValue"
  | "cashValue"
  | "liquidCashValue"
  | "savingsCashValue"
  | "locDebtValue"
  | "incomeTaxDebtValue"
  | "exchangeRatesSnapshot"
>;

interface Holding {
  holdingTerms?: ShareHoldingTerms;
  holdingTurn?: number;
  corporationId: string;
  corporationName: string;
  sequentialId?: number;
  shares: number;
  sharePrice: number;
  /** Private shares have no market quote; the price is a valuation. */
  isPrivate?: boolean;
  totalValue: number;
  logoUrl?: string;
  brandColor?: string;
  avgCostPerShare: number | null;
  unrealizedPnl: number | null;
  unrealizedPnlPct: number | null;
  currencyCode?: CurrencyCode;
}

interface BondHolding {
  bondId: string;
  corporationId: string;
  corporationName: string;
  sequentialId?: number;
  units: number;
  faceValuePerUnit: number;
  couponRate: number;
  maturityLabel: string;
  maturityTurn: number;
  turnsRemaining: number;
  marketPrice: number;
  totalValue: number;
  defaulted: boolean;
  brandColor?: string;
  currencyCode?: CurrencyCode;
}

/**
 * Compute the authenticated character's portfolio payload (stock + bond holdings,
 * cash/savings, history). Shared by the GET route and the /portfolio server
 * component so the page can seed its initial data with a direct DB call instead
 * of a client self-fetch through the CDN.
 */
export interface LoadCharacterPortfolioOptions {
  /**
   * Skip the portfolio-history chart data (up to 500 snapshots, each carrying a
   * per-row FX map). `/actions` only reads four scalar totals from this
   * endpoint, and the history was measured at the bulk of its payload.
   */
  summary?: boolean;
  /** Profile viewers do not need private savings pricing or a gains baseline. */
  profile?: boolean;
}

export async function loadCharacterPortfolio(
  userId: string,
  options: LoadCharacterPortfolioOptions = {}
) {
  const [db, forexEnabled] = await Promise.all([getDb(), isForexEnabled()]);
  const character = await getCharacterByUserId(db, userId);

  if (!character) {
    return {
      holdings: [],
      bondHoldings: [],
      totalValue: 0,
      totalBondValue: 0,
      totalBondIncomePerTurn: 0,
      totalCapitalGains: 0,
      capitalGainsBaselineTurn: null,
      history: [],
    };
  }

  return loadPortfolioForCharacter(
    db,
    character,
    forexEnabled,
    options,
    !options.summary && !options.profile ? userId : undefined
  );
}

/** Shared valuation for owner and profile portfolio views. */
export async function loadPortfolioForCharacter(
  db: Db,
  character: Character,
  forexEnabled: boolean,
  options: LoadCharacterPortfolioOptions = {},
  awardUserId?: string
) {
  const charId = character._id;
  const gameState = await getGameState();
  const currentTurn = gameState?.currentTurn ?? 1;

  // Find all corporations where this character is a shareholder
  const corporations = await corporationsCollection(db)
    .find({ "shareholders.characterId": charId })
    .project({
      name: 1,
      sequentialId: 1,
      sharePrice: 1,
      isPrivate: 1,
      shareholders: 1,
      logoUrl: 1,
      brandColor: 1,
      liquidCurrencyCode: 1,
      countryId: 1,
    })
    .toArray();

  // Cross-corp share totals must anchor-normalize: sharePrice is stored in
  // each corp's liquidCurrencyCode (v0.2.6), so raw value += shares × quote
  // would mix ¥, £, $ numbers. Per-holding totalValue stays in the held
  // corp's local currency so the UI can render it with its own code.
  const liveRates = await loadFxRatesByCurrency(db);
  const fxByCurrency = await fillAuthoredEraRates(db, liveRates);
  const holdings: Holding[] = [];
  let totalValue = 0;

  for (const corp of corporations) {
    const sh = corp.shareholders.find(
      (s: { characterId?: ObjectId; shares: number }) =>
        s.characterId?.toString() === charId.toString()
    );
    if (!sh || sh.shares <= 0) continue;

    const quote = getPublicShareQuote(corp);
    const value = sh.shares * quote;
    const corpFxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    totalValue += corpLiquidCapitalToAnchor(value, corp, corpFxRate);

    const avgCostPerShare = sh.holdingTerms
      ? (holdingCostBasis(sh.holdingTerms) / sh.shares) * corpFxRate
      : sh.avgCostPerShare !== undefined
        ? sh.avgCostPerShare * (sh.avgCostBasisUnit === "anchor" ? corpFxRate : 1)
        : null;
    const unrealizedPnl =
      avgCostPerShare !== null
        ? Math.round((quote - avgCostPerShare) * sh.shares * 100) / 100
        : null;
    const unrealizedPnlPct =
      avgCostPerShare !== null && avgCostPerShare > 0
        ? Math.round(((quote - avgCostPerShare) / avgCostPerShare) * 10000) / 100
        : null;

    const corpCurrency = (corp.liquidCurrencyCode ??
      (corp.countryId && corp.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[corp.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined)) as CurrencyCode | undefined;

    holdings.push({
      ...(gameState?.stockHoldingTaxStartTurn !== undefined &&
      currentTurn >= gameState.stockHoldingTaxStartTurn
        ? {
            holdingTerms: positionHoldingTerms(
              sh,
              currentTurn,
              corpLiquidCapitalToAnchor(quote, corp, corpFxRate)
            ),
            holdingTurn: currentTurn,
          }
        : {}),
      corporationId: corp._id.toString(),
      corporationName: corp.name,
      sequentialId: corp.sequentialId,
      shares: sh.shares,
      sharePrice: quote,
      ...(corp.isPrivate === true ? { isPrivate: true } : {}),
      totalValue: Math.round(value * 100) / 100,
      logoUrl: corp.logoUrl,
      brandColor: corp.brandColor,
      avgCostPerShare,
      unrealizedPnl,
      unrealizedPnlPct,
      currencyCode: corpCurrency,
    });
  }

  // Sort by anchor-normalized value — cross-currency comparison requires normalizing first
  // so ¥13M CNY doesn't incorrectly outrank $500K USD purely due to exchange rate magnitude.
  holdings.sort((a, b) => {
    const aRate = a.currencyCode ? (fxByCurrency.get(a.currencyCode) ?? 1) : 1;
    const bRate = b.currencyCode ? (fxByCurrency.get(b.currencyCode) ?? 1) : 1;
    const aAnchor = aRate > 0 ? a.totalValue / aRate : a.totalValue;
    const bAnchor = bRate > 0 ? b.totalValue / bRate : b.totalValue;
    return bAnchor - aAnchor;
  });

  // Find all bonds where this character is a holder
  const bonds = await bondsCollection(db)
    .find({ "holders.characterId": charId, matured: false })
    .toArray();

  const bondHoldings: BondHolding[] = [];
  let totalBondValue = 0;
  let totalBondIncomePerTurn = 0;

  if (bonds.length > 0) {
    // Get corporation names for bonds
    const bondCorpIds = [
      ...new Set(bonds.filter(isCorporateBond).map((bond) => bond.corporationId.toString())),
    ];
    const bondCorps = await corporationsCollection(db)
      .find({ _id: { $in: bondCorpIds.map((id) => new ObjectId(id)) } })
      .project({ name: 1, sequentialId: 1, brandColor: 1 })
      .toArray();
    const bondCorpMap = new Map(bondCorps.map((c) => [c._id.toString(), c]));

    for (const bond of bonds) {
      const holder = bond.holders.find((h) => h.characterId?.toString() === charId.toString());
      if (!holder || holder.units <= 0) continue;

      const corp = bondCorpMap.get(bond.corporationId?.toString() ?? "");
      const value = holder.units * BOND_UNIT_FACE_VALUE * bond.marketPrice;
      // Bond face values are denominated in bond.currencyCode (v0.2.6);
      // normalize to ₳ for cross-bond summation.
      const bondCcy = (bond.currencyCode ??
        (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
          ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
          : undefined)) as CurrencyCode | undefined;
      const bondRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
      totalBondValue += bondCcy && bondRate > 0 ? value / bondRate : value;
      if (!bond.defaulted) {
        const couponLocal =
          perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE) * holder.units;
        totalBondIncomePerTurn += bondCcy && bondRate > 0 ? couponLocal / bondRate : couponLocal;
      }

      bondHoldings.push({
        bondId: bond._id.toString(),
        corporationId: bond.corporationId?.toString() ?? "",
        corporationName: getBondIssuerDisplayName(bond, corp?.name),
        sequentialId: corp?.sequentialId,
        units: holder.units,
        faceValuePerUnit: BOND_UNIT_FACE_VALUE,
        couponRate: bond.couponRate,
        maturityLabel:
          BOND_MATURITY_LABELS[bond.maturityTurns as BondMaturityTurns] ??
          `${bond.maturityTurns} turns`,
        maturityTurn: bond.maturityTurn,
        turnsRemaining: Math.max(0, bond.maturityTurn - currentTurn),
        marketPrice: bond.marketPrice,
        totalValue: Math.round(value * 100) / 100,
        defaulted: bond.defaulted,
        brandColor: corp?.brandColor,
        currencyCode: bondCcy,
      });
    }

    bondHoldings.sort((a, b) => b.totalValue - a.totalValue);
  }

  // Fetch portfolio history for chart — most recent 500 turns. Sort descending
  // server-side so a long-lived character's latest snapshots are returned, then
  // reverse to ascending for the chart consumer. The `earliestSnapshot` query
  // intentionally remains ascending+limit(1) — it anchors the capital-gains
  // baseline, not the chart.
  //
  // `summary` callers (/actions) need none of this: they read four scalar
  // totals, so both queries and the per-row FX snapshots are skipped.
  const summaryOnly = options.summary === true;
  const [historyDescending, earliestSnapshot] = summaryOnly
    ? [[] as PortfolioHistoryReading[], null as PortfolioHistoryReading | null]
    : await Promise.all([
        portfolioHistoryCollection(db)
          .find({ characterId: charId })
          .sort({ turn: -1 })
          .limit(500)
          .project<PortfolioHistoryReading>({
            _id: 0,
            turn: 1,
            totalValue: 1,
            netValue: 1,
            stockValue: 1,
            shortTermStockValue: 1,
            longTermStockValue: 1,
            bondValue: 1,
            fundValue: 1,
            cashValue: 1,
            liquidCashValue: 1,
            savingsCashValue: 1,
            locDebtValue: 1,
            incomeTaxDebtValue: 1,
            exchangeRatesSnapshot: 1,
          })
          .toArray(),
        options.profile
          ? Promise.resolve(null)
          : portfolioHistoryCollection(db)
              .find({ characterId: charId })
              .sort({ turn: 1 })
              .limit(1)
              .project<PortfolioHistoryReading>({
                _id: 0,
                turn: 1,
                totalValue: 1,
                netValue: 1,
                stockValue: 1,
                shortTermStockValue: 1,
                longTermStockValue: 1,
                bondValue: 1,
                fundValue: 1,
                cashValue: 1,
                liquidCashValue: 1,
                savingsCashValue: 1,
                locDebtValue: 1,
                exchangeRatesSnapshot: 1,
              })
              .next(),
      ]);
  const history = historyDescending.reverse();
  // Load exchange rates so multi-currency personal wealth is correctly summed
  let exchangeRates: Partial<Record<CurrencyCode, number>> | undefined;
  if (forexEnabled) {
    const ratesDocs = await exchangeRatesCollection(db).find({}).toArray();
    exchangeRates = Object.fromEntries(ratesDocs.map((r) => [r.currencyCode, r.rate])) as Partial<
      Record<CurrencyCode, number>
    >;
  }

  const currentCashWealth = getTotalPersonalWealth(character, forexEnabled, exchangeRates);
  const incomeTax = await loadPlayerIncomeTaxSummary(
    db,
    character,
    currentTurn,
    "characters",
    exchangeRates
  );
  const currentLocDebt = computeLocDebtInternal(character, exchangeRates ?? {});
  const historyWithDerivedNet = history.flatMap((point) => {
    const netValue = recordedPersonalNetWorth(point);
    return netValue == null ? [] : [{ ...point, netValue }];
  });
  const funds = await loadCharacterFundPortfolio(db, charId);
  const combinedTotal = totalValue + totalBondValue + funds.valueAnchor + currentCashWealth;
  const baselineValue = earliestSnapshot?.totalValue ?? combinedTotal;
  const totalCapitalGains = combinedTotal - baselineValue;

  const apyByCurrency = options.profile ? {} : await loadSavingsApyForCharacter(db, character);

  const interestEarnedByCurrency: Partial<Record<CurrencyCode, number>> =
    forexEnabled && character.currencyBalances?.interestEarned
      ? { ...character.currencyBalances.interestEarned }
      : !forexEnabled
        ? { [getHomeCurrency(character)]: character.savingsInterestEarnedLifetime ?? 0 }
        : {};

  const pendingSavingsInterestByCurrency: Partial<Record<CurrencyCode, number>> =
    forexEnabled && character.currencyBalances?.pendingSavingsInterest
      ? { ...character.currencyBalances.pendingSavingsInterest }
      : {};

  const estimatedSavingsAccrualPerTurn: Partial<Record<CurrencyCode, number>> = {};
  if (forexEnabled && character.currencyBalances?.savings) {
    for (const [code, bal] of Object.entries(character.currencyBalances.savings)) {
      const c = code as CurrencyCode;
      const apy = apyByCurrency[c];
      if (typeof bal === "number" && bal > 0 && apy != null && apy > 0) {
        const holder = character.currencyBalances?.savingsHolder?.[c];
        estimatedSavingsAccrualPerTurn[c] =
          holder == null || holder === "centralBank"
            ? savingsAccrualAtApy(bal, apy)
            : estimateSavingsAccrualFromApy(bal, apy, c);
      }
    }
  }

  if (awardUserId && ObjectId.isValid(awardUserId)) {
    try {
      const netWorth = personalPortfolioNetWorth({
        stockValue: Math.round(totalValue * 100) / 100,
        bondValue: Math.round(totalBondValue * 100) / 100,
        fundValue: funds.valueAnchor,
        cashValue: currentCashWealth,
        loanDebt: currentLocDebt,
        incomeTaxDebt: incomeTax.unpaidTaxAnchor,
      });
      await maybeAwardDollarBillionaire(
        db,
        new ObjectId(awardUserId),
        charId,
        netWorth,
        liveRates.get("USD")
      );
    } catch (error) {
      logger.error("Portfolio", "Could not award dollar billionaire achievement", error);
    }
  }

  return {
    holdings,
    totalFundValue: funds.valueAnchor,
    locDebtValue: currentLocDebt,
    incomeTaxDebtValue: incomeTax.unpaidTaxAnchor,
    incomeTax,
    bondHoldings,
    totalValue: Math.round(totalValue * 100) / 100,
    totalBondValue: Math.round(totalBondValue * 100) / 100,
    totalBondIncomePerTurn: Math.round(totalBondIncomePerTurn * 100) / 100,
    totalCapitalGains: Math.round(totalCapitalGains * 100) / 100,
    capitalGainsBaselineTurn: earliestSnapshot?.turn ?? null,
    history: historyWithDerivedNet,
    cashOnHand: currentCashWealth,
    liquidCashWealth: getTotalPersonalLiquidWealth(character, forexEnabled, exchangeRates),
    totalSavingsWealth: getTotalSavingsWealth(character, forexEnabled, exchangeRates),
    savingsBalances: character.currencyBalances?.savings ?? {},
    savingsAccountsOpened: character.savingsAccountsOpened ?? {},
    interestEarnedByCurrency,
    pendingSavingsInterestByCurrency,
    turnsUntilSavingsCredit: forexEnabled ? turnsUntilSavingsCredit(currentTurn) : null,
    estimatedSavingsAccrualPerTurn,
    apyByCurrency,
  };
}
