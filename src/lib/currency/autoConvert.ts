/**
 * Automatic purchase conversion estimates required currency and trades available
 * balances. Euro settlement fixes internal rates and uses common external quotes.
 */
import { charactersCollection } from "@/lib/db/repositories/characters";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { resolveEuroConversionQuotes } from "./euro/quotes";
import { euroLedgerCrossRate } from "./euro/rules";
import { loadEuroMonetaryUnion } from "./euro/service";
import {
  purchaseConversionMinimumSpend,
  purchaseConversionRequired,
  purchaseConversionSpend,
} from "./rules/purchaseConversion";
import type { Db, ObjectId } from "mongodb";
import type { TradeHistoryEntry } from "@/lib/db/types/tradeHistory";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import type { PersonalWealthHolder } from "@/lib/currency/characterFunds";
import { FOREX_ACTIVE_CURRENCIES } from "@/lib/constants/currencies";
import { getPersonalBalance, getHomeCurrency } from "@/lib/currency/characterFunds";
import {
  executeMarketMakerTrade,
  getCountryForCurrency,
  getCrossRate,
} from "@/lib/currency/marketMaker";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { tradeHistoryCollection } from "@/lib/db/repositories/tradeHistory";

interface AutoConvertParams {
  character: PersonalWealthHolder & { _id: ObjectId };
  requiredCurrency: CurrencyCode;
  requiredAmount: number;
  turn: number;
  forexEnabled: boolean;
  /** Collection to update — defaults to "characters" */
  collectionName?: "characters" | "imperialCharacters";
}

interface AutoConvertResult {
  /** Whether conversion was needed at all */
  needed: boolean;
  /** Whether the conversion succeeded (true if not needed) */
  success: boolean;
  /** Shortfall in the required currency */
  shortfall: number;
  /** Amount of home currency spent on conversion (including spread) */
  convertedAmount: number;
  /** Spread fee charged */
  spreadCharged: number;
  error?: string;
  /** Set by convertForExplicitPay when a trade ran, so a failed purchase can undo it. */
  conversion?: ExplicitPayConversion;
}

/** One executed explicit-pay conversion, enough to put the wallet back. */
export interface ExplicitPayConversion {
  characterId: ObjectId;
  collectionName: "characters" | "imperialCharacters";
  payCurrency: CurrencyCode;
  requiredCurrency: CurrencyCode;
  /** payCurrency taken from the wallet, spread included */
  paid: number;
  /** requiredCurrency credited to the wallet */
  received: number;
  spread: number;
  turn: number;
  tradeHistoryId?: ObjectId;
}

export interface TopUpPersonalBalanceParams {
  character: PersonalWealthHolder & { _id: ObjectId };
  targetCurrency: CurrencyCode;
  /** Stop once personal balance in `targetCurrency` is at least this much */
  minimumBalance: number;
  turn: number;
  forexEnabled: boolean;
  collectionName?: "characters" | "imperialCharacters";
}

export interface TopUpPersonalBalanceResult {
  success: boolean;
  /** True if at least one market-maker trade ran */
  needed: boolean;
  /** Sum of spread fees from executed trades */
  spreadChargedTotal: number;
  /** Sum of source-currency amounts spent */
  fromAmountTotal: number;
  error?: string;
}

/**
 * Drain other forex wallets into `targetCurrency` via the market maker (same spread as manual FX)
 * until `minimumBalance` is met or no further progress is possible.
 * Used so purchases denominated in one currency can spend liquid held in others.
 */
