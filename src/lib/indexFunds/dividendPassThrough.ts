import { dividendRemainder, cappedUnitDividend } from "./rules/dividendRemainder";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { createHash } from "node:crypto";
import { creditIncomeAfterTax, type IncomeCredit } from "@/lib/budget/incomePayout";
/**
 * Dividend pass-through for index funds.
 *
 * When a fund-held corporation pays dividends, the fund receives them.
 * Per plan: 75% is reinvested into fund cash, 25% is passed through to
 * unit holders proportionally.
 */

import {
  anchorToCorpLiquidCapital,
  resolveCorpLiquidCurrencyCode,
  loadFxRatesRecord,
} from "@/lib/currency/corporationCapital";
import type { Db, ObjectId } from "mongodb";
import type {
  Character,
  Corporation,
  ImperialCharacter,
  IndexFund,
  IndexFundPosition,
} from "@/lib/db/types";
import type { IndexFundTransaction } from "@/lib/db/types";
import {
  getFundById,
  listFundPositions,
  insertFundTransaction,
  insertFundTransactionsBulk,
} from "@/lib/indexFunds/fundQueries";
import { splitIndexFundDividend } from "@/lib/indexFunds/unitAccounting";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { buildPersonalBalanceInc, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import {
  buildIndexFundDividendTxEntry,
  buildIndexFundRetainedDividendTxEntry,
  logIndexFundDividendBulk,
} from "@/lib/indexFunds/fundTxLog";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { Document } from "mongodb";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";

/**
 * ₳ → fund-currency rate for a holder payout, matching what redeem applies.
 * Without a live quote the payout remains in fund backing. Forex-off balances use anchor.
 */
export async function loadFundPayoutFxRate(
  db: Db,
  fundCurrency: CurrencyCode,
  forexEnabled: boolean
): Promise<number | null> {
  if (!forexEnabled) return 1;
  const { rate, ok } = await loadCharacterFxRate(db, fundCurrency);
  return ok && Number.isFinite(rate) && rate > 0 ? rate : null;
}

export type DividendPassThroughResult = {
  fundId: ObjectId;
  /** Total gross dividend received by the fund (in anchor currency). */
  totalGrossAnchor: number;
  /** Amount reinvested into fund cash (75%). */
  reinvestedAnchor: number;
  /** Amount distributed to unit holders (25%). */
  passedThroughAnchor: number;
  /** Number of holders who received a distribution. */
  holdersPaid: number;
};

/**
 * Process a dividend payment received by an index fund from a constituent
 * corporation.
 *
 * @param db - MongoDB database handle.
 * @param fundId - The index fund that received the dividend.
 * @param grossDividendAnchor - Total dividend received, in the fund's anchor currency.
 * @param corporationId - The corporation that paid the dividend (for logging).
 * @param sharesHeld - Number of shares the fund holds in that corporation (for logging).
 * @returns Result of the pass-through distribution.
 */
export async function processIndexFundDividend(
  db: Db,
  fundId: ObjectId,
  grossDividendAnchor: number,
  corporationId: ObjectId,
  sharesHeld: number,
  options?: {
    turn?: number;
    payoutKey?: string;
    // Optional prefetched fund doc + unit-holder positions. The turn-loop
    // caller groups accruals by fund and processes a fund's accruals back to
    // back; the fund's unitSupply and its position rows do NOT change during
    // dividend processing (dividends credit balances via $inc, they never mint
    // units or move holdings), so re-reading them for every same-fund accrual
    // was pure waste — the dominant residual cost of this step after the
    // group-by-fund parallelization. When supplied, they're reused instead of
    // re-queried. Correctness is unaffected: the distribution math reads only
    // unitSupply (constant) and positions (constant); the reinvest/undistributed
    // $inc on cashAnchor is additive and never reads the fetched cashAnchor.
    prefetch?: { fund: IndexFund; positions: IndexFundPosition[] };
  }
): Promise<DividendPassThroughResult> {
  const turn = options?.turn ?? (await getCurrentTurn(db));
  const identity = createHash("sha256")
    .update(`${fundId}:${corporationId}:${options?.payoutKey ?? "default"}`)
    .digest("hex");
  return withTurnValueSettlement(db, `fund-dividend-${identity}`, turn, (db) =>
    processIndexFundDividendWork(db, fundId, grossDividendAnchor, corporationId, sharesHeld, {
      ...options,
      turn,
      prefetch: undefined,
    })
  );
}

async function processIndexFundDividendWork(
  db: Db,
  fundId: ObjectId,
  grossDividendAnchor: number,
  corporationId: ObjectId,
  sharesHeld: number,
  options: Parameters<typeof processIndexFundDividend>[5]
): Promise<DividendPassThroughResult> {
  const fund = options?.prefetch?.fund ?? (await getFundById(db, fundId));
  if (!fund) {
    throw new Error(`Index fund ${fundId} not found for dividend processing`);
  }

  const split = splitIndexFundDividend(grossDividendAnchor);

  if (split.grossAnchor <= 0) {
    return {
      fundId,
      totalGrossAnchor: split.grossAnchor,
      reinvestedAnchor: split.reinvestAnchor,
      passedThroughAnchor: split.passThroughAnchor,
      holdersPaid: 0,
    };
  }

  // Credit the reinvestment portion (75%) to fund cash.
  const retained = await indexFundsCollection<Document>(db).updateOne(
    { _id: fundId },
    {
      $inc: { cashAnchor: split.reinvestAnchor },
      $set: { updatedAt: new Date() },
    }
  );

  // Distribute the pass-through portion (25%) to unit holders proportionally.
  if (retained.matchedCount !== 1) throw new Error("Dividend fund disappeared before settlement");
  const forexEnabled = await isForexEnabled();
  // Holder dividends are computed in ₳ and credited into the fund-currency
  // wallet bucket, so they need the same ₳ → native conversion redeem applies.
  // Without it a JPY fund paid a yen-labelled balance a raw ₳ figure.
  const fundFxRate = await loadFundPayoutFxRate(db, fund.anchorCurrencyCode, forexEnabled);
  const positions = options?.prefetch?.positions ?? (await listFundPositions(db, fundId));
  const perUnitDividend = fund.unitSupply > 0 ? split.passThroughAnchor / fund.unitSupply : 0;
  const turn = options?.turn ?? (await getCurrentTurn(db));
  const now = new Date();

  const corporation = await corporationsCollection(db).findOne(
    { _id: corporationId },
    { projection: { name: 1 } }
  );
  const corporationName = corporation?.name;

  const characterIds = positions
    .filter((p) => p.holderKind === "character" && p.characterId)
    .map((p) => p.characterId!);
  const imperialIds = positions
    .filter((p) => p.holderKind === "imperial_character" && p.imperialCharacterId)
    .map((p) => p.imperialCharacterId!);

  const nppIds = positions.filter((p) => p.holderKind === "npp" && p.nppId).map((p) => p.nppId!);
  const holderCorpIds = positions
    .filter((p) => p.holderKind === "corporation" && p.corporationId)
    .map((p) => p.corporationId!);
  const holderCorps = holderCorpIds.length
    ? await corporationsCollection(db)
        .find(
          { _id: { $in: holderCorpIds } },
          { projection: { name: 1, liquidCurrencyCode: 1, countryId: 1 } }
        )
        .toArray()
    : [];
  const holderCorpById = new Map(holderCorps.map((c) => [c._id.toString(), c]));
  const corpRates = holderCorps.length && forexEnabled ? await loadFxRatesRecord(db) : {};
  const corpOps: {
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: Record<string, number>; $set: { updatedAt: Date } };
    };
  }[] = [];
  const [characterDocs, imperialDocs, nppDocs] = await Promise.all([
    characterIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: characterIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : Promise.resolve([] as Pick<Character, "_id" | "name">[]),
    imperialIds.length > 0
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: imperialIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : Promise.resolve([] as Pick<ImperialCharacter, "_id" | "name">[]),
    nppIds.length
      ? nppsCollection<{ _id: ObjectId; countryId: CountryId }>(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, countryId: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const characterNameById = new Map(characterDocs.map((c) => [c._id.toString(), c.name]));
  const nppById = new Map(nppDocs.map((n) => [n._id.toString(), n]));
  const imperialNameById = new Map(imperialDocs.map((c) => [c._id.toString(), c.name]));

  let holdersPaid = 0;
  let distributedAnchor = 0;
  const dividendTxEntries: ReturnType<typeof buildIndexFundDividendTxEntry>[] = [];
  const characterOps: {
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: Record<string, number>; $set: { updatedAt: Date } };
    };
  }[] = [];
  const imperialOps: typeof characterOps = [];
  const nppOps: {
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: Record<string, number>; $set: { updatedAt: Date } };
    };
  }[] = [];

  for (const position of positions) {
    if (position.holderKind === "fund_reserve") continue;
    if (position.units <= 0) continue;

    const holderDividend = cappedUnitDividend(
      split.passThroughAnchor,
      distributedAnchor,
      position.units,
      perUnitDividend
    );
    if (holderDividend <= 0) continue;

    if (position.holderKind === "character" && position.characterId) {
      if (fundFxRate == null) continue;
      const holderName = characterNameById.get(position.characterId.toString());
      if (!holderName) continue;

      const inc = buildPersonalBalanceInc(
        holderDividend * fundFxRate,
        fund.anchorCurrencyCode,
        forexEnabled
      );
      characterOps.push({
        updateOne: {
          filter: { _id: position.characterId },
          update: { $inc: inc, $set: { updatedAt: now } },
        },
      });
      dividendTxEntries.push(
        buildIndexFundDividendTxEntry({
          fund,
          holder: {
            holderKind: "character",
            holderId: position.characterId,
            holderName,
          },
          amountAnchor: holderDividend,
          amountNative: holderDividend * fundFxRate,
          units: position.units,
          corporationId,
          corporationName,
          turn,
          createdAt: now,
        })
      );
      holdersPaid++;
      distributedAnchor += holderDividend;
    } else if (position.holderKind === "imperial_character" && position.imperialCharacterId) {
      if (fundFxRate == null) continue;
      const holderName = imperialNameById.get(position.imperialCharacterId.toString());
      if (!holderName) continue;

      const inc = buildPersonalBalanceInc(
        holderDividend * fundFxRate,
        fund.anchorCurrencyCode,
        forexEnabled
      );
      imperialOps.push({
        updateOne: {
          filter: { _id: position.imperialCharacterId },
          update: { $inc: inc, $set: { updatedAt: now } },
        },
      });
      dividendTxEntries.push(
        buildIndexFundDividendTxEntry({
          fund,
          holder: {
            holderKind: "imperial_character",
            holderId: position.imperialCharacterId,
            holderName,
          },
          amountAnchor: holderDividend,
          amountNative: holderDividend * fundFxRate,
          units: position.units,
          corporationId,
          corporationName,
          turn,
          createdAt: now,
        })
      );
      holdersPaid++;
      distributedAnchor += holderDividend;
    } else if (position.holderKind === "corporation" && position.corporationId) {
      const corp = holderCorpById.get(position.corporationId.toString());
      if (!corp) continue;
      const currency = resolveCorpLiquidCurrencyCode(corp);
      const rate = forexEnabled && currency ? corpRates[currency] : 1;
      if (!rate || !Number.isFinite(rate) || rate <= 0) continue;
      const native = anchorToCorpLiquidCapital(holderDividend, corp, rate);
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $inc: { liquidCapital: native }, $set: { updatedAt: now } },
        },
      });
      dividendTxEntries.push(
        buildIndexFundDividendTxEntry({
          fund,
          holder: {
            holderKind: "corporation",
            holderId: corp._id,
            holderName: corp.name,
            currencyCode: currency ?? "USD",
          },
          amountAnchor: holderDividend,
          amountNative: native,
          units: position.units,
          corporationId,
          corporationName,
          turn,
          createdAt: now,
        })
      );
      holdersPaid++;
      distributedAnchor += holderDividend;
    } else if (position.holderKind === "npp" && position.nppId) {
      const npp = nppById.get(position.nppId.toString());
      if (!npp) continue;
      dividendTxEntries.push(
        buildIndexFundDividendTxEntry({
          fund,
          holder: {
            holderKind: "npp",
            holderId: npp._id,
            holderName: "NPP dividend recipient",
            currencyCode: COUNTRY_CURRENCY_MAP[npp.countryId] ?? "USD",
          },
          amountAnchor: holderDividend,
          amountNative: holderDividend,
          units: position.units,
          corporationId,
          corporationName,
          turn,
          createdAt: now,
        })
      );
      nppOps.push({
        updateOne: {
          filter: { _id: position.nppId },
          update: {
            $inc: { nppInvestmentCashAnchor: holderDividend },
            $set: { updatedAt: new Date() },
          },
        },
      });
      holdersPaid++;
      distributedAnchor += holderDividend;
    }
  }

  if (
    corpOps.length > 0 &&
    (await corporationsCollection(db).bulkWrite(corpOps)).matchedCount !== corpOps.length
  )
    throw new Error("Dividend corporate recipient changed");
  await payFundHolderIncome(
    db,
    `fund:${fundId}:${corporationId}:${options?.payoutKey ?? "default"}`,
    turn,
    now,
    dividendTxEntries,
    forexEnabled
  );
  if (nppOps.length > 0) {
    if ((await nppsCollection<Document>(db).bulkWrite(nppOps)).matchedCount !== nppOps.length)
      throw new Error("Dividend NPP recipient changed");
  }

  const undistributedPassThrough = dividendRemainder(split.passThroughAnchor, distributedAnchor);
  if (undistributedPassThrough > 0) {
    const remainder = await indexFundsCollection<Document>(db).updateOne(
      { _id: fundId },
      {
        $inc: { cashAnchor: undistributedPassThrough },
        $set: { updatedAt: new Date() },
      }
    );
    if (remainder.matchedCount !== 1)
      throw new Error("Dividend fund disappeared before retaining remainder");
  }

  // Log the dividend transaction on the fund.
  await insertFundTransaction(db, {
    fundId,
    kind: "dividend_pass_through",
    corporationId,
    shares: sharesHeld,
    navAnchor: fund.quotedNav,
    amountAnchor: distributedAnchor,
    note: `Dividend pass-through: ${distributedAnchor.toFixed(2)}₳ to ${holdersPaid} holders`,
    createdAt: new Date(),
  });

  // Also log the retained cash portion.
  const retainedAnchor = split.reinvestAnchor + undistributedPassThrough;
  if (retainedAnchor > 0)
    dividendTxEntries.push(
      buildIndexFundRetainedDividendTxEntry({
        fund,
        amountAnchor: retainedAnchor,
        corporationId,
        turn,
        createdAt: now,
      })
    );
  await logIndexFundDividendBulk(db, dividendTxEntries);
  await insertFundTransaction(db, {
    fundId,
    kind: "dividend_reinvest",
    corporationId,
    shares: sharesHeld,
    navAnchor: fund.quotedNav,
    amountAnchor: retainedAnchor,
    note: `Dividend retained: ${retainedAnchor.toFixed(2)}₳ to fund cash`,
    createdAt: new Date(),
  });

  return {
    fundId,
    totalGrossAnchor: split.grossAnchor,
    reinvestedAnchor: retainedAnchor,
    passedThroughAnchor: distributedAnchor,
    holdersPaid,
  };
}