async function topUpPersonalBalanceInCurrency(
  db: Db,
  params: TopUpPersonalBalanceParams
): Promise<TopUpPersonalBalanceResult> {
  const {
    character,
    targetCurrency,
    minimumBalance,
    turn,
    forexEnabled,
    collectionName = "characters",
  } = params;

  if (!forexEnabled || !Number.isFinite(minimumBalance) || minimumBalance <= 0) {
    return { success: true, needed: false, spreadChargedTotal: 0, fromAmountTotal: 0 };
  }

  if (getPersonalBalance(character, targetCurrency, true) >= minimumBalance) {
    return { success: true, needed: false, spreadChargedTotal: 0, fromAmountTotal: 0 };
  }

  const personalSnap = character.currencyBalances?.personal ?? {};
  let otherLiquid = 0;
  for (const code of FOREX_ACTIVE_CURRENCIES) {
    if (code === targetCurrency) continue;
    otherLiquid += personalSnap[code] ?? 0;
  }
  if (otherLiquid <= 0) {
    return { success: true, needed: false, spreadChargedTotal: 0, fromAmountTotal: 0 };
  }

  const initialDoc = await personalWealthCollection(db, collectionName).findOne({
    _id: character._id,
  });

  // No DB row (e.g. unit tests without collection mocks) — skip consolidation safely.
  if (!initialDoc) {
    return { success: true, needed: false, spreadChargedTotal: 0, fromAmountTotal: 0 };
  }

  if (getPersonalBalance(initialDoc, targetCurrency, true) >= minimumBalance) {
    return { success: true, needed: false, spreadChargedTotal: 0, fromAmountTotal: 0 };
  }

  let spreadChargedTotal = 0;
  let fromAmountTotal = 0;
  let needed = false;

  const union = await loadEuroMonetaryUnion(db);
  for (let iter = 0; iter < 48; iter++) {
    const doc = await personalWealthCollection(db, collectionName).findOne({
      _id: character._id,
    });
    if (!doc) {
      return { success: true, needed, spreadChargedTotal, fromAmountTotal };
    }

    const targetBal = getPersonalBalance(doc, targetCurrency, true);
    if (targetBal >= minimumBalance) {
      return { success: true, needed, spreadChargedTotal, fromAmountTotal };
    }

    const shortfall = minimumBalance - targetBal;
    let progressed = false;

    for (const code of FOREX_ACTIVE_CURRENCIES) {
      if (code === targetCurrency) continue;

      const fresh = await personalWealthCollection(db, collectionName).findOne({
        _id: character._id,
      });
      if (!fresh) break;

      const sourceBal = getPersonalBalance(fresh, code, true);
      if (sourceBal <= 0) continue;

      const fromCountryId = getCountryForCurrency(code);
      const toCountryId = getCountryForCurrency(targetCurrency);
      if (!fromCountryId || !toCountryId) continue;

      const [rawFromExRate, rawToExRate] = await Promise.all([
        exchangeRatesCollection(db).findOne({ _id: fromCountryId }),
        exchangeRatesCollection(db).findOne({ _id: toCountryId }),
      ]);
      const [fromExRate, toExRate] = await resolveEuroConversionQuotes(
        db,
        rawFromExRate,
        rawToExRate,
        union
      );
      if (!fromExRate || !toExRate) {
        return {
          success: false,
          needed,
          spreadChargedTotal,
          fromAmountTotal,
          error: "Exchange rates not available",
        };
      }

      const fixedRate = euroLedgerCrossRate(union, code, targetCurrency);
      const crossRate = fixedRate ?? getCrossRate(fromExRate.rate, toExRate.rate);
      const spendAmount = purchaseConversionSpend(
        shortfall,
        crossRate,
        sourceBal,
        fixedRate != null,
        fromExRate.forexSpreadStrength
      );
      if (spendAmount <= 0) continue;

      const tradeResult = await executeMarketMakerTrade(db, {
        characterId: character._id,
        countryId: character.countryId as CountryId,
        fromCurrency: code,
        toCurrency: targetCurrency,
        amount: spendAmount,
        turn,
        collectionName,
        source: "auto_purchase",
      });

      if (tradeResult.success) {
        needed = true;
        progressed = true;
        spreadChargedTotal += tradeResult.spreadCharged;
        fromAmountTotal += tradeResult.fromAmount;
        break;
      }
    }

    if (!progressed) {
      return { success: true, needed, spreadChargedTotal, fromAmountTotal };
    }
  }

  return { success: true, needed, spreadChargedTotal, fromAmountTotal };
}

/**
 * Auto-convert helper for purchases requiring foreign currency.
 *
 * When a player lacks sufficient foreign currency for a purchase (stock, bond),
 * this helper converts the shortfall from their home currency at the plain market-maker spread.
 *
 * Flow:
 * 1. Check if player has enough of requiredCurrency -> no-op if sufficient
 * 2. If autoConvertEnabled is false -> return error directing player to exchange
 * 3. Calculate shortfall in requiredCurrency
 * 4. Reverse-calculate how much homeCurrency is needed (including spread)
 * 5. Check homeCurrency balance is sufficient
 * 6. Execute market maker trade for the shortfall amount
 */
export async function autoConvertForPurchase(
  db: Db,
  params: AutoConvertParams
): Promise<AutoConvertResult> {
  let { character } = params;
  const { requiredCurrency, requiredAmount, turn, forexEnabled } = params;
  const worldPreset = await getGameStatePresetOrDefault(db);
  const homeCurrency = getHomeCurrency(character, worldPreset);
  let topUpFromTotal = 0;
  let topUpSpreadTotal = 0;

  // Consolidate other forex wallets into the payment currency (market-maker spread applies).
  if (forexEnabled && character.autoConvertEnabled !== false) {
    const topUp = await topUpPersonalBalanceInCurrency(db, {
      character,
      targetCurrency: requiredCurrency,
      minimumBalance: requiredAmount,
      turn,
      forexEnabled,
      collectionName: params.collectionName,
    });
    if (!topUp.success) {
      return {
        needed: true,
        success: false,
        shortfall: Math.max(
          0,
          requiredAmount - getPersonalBalance(character, requiredCurrency, forexEnabled)
        ),
        convertedAmount: 0,
        spreadCharged: 0,
        error: topUp.error ?? "Could not consolidate currencies",
      };
    }
    topUpFromTotal = topUp.fromAmountTotal;
    topUpSpreadTotal = topUp.spreadChargedTotal;
    const fresh = await personalWealthCollection(db, params.collectionName ?? "characters").findOne(
      { _id: character._id }
    );
    if (fresh) character = fresh;
  }

  // If buying in home currency, consolidation is all we can do (no further FX leg).
  if (requiredCurrency === homeCurrency) {
    const bal = getPersonalBalance(character, requiredCurrency, forexEnabled);
    if (bal >= requiredAmount) {
      const anyTopUp = topUpFromTotal > 0 || topUpSpreadTotal > 0;
      return {
        needed: anyTopUp,
        success: true,
        shortfall: 0,
        convertedAmount: topUpFromTotal,
        spreadCharged: topUpSpreadTotal,
      };
    }
    return {
      needed: true,
      success: false,
      shortfall: requiredAmount - bal,
      convertedAmount: 0,
      spreadCharged: 0,
      error: `Insufficient funds. Need ${requiredAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })} ${requiredCurrency}, have ${bal.toLocaleString(undefined, { minimumFractionDigits: 2 })}.`,
    };
  }

  const currentBalance = getPersonalBalance(character, requiredCurrency, forexEnabled);

  // Sufficient balance — no conversion needed (possibly after consolidation only)
  if (currentBalance >= requiredAmount) {
    const anyTopUp = topUpFromTotal > 0 || topUpSpreadTotal > 0;
    return {
      needed: anyTopUp,
      success: true,
      shortfall: 0,
      convertedAmount: topUpFromTotal,
      spreadCharged: topUpSpreadTotal,
    };
  }

  const shortfall = requiredAmount - currentBalance;

  // Auto-convert disabled — reject the transaction (undefined treated as enabled by default)
  if (character.autoConvertEnabled === false) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: "Auto-convert is disabled. Visit the currency exchange to convert funds manually.",
    };
  }

  // Calculate how much home currency is needed to produce the shortfall in foreign currency.
  // Reverse the market maker formula:
  //   toAmount = fromAmount * (1 - MARKET_MAKER_SPREAD) * crossRate
  //   fromAmount = toAmount / ((1 - MARKET_MAKER_SPREAD) * crossRate)
  const fromCountryId = getCountryForCurrency(homeCurrency);
  const toCountryId = getCountryForCurrency(requiredCurrency);

  if (!fromCountryId || !toCountryId) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: "Invalid currency configuration",
    };
  }

  const [rawFromExRate, rawToExRate, union] = await Promise.all([
    exchangeRatesCollection(db).findOne({ _id: fromCountryId }),
    exchangeRatesCollection(db).findOne({ _id: toCountryId }),
    loadEuroMonetaryUnion(db),
  ]);

  const [fromExRate, toExRate] = await resolveEuroConversionQuotes(
    db,
    rawFromExRate,
    rawToExRate,
    union
  );
  if (!fromExRate || !toExRate) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: "Exchange rates not available",
    };
  }

  const fixedRate = euroLedgerCrossRate(union, homeCurrency, requiredCurrency);
  const crossRate = fixedRate ?? getCrossRate(fromExRate.rate, toExRate.rate);

  // Check if player has enough home currency
  const homeBalance = getPersonalBalance(character, homeCurrency, forexEnabled);
  // Use the rounding-aware buffer so a sub-unit shortfall (e.g. $0.13)
  // doesn't bottom out at 0 delivered when the natural idealSpend rounds to
  // 0 source units. Cap to homeBalance so we never overspend the wallet.
  const requiredHomeAmount = purchaseConversionSpend(
    shortfall,
    crossRate,
    homeBalance,
    fixedRate != null,
    fromExRate.forexSpreadStrength
  );
  const homeNeededRaw = purchaseConversionRequired(
    shortfall,
    crossRate,
    fixedRate != null,
    fromExRate.forexSpreadStrength
  );
  if (homeBalance < homeNeededRaw) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: `Insufficient ${homeCurrency} to auto-convert. Need ~${Math.ceil(homeNeededRaw).toLocaleString()} ${homeCurrency}, have ${Math.floor(homeBalance).toLocaleString()}.`,
    };
  }

  // Execute the market maker trade for the calculated home amount
  const tradeResult = await executeMarketMakerTrade(db, {
    characterId: character._id,
    countryId: character.countryId as CountryId,
    fromCurrency: homeCurrency,
    toCurrency: requiredCurrency,
    amount: requiredHomeAmount,
    turn,
    collectionName: params.collectionName,
    source: "auto_purchase",
  });

  if (!tradeResult.success) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: tradeResult.error,
    };
  }

  return {
    needed: true,
    success: true,
    shortfall,
    convertedAmount: topUpFromTotal + tradeResult.fromAmount,
    spreadCharged: topUpSpreadTotal + tradeResult.spreadCharged,
  };
}