/** One constituent-corp dividend accrual to a fund (turn-loop input). */
export interface FundDividendAccrualInput {
  fundId: ObjectId;
  amountAnchor: number;
  corporationId: ObjectId;
  shares: number;
}

/**
 * Batched index-fund dividend pass-through — behaviourally identical to calling
 * processIndexFundDividend once per accrual, but collapsing the ~9 DB
 * round-trips × N accruals into a handful of bulk operations.
 *
 * How it stays equivalent: the per-holder / per-fund credits are pure `$inc`s
 * (additive, order-independent), so they aggregate across accruals to the same
 * final balances; each accrual's amount is floored to 2dp BEFORE aggregation
 * exactly as the per-call path does; and every transaction-log row is preserved
 * (holder tx entries and the two per-accrual fund-tx rows are collected and bulk
 * inserted), keeping per-corporation attribution granularity. Reads (fund docs,
 * positions, corp/holder names) are batched with `$in`. The only observable
 * difference is `updatedAt`/`createdAt` timestamps sharing one turn-instant
 * instead of per-call `new Date()` — immaterial.
 *
 * This is the dominant cost of corporationTurn on production (remote Mongo: ~5k
 * serial round-trips/turn); batching it is the single biggest turn-time win.
 */
export async function processIndexFundDividendsBatch(
  db: Db,
  accruals: readonly FundDividendAccrualInput[],
  options?: { turn?: number }
): Promise<void> {
  if (accruals.length === 0) return;
  const turn = options?.turn ?? (await getCurrentTurn(db));
  return withTurnValueSettlement(db, "fund-dividends-batch", turn, (db) =>
    processIndexFundDividendsBatchWork(db, accruals, { turn })
  );
}
async function processIndexFundDividendsBatchWork(
  db: Db,
  accruals: readonly FundDividendAccrualInput[],
  options: { turn: number }
): Promise<void> {
  const valid = accruals.filter((a) => Number.isFinite(a.amountAnchor) && a.amountAnchor > 0);
  if (valid.length === 0) return;

  const forexEnabled = await isForexEnabled();
  const turn = options?.turn ?? (await getCurrentTurn(db));
  const now = new Date();

  // Prefetch all distinct funds, all their positions, and all FX rates in one
  // batched round trip instead of N per-fund queries and per-currency rate reads
  // (which run strictly serially inside a session-bound settlement transaction).
  const uniqueFundIds = [...new Map(valid.map((a) => [a.fundId.toString(), a.fundId])).values()];
  const fundIdStrs = uniqueFundIds.map((id) => id.toString());
  const [fundDocs, positionDocs, preloadedFxRates] = await Promise.all([
    uniqueFundIds.length === 1
      ? getFundById(db, uniqueFundIds[0]).then((f) => (f ? [f] : []))
      : indexFundsCollection<IndexFund>(db)
          .find({ _id: { $in: uniqueFundIds } })
          .toArray(),
    indexFundPositionsCollection<IndexFundPosition>(db)
      .find({ fundId: { $in: uniqueFundIds } })
      .toArray(),
    forexEnabled
      ? loadFxRatesRecord(db)
      : Promise.resolve({} as Partial<Record<CurrencyCode, number>>),
  ]);
  const fundById = new Map<string, IndexFund>(fundDocs.map((f) => [f._id.toString(), f]));
  const positionsByFund = new Map<string, IndexFundPosition[]>();
  for (const key of fundIdStrs) {
    if (fundById.has(key)) positionsByFund.set(key, []);
  }
  for (const pos of positionDocs) {
    const key = pos.fundId.toString();
    const list = positionsByFund.get(key);
    if (list) list.push(pos);
  }
  const fxRateFallbackCache = new Map<string, number | null>();
  const fundFxRateFor = async (currency: CurrencyCode): Promise<number | null> => {
    if (!forexEnabled) return 1;
    const preloaded = preloadedFxRates[currency];
    if (typeof preloaded === "number" && Number.isFinite(preloaded) && preloaded > 0) {
      return preloaded;
    }
    const cached = fxRateFallbackCache.get(currency);
    if (cached !== undefined) return cached;
    const rate = await loadFundPayoutFxRate(db, currency, forexEnabled);
    fxRateFallbackCache.set(currency, rate);
    return rate;
  };

  // Batch-read corp names (for tx entries) and holder names in one $in each.
  const corpIds = [
    ...new Map(valid.map((a) => [a.corporationId.toString(), a.corporationId])).values(),
  ];
  const charIds: ObjectId[] = [];
  const impIds: ObjectId[] = [];
  const nppIds: ObjectId[] = [];
  const corporateHolderIds: ObjectId[] = [];
  for (const key of fundIdStrs) {
    for (const p of positionsByFund.get(key) ?? []) {
      if (p.holderKind === "character" && p.characterId) charIds.push(p.characterId);
      if (p.holderKind === "imperial_character" && p.imperialCharacterId)
        impIds.push(p.imperialCharacterId);
      if (p.holderKind === "corporation" && p.corporationId) {
        corpIds.push(p.corporationId);
        corporateHolderIds.push(p.corporationId);
      }
      if (p.holderKind === "npp" && p.nppId) nppIds.push(p.nppId);
    }
  }
  const [corpDocs, charDocs, impDocs, nppDocs] = await Promise.all([
    corpIds.length
      ? corporationsCollection(db)
          .find(
            { _id: { $in: corpIds } },
            { projection: { name: 1, countryId: 1, liquidCurrencyCode: 1 } }
          )
          .toArray()
      : Promise.resolve([] as Corporation[]),
    charIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: charIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : Promise.resolve([] as Pick<Character, "_id" | "name">[]),
    impIds.length
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: impIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : Promise.resolve([] as Pick<ImperialCharacter, "_id" | "name">[]),
    nppIds.length
      ? nppsCollection<{ _id: ObjectId; countryId: CountryId }>(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, countryId: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const nppById = new Map(nppDocs.map((n) => [n._id.toString(), n]));
  const holderCorpByIdBatch = new Map(corpDocs.map((c) => [c._id.toString(), c]));
  const corpRatesBatch = corporateHolderIds.length && forexEnabled ? preloadedFxRates : {};
  const corporateInc = new Map<string, { id: ObjectId; inc: Record<string, number> }>();
  const corpNameById = new Map(corpDocs.map((c) => [c._id.toString(), c.name]));
  const charNameById = new Map(charDocs.map((c) => [c._id.toString(), c.name]));
  const impNameById = new Map(impDocs.map((c) => [c._id.toString(), c.name]));

  // Aggregators (all $inc, so additive across accruals).
  const fundCashInc = new Map<string, { id: ObjectId; amt: number }>();
  const charInc = new Map<string, { id: ObjectId; inc: Record<string, number> }>();
  const impInc = new Map<string, { id: ObjectId; inc: Record<string, number> }>();
  const nppInc = new Map<string, { id: ObjectId; amt: number }>();
  const holderTxEntries: ReturnType<typeof buildIndexFundDividendTxEntry>[] = [];
  const nppDividendRows = new Map<
    string,
    {
      fund: NonNullable<ReturnType<typeof fundById.get>>;
      npp: NonNullable<ReturnType<typeof nppById.get>>;
      amountAnchor: number;
      units: number;
      corporations: number;
    }
  >();
  const fundTxDocs: Omit<IndexFundTransaction, "_id">[] = [];

  const addInc = (
    map: Map<string, { id: ObjectId; inc: Record<string, number> }>,
    id: ObjectId,
    inc: Record<string, number>
  ) => {
    const key = id.toString();
    const e = map.get(key) ?? { id, inc: {} };
    for (const [field, v] of Object.entries(inc)) e.inc[field] = (e.inc[field] ?? 0) + v;
    map.set(key, e);
  };
  const addAmt = (map: Map<string, { id: ObjectId; amt: number }>, id: ObjectId, amt: number) => {
    const key = id.toString();
    const e = map.get(key) ?? { id, amt: 0 };
    e.amt += amt;
    map.set(key, e);
  };

  for (const accrual of valid) {
    const fund = fundById.get(accrual.fundId.toString());
    if (!fund) continue;
    const split = splitIndexFundDividend(accrual.amountAnchor);
    if (split.grossAnchor <= 0) continue;

    const positions = positionsByFund.get(accrual.fundId.toString()) ?? [];
    const perUnitDividend = fund.unitSupply > 0 ? split.passThroughAnchor / fund.unitSupply : 0;
    const fundFxRate = await fundFxRateFor(fund.anchorCurrencyCode);
    const corporationName = corpNameById.get(accrual.corporationId.toString());
    let holdersPaid = 0;
    let distributedAnchor = 0;

    for (const position of positions) {
      if (position.holderKind === "fund_reserve" || position.units <= 0) continue;
      const holderDividend = cappedUnitDividend(
        split.passThroughAnchor,
        distributedAnchor,
        position.units,
        perUnitDividend
      );
      if (holderDividend <= 0) continue;

      if (position.holderKind === "character" && position.characterId) {
        if (fundFxRate == null) continue;
        const holderName = charNameById.get(position.characterId.toString());
        if (!holderName) continue;
        addInc(
          charInc,
          position.characterId,
          buildPersonalBalanceInc(
            holderDividend * fundFxRate,
            fund.anchorCurrencyCode,
            forexEnabled
          )
        );
        holderTxEntries.push(
          buildIndexFundDividendTxEntry({
            fund,
            holder: { holderKind: "character", holderId: position.characterId, holderName },
            amountAnchor: holderDividend,
            amountNative: holderDividend * fundFxRate,
            units: position.units,
            corporationId: accrual.corporationId,
            corporationName,
            turn,
            createdAt: now,
          })
        );
        holdersPaid++;
        distributedAnchor += holderDividend;
      } else if (position.holderKind === "imperial_character" && position.imperialCharacterId) {
        if (fundFxRate == null) continue;
        const holderName = impNameById.get(position.imperialCharacterId.toString());
        if (!holderName) continue;
        addInc(
          impInc,
          position.imperialCharacterId,
          buildPersonalBalanceInc(
            holderDividend * fundFxRate,
            fund.anchorCurrencyCode,
            forexEnabled
          )
        );
        holderTxEntries.push(
          buildIndexFundDividendTxEntry({
            fund,
            holder: {
              holderKind: "imperial_character",
              holderId: position.imperialCharacterId,
              holderName,
            },
            amountAnchor: holderDividend,
            amountNative: holderDividend * fundFxRate,
            units: position.units,
            corporationId: accrual.corporationId,
            corporationName,
            turn,
            createdAt: now,
          })
        );
        holdersPaid++;
        distributedAnchor += holderDividend;
      } else if (position.holderKind === "corporation" && position.corporationId) {
        const corp = holderCorpByIdBatch.get(position.corporationId.toString());
        if (!corp) continue;
        const currency = resolveCorpLiquidCurrencyCode(corp);
        const rate = forexEnabled && currency ? corpRatesBatch[currency] : 1;
        if (!rate || !Number.isFinite(rate) || rate <= 0) continue;
        const native = anchorToCorpLiquidCapital(holderDividend, corp, rate);
        addInc(corporateInc, corp._id, { liquidCapital: native });
        holderTxEntries.push(
          buildIndexFundDividendTxEntry({
            fund,
            holder: {
              holderKind: "corporation",
              holderId: corp._id,
              holderName: corp.name,
              currencyCode: currency ?? "USD",
            },
            amountAnchor: holderDividend,
            amountNative: native,
            units: position.units,
            corporationId: accrual.corporationId,
            corporationName,
            turn,
            createdAt: now,
          })
        );
        holdersPaid++;
        distributedAnchor += holderDividend;
      } else if (position.holderKind === "npp" && position.nppId) {
        const npp = nppById.get(position.nppId.toString());
        if (!npp) continue;
        // NPP holder rows are summed per (fund, NPP) for the whole turn and
        // emitted after the loop: one row instead of one per paying
        // corporation. The credited balance is unchanged (it was already
        // aggregated per NPP) and so is every account total; only the
        // per-corporation split of anonymous NPP rows is dropped.
        const rowKey = `${accrual.fundId.toString()}:${position.nppId.toString()}`;
        const row = nppDividendRows.get(rowKey);
        if (row) {
          row.amountAnchor += holderDividend;
          row.corporations += 1;
        } else {
          nppDividendRows.set(rowKey, {
            fund,
            npp,
            amountAnchor: holderDividend,
            units: position.units,
            corporations: 1,
          });
        }
        addAmt(nppInc, position.nppId, holderDividend);
        holdersPaid++;
        distributedAnchor += holderDividend;
      }
    }

    const undistributedPassThrough = dividendRemainder(split.passThroughAnchor, distributedAnchor);
    const retainedAnchor = split.reinvestAnchor + undistributedPassThrough;
    addAmt(fundCashInc, accrual.fundId, retainedAnchor);
    if (retainedAnchor > 0)
      holderTxEntries.push(
        buildIndexFundRetainedDividendTxEntry({
          fund,
          amountAnchor: retainedAnchor,
          corporationId: accrual.corporationId,
          turn,
          createdAt: now,
        })
      );

    fundTxDocs.push({
      fundId: accrual.fundId,
      kind: "dividend_pass_through",
      corporationId: accrual.corporationId,
      shares: accrual.shares,
      navAnchor: fund.quotedNav,
      amountAnchor: distributedAnchor,
      note: `Dividend pass-through: ${distributedAnchor.toFixed(2)}₳ to ${holdersPaid} holders`,
      createdAt: now,
    } as Omit<IndexFundTransaction, "_id">);
    fundTxDocs.push({
      fundId: accrual.fundId,
      kind: "dividend_reinvest",
      corporationId: accrual.corporationId,
      shares: accrual.shares,
      navAnchor: fund.quotedNav,
      amountAnchor: retainedAnchor,
      note: `Dividend retained: ${retainedAnchor.toFixed(2)}₳ to fund cash`,
      createdAt: now,
    } as Omit<IndexFundTransaction, "_id">);
  }

  for (const row of nppDividendRows.values()) {
    const amountAnchor = Math.round(row.amountAnchor * 100) / 100;
    holderTxEntries.push(
      buildIndexFundDividendTxEntry({
        fund: row.fund,
        holder: {
          holderKind: "npp",
          holderId: row.npp._id,
          holderName: "NPP dividend recipient",
          currencyCode: COUNTRY_CURRENCY_MAP[row.npp.countryId] ?? "USD",
        },
        amountAnchor,
        amountNative: amountAnchor,
        units: row.units,
        corporationCount: row.corporations,
        turn,
        createdAt: now,
      })
    );
  }

  // Bulk writes — one round-trip per collection.
  const fundOps = [...fundCashInc.values()]
    .filter((e) => e.amt !== 0)
    .map((e) => ({
      updateOne: {
        filter: { _id: e.id },
        update: { $inc: { cashAnchor: e.amt }, $set: { updatedAt: now } },
      },
    }));
  const corporateOps = [...corporateInc.values()].map((e) => ({
    updateOne: { filter: { _id: e.id }, update: { $inc: e.inc, $set: { updatedAt: now } } },
  }));
  await payFundHolderIncome(db, "fund-batch", turn, now, holderTxEntries, forexEnabled);
  const nppOps = [...nppInc.values()].map((e) => ({
    updateOne: {
      filter: { _id: e.id },
      update: { $inc: { nppInvestmentCashAnchor: e.amt }, $set: { updatedAt: now } },
    },
  }));

  if (
    corporateOps.length &&
    (await corporationsCollection(db).bulkWrite(corporateOps)).matchedCount !== corporateOps.length
  )
    throw new Error("Dividend corporate recipients changed");
  if (
    fundOps.length &&
    (await indexFundsCollection<Document>(db).bulkWrite(fundOps)).matchedCount !== fundOps.length
  )
    throw new Error("Dividend fund recipients changed");
  if (
    nppOps.length &&
    (await nppsCollection<Document>(db).bulkWrite(nppOps)).matchedCount !== nppOps.length
  )
    throw new Error("Dividend NPP recipients changed");
  await logIndexFundDividendBulk(db, holderTxEntries);
  await insertFundTransactionsBulk(db, fundTxDocs);
}

/** Aggregate each recipient/currency before the atomic source payout. */
async function payFundHolderIncome(
  db: Db,
  source: string,
  turn: number,
  now: Date,
  entries: ReturnType<typeof buildIndexFundDividendTxEntry>[],
  forexEnabled: boolean
) {
  const grouped = new Map<string, IncomeCredit>();
  for (const entry of entries) {
    if (entry.subjectType !== "character" || !entry.subjectId) continue;
    const ownerCollection = entry.meta?.imperial ? "imperialCharacters" : "characters";
    const key = ownerCollection + ":" + entry.subjectId.toString() + ":" + entry.currencyCode;
    const credit = grouped.get(key) ?? {
      characterId: entry.subjectId,
      ownerCollection,
      currency: entry.currencyCode,
      gross: 0,
      income: 0,
      destination: forexEnabled ? "currencyBalances.personal." + entry.currencyCode : "cashOnHand",
    };
    credit.gross += entry.amount;
    credit.income += entry.amount;
    grouped.set(key, credit);
    entry.meta = { ...entry.meta, incomeTaxAtSource: true };
  }
  await creditIncomeAfterTax(db, source, turn, now, [...grouped.values()]);
}