interface ExplicitPayParams {
  character: PersonalWealthHolder & { _id: ObjectId };
  payCurrency: CurrencyCode;
  requiredCurrency: CurrencyCode;
  requiredAmount: number;
  turn: number;
  forexEnabled: boolean;
  /** Collection to update — defaults to "characters" */
  collectionName?: "characters" | "imperialCharacters";
}

/**
 * Convert from an explicitly chosen `payCurrency` into `requiredCurrency` so the
 * wallet holds at least `requiredAmount` of it.
 *
 * Only the part not already held in `requiredCurrency` is converted, and the
 * spend is sized against the market maker's real rounding so the credit always
 * covers the target. Callers must run every check that can reject the purchase
 * before calling this, and call {@link reverseExplicitPayConversion} with
 * `result.conversion` if the purchase still fails afterwards.
 *
 * No-op when payCurrency == requiredCurrency (direct payment, no conversion needed).
 */
export async function convertForExplicitPay(
  db: Db,
  params: ExplicitPayParams
): Promise<AutoConvertResult> {
  const { character, payCurrency, requiredCurrency, requiredAmount, turn } = params;

  // Direct payment — no conversion needed
  if (payCurrency === requiredCurrency) {
    return { needed: false, success: true, shortfall: 0, convertedAmount: 0, spreadCharged: 0 };
  }

  const held = getPersonalBalance(character, requiredCurrency, true);
  const shortfall = Math.max(0, requiredAmount - held);
  if (shortfall <= 0) {
    return { needed: false, success: true, shortfall: 0, convertedAmount: 0, spreadCharged: 0 };
  }

  const fromCountryId = getCountryForCurrency(payCurrency);
  const toCountryId = getCountryForCurrency(requiredCurrency);

  if (!fromCountryId || !toCountryId) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: `Cannot convert ${payCurrency} → ${requiredCurrency}: currency not supported`,
    };
  }

  const [rawFromExRate, rawToExRate, union] = await Promise.all([
    exchangeRatesCollection(db).findOne({ _id: fromCountryId }),
    exchangeRatesCollection(db).findOne({ _id: toCountryId }),
    loadEuroMonetaryUnion(db),
  ]);

  const [fromExRate, toExRate] = await resolveEuroConversionQuotes(
    db,
    rawFromExRate,
    rawToExRate,
    union
  );
  if (!fromExRate || !toExRate) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: "Exchange rates not available",
    };
  }

  // Smallest payCurrency spend whose rounded credit covers what the wallet is
  // missing in requiredCurrency.
  const fixedRate = euroLedgerCrossRate(union, payCurrency, requiredCurrency);
  const crossRate = fixedRate ?? getCrossRate(fromExRate.rate, toExRate.rate);
  const requiredPayAmount = purchaseConversionMinimumSpend(
    shortfall,
    crossRate,
    fixedRate != null,
    fromExRate.forexSpreadStrength
  );

  const payBalance = getPersonalBalance(character, payCurrency, true);
  if (!Number.isFinite(requiredPayAmount) || payBalance < requiredPayAmount) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: `Insufficient ${payCurrency}. Need ~${Math.ceil(requiredPayAmount).toLocaleString()} ${payCurrency}, have ${Math.floor(payBalance).toLocaleString()}.`,
    };
  }

  const tradeResult = await executeMarketMakerTrade(db, {
    characterId: character._id,
    countryId: character.countryId as CountryId,
    fromCurrency: payCurrency,
    toCurrency: requiredCurrency,
    amount: requiredPayAmount,
    turn,
    collectionName: params.collectionName,
    source: "auto_purchase",
  });

  if (!tradeResult.success) {
    return {
      needed: true,
      success: false,
      shortfall,
      convertedAmount: 0,
      spreadCharged: 0,
      error: tradeResult.error,
    };
  }

  return {
    needed: true,
    success: true,
    shortfall: 0,
    convertedAmount: tradeResult.fromAmount,
    spreadCharged: tradeResult.spreadCharged,
    conversion: {
      characterId: character._id,
      collectionName: params.collectionName ?? "characters",
      payCurrency,
      requiredCurrency,
      paid: tradeResult.fromAmount,
      received: tradeResult.toAmount,
      spread: tradeResult.spreadCharged,
      turn,
      tradeHistoryId: tradeResult.tradeHistoryId,
    },
  };
}

/**
 * Undo an explicit-pay conversion whose purchase then failed: take back exactly
 * what was credited and return exactly what was spent, spread included, so the
 * player ends where they started. The spread already booked to the central
 * banks is left in place rather than clawed back; that keeps the undo a single
 * guarded wallet write, and it is bounded by the fee on a purchase that failed.
 *
 * Returns false (and changes nothing) when the wallet no longer holds the
 * credited amount, e.g. a concurrent request spent it.
 */
export async function reverseExplicitPayConversion(
  db: Db,
  conversion: ExplicitPayConversion | undefined
): Promise<boolean> {
  if (!conversion || conversion.received <= 0) return true;
  const { characterId, collectionName, payCurrency, requiredCurrency, paid, received } = conversion;
  const requiredField = `currencyBalances.personal.${requiredCurrency}`;
  const result = await personalWealthCollection(db, collectionName).updateOne(
    { _id: characterId, [requiredField]: { $gte: received } },
    { $inc: { [requiredField]: -received, [`currencyBalances.personal.${payCurrency}`]: paid } }
  );
  if (result.modifiedCount === 0) return false;
  await tradeHistoryCollection(db).insertOne({
    buyerCharacterId: characterId,
    sellerCharacterId: null,
    fromCurrency: requiredCurrency,
    toCurrency: payCurrency,
    amount: received,
    receivedAmount: paid,
    rate: received > 0 ? paid / received : 0,
    spread: 0,
    turn: conversion.turn,
    createdAt: new Date(),
    source: "auto_purchase_reversal",
    ...(conversion.tradeHistoryId ? { sourceRef: conversion.tradeHistoryId.toString() } : {}),
  } as TradeHistoryEntry);
  return true;
}

type PersonalWealthDocument = PersonalWealthHolder & { _id: ObjectId };

function personalWealthCollection(db: Db, name: "characters" | "imperialCharacters") {
  return name === "characters"
    ? charactersCollection<PersonalWealthDocument>(db)
    : imperialCharactersCollection<PersonalWealthDocument>(db);
}
