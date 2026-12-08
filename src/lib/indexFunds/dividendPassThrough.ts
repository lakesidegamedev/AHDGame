import { dividendRemainder, cappedUnitDividend } from "./rules/dividendRemainder";
import { afterCommit, boundSession, unboundDb } from "@/lib/db/sessionDb";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { createHash } from "node:crypto";
import { creditIncomeAfterTax, type IncomeCredit } from "@/lib/budget/incomePayout";
import {
  loadIncomePayoutReferenceContext,
  type IncomePayoutReferenceContext,
  type IncomePayoutSellerRef,
} from "@/lib/budget/incomePayoutContext";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { emitTxBulk } from "@/lib/financialTxLog/emit";
/**
 * Dividend pass-through for index funds.
 *
 * When a fund-held corporation pays dividends, the fund receives them.
 * Per plan: 75% is reinvested into fund cash, 25% is passed through to
 * unit holders proportionally.
 */

import {
  anchorToCorpCapital,
  anchorToCorpLiquidCapital,
  resolveCorpLiquidCurrencyCode,
  loadFxRatesRecord,
} from "@/lib/currency/corporationCapital";
import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import type { IndexFund, IndexFundPosition } from "@/lib/db/types/indexFund";
import type { IndexFundTransaction } from "@/lib/db/types/indexFund";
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
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { runInLanes } from "@/lib/turn/settlementLanes";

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

function fundDividendSeller(position: IndexFundPosition): IncomePayoutSellerRef | undefined {
  if (position.holderKind === "character" && position.characterId)
    return { characterId: position.characterId, ownerCollection: "characters" };
  if (position.holderKind === "imperial_character" && position.imperialCharacterId)
    return { characterId: position.imperialCharacterId, ownerCollection: "imperialCharacters" };
}

export async function loadFundDividendIncomeContext(
  db: Db,
  accruals: readonly FundDividendAccrualInput[],
  turn?: number
): Promise<IncomePayoutReferenceContext | undefined> {
  const fundIds = [...new Map(accruals.map((row) => [row.fundId.toString(), row.fundId])).values()];
  const positions = await indexFundPositionsCollection<IndexFundPosition>(db)
    .find(
      {
        fundId: { $in: fundIds },
        holderKind: { $in: ["character", "imperial_character"] },
        units: { $gt: 0 },
      },
      { projection: { holderKind: 1, characterId: 1, imperialCharacterId: 1 } }
    )
    .toArray();
  const credits = positions.map(fundDividendSeller).filter((seller) => seller !== undefined);
  if (credits.length === 0) return undefined;
  return loadIncomePayoutReferenceContext(db, credits, turn);
}

function actorsCover(
  ids: readonly ObjectId[],
  actors: readonly { _id: ObjectId }[] | undefined
): boolean {
  if (!actors) return false;
  const known = new Set(actors.map((actor) => actor._id.toHexString()));
  return ids.every((id) => known.has(id.toHexString()));
}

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
    // Fund units and holder positions stay fixed within the enclosing payout transaction.
    prefetch?: { fund: IndexFund; positions: IndexFundPosition[] };
    referenceContext?: IncomePayoutReferenceContext;
  }
): Promise<DividendPassThroughResult> {
  const turn = options?.turn ?? (await getCurrentTurn(db));
  const identity = createHash("sha256")
    .update(`${fundId}:${corporationId}:${options?.payoutKey ?? "default"}`)
    .digest("hex");
  const prefetch = boundSession(db) ? options?.prefetch : undefined;
  const referenceContext =
    options?.referenceContext ??
    (!boundSession(db)
      ? await loadFundDividendIncomeContext(
          db,
          [{ fundId, amountAnchor: grossDividendAnchor, corporationId, shares: sharesHeld }],
          turn
        )
      : undefined);
  return withTurnValueSettlement(db, `fund-dividend-${identity}`, turn, (db) =>
    processIndexFundDividendWork(db, fundId, grossDividendAnchor, corporationId, sharesHeld, {
      ...options,
      turn,
      prefetch,
      referenceContext,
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
  const cachedRate = options?.referenceContext?.rates.get(fund.anchorCurrencyCode);
  const fundFxRate =
    forexEnabled && cachedRate && Number.isFinite(cachedRate) && cachedRate > 0
      ? cachedRate
      : await loadFundPayoutFxRate(db, fund.anchorCurrencyCode, forexEnabled);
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
  const corpRates =
    holderCorps.length && forexEnabled
      ? options?.referenceContext
        ? Object.fromEntries(options.referenceContext.rates)
        : await loadFxRatesRecord(db)
      : {};
  const corpOps: {
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: Record<string, number>; $set: { updatedAt: Date } };
    };
  }[] = [];
  const [characterDocs, imperialDocs, nppDocs] = await Promise.all([
    actorsCover(characterIds, options?.referenceContext?.regularActors)
      ? Promise.resolve(options!.referenceContext!.regularActors)
      : characterIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: characterIds } }, { projection: { _id: 1, name: 1 } })
            .toArray()
        : Promise.resolve([] as Pick<Character, "_id" | "name">[]),
    actorsCover(imperialIds, options?.referenceContext?.imperialActors)
      ? Promise.resolve(options!.referenceContext!.imperialActors)
      : imperialIds.length > 0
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
    forexEnabled,
    options?.referenceContext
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

interface FundDividendBatchOptions {
  turn?: number;
  forexEnabled?: boolean;
  exchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>;
  corpById?: ReadonlyMap<string, Corporation>;
  thresholds?: TxThresholds;
  referenceContext?: IncomePayoutReferenceContext;
  loadHolderReferences?: boolean;
  onNonCharacterTxTask?: (task: Promise<void>) => void;
  nppById?: ReadonlyMap<string, { _id: ObjectId; countryId: CountryId }>;
}

/** Batch holder credits while retaining per-accrual rounding and receipt attribution. */
export async function processIndexFundDividendsBatch(
  db: Db,
  accruals: readonly FundDividendAccrualInput[],
  options?: FundDividendBatchOptions
): Promise<void> {
  if (accruals.length === 0) return;
  const turn = options?.turn ?? (await getCurrentTurn(db));
  const session = boundSession(db);
  const work = await prepareIndexFundDividendsBatch(db, accruals, {
    ...options,
    turn,
    loadHolderReferences: options?.loadHolderReferences ?? !session,
  });
  return session ? work(db) : withTurnValueSettlement(db, "fund-dividends-batch", turn, work);
}

async function loadFundDividendHoldings(db: Db, fundIds: ObjectId[], positionFundIds: ObjectId[]) {
  const funds = indexFundsCollection<IndexFund>(db);
  const fundOptions = {
    projection: {
      slug: 1,
      name: 1,
      tickerSymbol: 1,
      anchorCurrencyCode: 1,
      quotedNav: 1,
      unitSupply: 1,
    },
  };
  return Promise.all([
    fundIds.length === 1
      ? funds.findOne({ _id: fundIds[0] }, fundOptions).then((f) => (f ? [f] : []))
      : funds.find({ _id: { $in: fundIds } }, fundOptions).toArray(),
    indexFundPositionsCollection<IndexFundPosition>(db)
      .find(
        { fundId: { $in: positionFundIds } },
        {
          projection: {
            fundId: 1,
            holderKind: 1,
            characterId: 1,
            imperialCharacterId: 1,
            corporationId: 1,
            nppId: 1,
            units: 1,
          },
        }
      )
      .toArray(),
  ]);
}

const prefetchedDividendHoldings = new WeakMap<
  ReadonlyMap<string, Corporation>,
  { keys: Set<string>; task: ReturnType<typeof loadFundDividendHoldings> }
>();

/** Start the holding reads while the turn writes its operating cash. */
export function prefetchFundDividendHoldings(
  db: Db,
  corpById: ReadonlyMap<string, Corporation>,
  fundIds: ObjectId[]
): Promise<void> {
  const keys = new Set(fundIds.map((id) => id.toString()));
  const task = loadFundDividendHoldings(db, fundIds, fundIds);
  prefetchedDividendHoldings.set(corpById, { keys, task });
  return task.then(
    () => undefined,
    () => {
      prefetchedDividendHoldings.delete(corpById);
    }
  );
}

export async function prepareIndexFundDividendsBatch(
  db: Db,
  accruals: readonly FundDividendAccrualInput[],
  options: FundDividendBatchOptions & { turn: number }
): Promise<(db: Db, onTxTask?: (task: Promise<void>) => void) => Promise<void>> {
  const valid = accruals.filter((a) => Number.isFinite(a.amountAnchor) && a.amountAnchor > 0);
  if (valid.length === 0) return async () => {};
  const forex = options.forexEnabled ?? isForexEnabled();
  const { turn } = options;
  // Fund unit supply and the holder list determine the payout allocation.
  const uniqueFundIds = [...new Map(valid.map((a) => [a.fundId.toString(), a.fundId])).values()];
  const loadHolderReferences = options.loadHolderReferences && !options.referenceContext;
  const positionFundIds =
    loadHolderReferences && accruals.length !== valid.length
      ? [...new Map(accruals.map((a) => [a.fundId.toString(), a.fundId])).values()]
      : uniqueFundIds;
  const preload = options.corpById && prefetchedDividendHoldings.get(options.corpById);
  if (options.corpById) prefetchedDividendHoldings.delete(options.corpById);
  const sameFunds =
    preload &&
    uniqueFundIds.length === preload.keys.size &&
    positionFundIds.length === uniqueFundIds.length &&
    uniqueFundIds.every((id) => preload.keys.has(id.toString()));
  const [[fundDocs, positionDocs], forexEnabled] = await Promise.all([
    sameFunds
      ? preload.task.catch(() => loadFundDividendHoldings(db, uniqueFundIds, positionFundIds))
      : loadFundDividendHoldings(db, uniqueFundIds, positionFundIds),
    forex,
  ]);
  const fundById = new Map<string, IndexFund>(fundDocs.map((f) => [f._id.toString(), f]));
  // Collect payable positions in cursor order, since the cap consumes the remaining payout.
  const positionsByFund = new Map<string, IndexFundPosition[]>();
  const corpIds = new Map(valid.map((a) => [a.corporationId.toString(), a.corporationId]));
  const charIds = new Map<string, ObjectId>();
  const impIds = new Map<string, ObjectId>();
  const nppIds = new Map<string, ObjectId>();
  const incomeSellers: IncomePayoutSellerRef[] = [];
  for (const position of positionDocs) {
    if (loadHolderReferences && position.units > 0) {
      const seller = fundDividendSeller(position);
      if (seller) incomeSellers.push(seller);
    }
    const key = position.fundId.toString();
    if (!fundById.has(key) || position.holderKind === "fund_reserve" || position.units <= 0)
      continue;
    const list = positionsByFund.get(key);
    if (list) list.push(position);
    else positionsByFund.set(key, [position]);
    if (position.holderKind === "character" && position.characterId)
      charIds.set(position.characterId.toString(), position.characterId);
    if (position.holderKind === "imperial_character" && position.imperialCharacterId)
      impIds.set(position.imperialCharacterId.toString(), position.imperialCharacterId);
    if (position.holderKind === "corporation" && position.corporationId)
      corpIds.set(position.corporationId.toString(), position.corporationId);
    if (position.holderKind === "npp" && position.nppId)
      nppIds.set(position.nppId.toString(), position.nppId);
  }
  const reference =
    options.referenceContext ??
    (incomeSellers.length ? loadIncomePayoutReferenceContext(db, incomeSellers, turn) : undefined);
  const rateInputs = Promise.resolve(reference).then(async (context) => {
    const rates = options.exchangeRatesByCurrency ?? context?.rates;
    return !forexEnabled ? {} : rates ? Object.fromEntries(rates) : loadFxRatesRecord(db);
  });
  const [corpDocs, nppDocs, referenceContext, preloadedFxRates, fundFxRates] = await Promise.all([
    corpIds.size && !options.corpById
      ? corporationsCollection(db)
          .find(
            { _id: { $in: [...corpIds.values()] } },
            { projection: { name: 1, countryId: 1, liquidCurrencyCode: 1 } }
          )
          .toArray()
      : Promise.resolve([] as Corporation[]),
    options.nppById
      ? Promise.resolve(
          [...nppIds.keys()].flatMap((id) => {
            const row = options.nppById?.get(id);
            return row ? [row] : [];
          })
        )
      : nppIds.size
        ? nppsCollection<{ _id: ObjectId; countryId: CountryId }>(db)
            .find({ _id: { $in: [...nppIds.values()] } }, { projection: { _id: 1, countryId: 1 } })
            .toArray()
        : Promise.resolve([]),
    reference,
    rateInputs,
    rateInputs.then((rates) => loadBatchFundPayoutRates(db, fundDocs, rates, forexEnabled)),
  ]);
  const [charDocs, impDocs] = await Promise.all([
    actorsCover([...charIds.values()], referenceContext?.regularActors)
      ? Promise.resolve(referenceContext!.regularActors)
      : charIds.size
        ? charactersCollection(db)
            .find({ _id: { $in: [...charIds.values()] } }, { projection: { _id: 1, name: 1 } })
            .toArray()
        : Promise.resolve([] as Pick<Character, "_id" | "name">[]),
    actorsCover([...impIds.values()], referenceContext?.imperialActors)
      ? Promise.resolve(referenceContext!.imperialActors)
      : impIds.size
        ? imperialCharactersCollection(db)
            .find({ _id: { $in: [...impIds.values()] } }, { projection: { _id: 1, name: 1 } })
            .toArray()
        : Promise.resolve([] as Pick<ImperialCharacter, "_id" | "name">[]),
  ]);
  return (db, onTxTask) =>
    processIndexFundDividendsBatchWork(db, {
      ...options,
      onNonCharacterTxTask: onTxTask ?? options.onNonCharacterTxTask,
      forexEnabled,
      referenceContext,
      preloadedFxRates,
      fundById,
      fundFxRates,
      valid,
      positionsByFund,
      corpIds,
      corpDocs,
      nppDocs,
      charDocs,
      impDocs,
    });
}

async function processIndexFundDividendsBatchWork(
  db: Db,
  options: FundDividendBatchOptions & {
    turn: number;
    forexEnabled: boolean;
    preloadedFxRates: Partial<Record<CurrencyCode, number>>;
    fundById: ReadonlyMap<string, IndexFund>;
    fundFxRates: Awaited<ReturnType<typeof loadBatchFundPayoutRates>>;
    valid: readonly FundDividendAccrualInput[];
    positionsByFund: ReadonlyMap<string, IndexFundPosition[]>;
    corpIds: ReadonlyMap<string, ObjectId>;
    corpDocs: Corporation[];
    nppDocs: { _id: ObjectId; countryId: CountryId }[];
    charDocs: Pick<Character, "_id" | "name">[];
    impDocs: Pick<ImperialCharacter, "_id" | "name">[];
  }
): Promise<void> {
  const {
    turn,
    forexEnabled,
    referenceContext,
    preloadedFxRates,
    fundById,
    fundFxRates,
    valid,
    positionsByFund,
    corpIds,
    corpDocs,
    nppDocs,
    charDocs,
    impDocs,
  } = options;
  const now = new Date();
  const nppById = new Map(nppDocs.map((n) => [n._id.toString(), n]));
  const corpById = new Map(
    [
      ...corpDocs,
      ...(options.corpById
        ? [...corpIds.keys()].flatMap((id) => {
            const corp = options.corpById?.get(id);
            return corp ? [corp] : [];
          })
        : []),
    ].map((corp) => {
      const currency = resolveCorpLiquidCurrencyCode(corp);
      const rate = forexEnabled && currency ? preloadedFxRates[currency] : 1;
      return [corp._id.toString(), { corp, currency, rate }] as const;
    })
  );
  const corporateInc = new Map<string, { id: ObjectId; amt: number }>();
  const charNameById = new Map(charDocs.map((c) => [c._id.toString(), c.name]));
  const impNameById = new Map(impDocs.map((c) => [c._id.toString(), c.name]));
  const preparedPositionsByFund = new Map<
    string,
    {
      positions: IndexFundPosition[];
      units: Float64Array;
      kinds: Uint8Array;
      ids: (ObjectId | undefined)[];
      idKeys: string[];
      names: (string | undefined)[];
      holderTemplates: (
        Parameters<typeof buildIndexFundDividendTxEntry>[0]["holder"] | undefined
      )[];
      payees: (ReturnType<typeof corpById.get> | undefined)[];
      npps: (ReturnType<typeof nppById.get> | undefined)[];
      holderKeys: string[];
      nppKeys: string[];
      fundFxRate: number | undefined;
    }
  >();
  for (const [fundKey, positions] of positionsByFund) {
    const units = Float64Array.from(positions, (position) => position.units);
    const kinds = new Uint8Array(positions.length);
    const ids: (ObjectId | undefined)[] = new Array(positions.length);
    const idKeys: string[] = new Array(positions.length);
    const names: (string | undefined)[] = new Array(positions.length);
    const holderTemplates: (
      Parameters<typeof buildIndexFundDividendTxEntry>[0]["holder"] | undefined
    )[] = new Array(positions.length);
    const payees: (ReturnType<typeof corpById.get> | undefined)[] = new Array(positions.length);
    const npps: (ReturnType<typeof nppById.get> | undefined)[] = new Array(positions.length);
    const holderKeys: string[] = new Array(positions.length);
    const nppKeys: string[] = new Array(positions.length);
    const fund = fundById.get(fundKey)!;
    const fundFxRate = fundFxRates.get(fund.anchorCurrencyCode);
    for (let index = 0; index < positions.length; index++) {
      const position = positions[index]!;
      const id =
        position.holderKind === "character"
          ? position.characterId
          : position.holderKind === "imperial_character"
            ? position.imperialCharacterId
            : position.holderKind === "corporation"
              ? position.corporationId
              : position.nppId;
      if (!id) continue;
      ids[index] = id;
      const idString = id.toString();
      idKeys[index] = idString;
      if (position.holderKind === "character" && fundFxRate != null) {
        names[index] = charNameById.get(idString);
        if (names[index]) kinds[index] = 1;
      } else if (position.holderKind === "imperial_character" && fundFxRate != null) {
        names[index] = impNameById.get(idString);
        if (names[index]) kinds[index] = 2;
      } else if (position.holderKind === "corporation") {
        const payee = corpById.get(idString);
        if (payee?.rate && Number.isFinite(payee.rate) && payee.rate > 0) {
          payees[index] = payee;
          kinds[index] = 3;
        }
      } else if (position.holderKind === "npp") {
        const npp = nppById.get(idString);
        if (npp) {
          npps[index] = npp;
          nppKeys[index] = `${fundKey}:${idString}`;
          kinds[index] = 4;
        }
      }
      if (kinds[index] > 0 && kinds[index] < 4)
        holderKeys[index] = `${fundKey}:${position.holderKind}:${idString}`;
      if (kinds[index] === 1)
        holderTemplates[index] = {
          holderKind: "character",
          holderId: id,
          holderName: names[index]!,
        };
      else if (kinds[index] === 2)
        holderTemplates[index] = {
          holderKind: "imperial_character",
          holderId: id,
          holderName: names[index]!,
        };
      else if (kinds[index] === 3) {
        const payee = payees[index]!;
        holderTemplates[index] = {
          holderKind: "corporation",
          holderId: payee.corp._id,
          holderName: payee.corp.name,
          currencyCode: payee.currency ?? "USD",
        };
      }
    }
    preparedPositionsByFund.set(fundKey, {
      positions,
      units,
      kinds,
      ids,
      idKeys,
      names,
      holderTemplates,
      payees,
      npps,
      holderKeys,
      nppKeys,
      fundFxRate,
    });
  }

  // Aggregators (all $inc, so additive across accruals).
  const fundCashInc = new Map<string, { id: ObjectId; amt: number }>();
  const nppInc = new Map<string, { id: ObjectId; amt: number }>();
  const holderTxEntries: ReturnType<typeof buildIndexFundDividendTxEntry>[] = [];
  const holderTxRows = new Map<string, ReturnType<typeof buildIndexFundDividendTxEntry>>();
  const addHolderTx = (
    key: string,
    amount: number,
    amountAnchor: number,
    units: number,
    fund: IndexFund,
    holder: Parameters<typeof buildIndexFundDividendTxEntry>[0]["holder"],
    corporationId: ObjectId,
    corporationName: string | undefined
  ) => {
    const current = holderTxRows.get(key);
    if (current) {
      current.amount += amount;
      current.anchorAmount = (current.anchorAmount ?? 0) + amountAnchor;
      if (current.meta)
        current.meta.corporationCount = Number(current.meta.corporationCount ?? 1) + 1;
    } else {
      const entry = buildIndexFundDividendTxEntry({
        fund,
        holder,
        amountAnchor,
        amountNative: amount,
        units,
        corporationId,
        corporationName,
        turn,
        createdAt: now,
      });
      entry.meta = { ...entry.meta, corporationCount: 1 };
      holderTxRows.set(key, entry);
    }
  };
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
  const retainedRows = new Map<string, ReturnType<typeof buildIndexFundRetainedDividendTxEntry>>();
  const fundTxTotals = new Map<
    string,
    {
      fund: IndexFund;
      distributed: number;
      retained: number;
      holders: number;
      corporationIds: Set<string>;
    }
  >();

  const addAmt = (
    map: Map<string, { id: ObjectId; amt: number }>,
    id: ObjectId,
    amt: number,
    key = id.toString()
  ) => {
    const e = map.get(key) ?? { id, amt: 0 };
    e.amt += amt;
    map.set(key, e);
  };

  for (const accrual of valid) {
    const fundKey = accrual.fundId.toString();
    const fund = fundById.get(fundKey);
    if (!fund) continue;
    const split = splitIndexFundDividend(accrual.amountAnchor);
    if (split.grossAnchor <= 0) continue;

    const prepared = preparedPositionsByFund.get(fundKey);
    const positions = prepared?.positions ?? [];
    const perUnitDividend = fund.unitSupply > 0 ? split.passThroughAnchor / fund.unitSupply : 0;
    const fundFxRate = prepared?.fundFxRate;
    const corporationName = corpById.get(accrual.corporationId.toString())?.corp.name;
    let holdersPaid = 0;
    let distributedAnchor = 0;

    for (let index = 0; index < positions.length; index++) {
      const position = positions[index]!;
      const holderDividend = cappedUnitDividend(
        split.passThroughAnchor,
        distributedAnchor,
        prepared!.units[index]!,
        perUnitDividend
      );
      if (holderDividend <= 0) continue;

      if (prepared!.kinds[index] === 1 || prepared!.kinds[index] === 2) {
        addHolderTx(
          prepared!.holderKeys[index]!,
          holderDividend * fundFxRate!,
          holderDividend,
          position.units,
          fund,
          prepared!.holderTemplates[index]!,
          accrual.corporationId,
          corporationName
        );
        holdersPaid++;
        distributedAnchor += holderDividend;
      } else if (prepared!.kinds[index] === 3) {
        const payee = prepared!.payees[index]!;
        const { corp, currency, rate } = payee;
        const native = anchorToCorpCapital(holderDividend, currency, rate!);
        addAmt(corporateInc, corp._id, native, prepared!.idKeys[index]!);
        addHolderTx(
          prepared!.holderKeys[index]!,
          native,
          holderDividend,
          position.units,
          fund,
          prepared!.holderTemplates[index]!,
          accrual.corporationId,
          corporationName
        );
        holdersPaid++;
        distributedAnchor += holderDividend;
      } else if (prepared!.kinds[index] === 4) {
        const npp = prepared!.npps[index]!;
        // NPP holder rows are summed per (fund, NPP) for the whole turn and
        // emitted after the loop: one row instead of one per paying
        // corporation. The credited balance is unchanged (it was already
        // aggregated per NPP) and so is every account total; only the
        // per-corporation split of anonymous NPP rows is dropped.
        const rowKey = prepared!.nppKeys[index]!;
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
        addAmt(nppInc, prepared!.ids[index]!, holderDividend, prepared!.idKeys[index]!);
        holdersPaid++;
        distributedAnchor += holderDividend;
      }
    }

    const undistributedPassThrough = dividendRemainder(split.passThroughAnchor, distributedAnchor);
    const retainedAnchor = split.reinvestAnchor + undistributedPassThrough;
    addAmt(fundCashInc, accrual.fundId, retainedAnchor);
    if (retainedAnchor > 0) {
      const retained = retainedRows.get(fundKey);
      if (retained) {
        retained.amount += retainedAnchor;
        retained.anchorAmount = (retained.anchorAmount ?? 0) + retainedAnchor;
        retained.meta = {
          ...retained.meta,
          corporationCount: Number(retained.meta?.corporationCount ?? 1) + 1,
        };
      } else {
        const entry = buildIndexFundRetainedDividendTxEntry({
          fund,
          amountAnchor: retainedAnchor,
          corporationId: accrual.corporationId,
          turn,
          createdAt: now,
        });
        entry.meta = { ...entry.meta, corporationCount: 1 };
        retainedRows.set(fundKey, entry);
      }
    }
    const total = fundTxTotals.get(fundKey) ?? {
      fund,
      distributed: 0,
      retained: 0,
      holders: 0,
      corporationIds: new Set<string>(),
    };
    total.distributed += distributedAnchor;
    total.retained += retainedAnchor;
    total.holders += holdersPaid;
    total.corporationIds.add(accrual.corporationId.toString());
    fundTxTotals.set(fundKey, total);
  }

  for (const row of holderTxRows.values()) {
    const count = Number(row.meta?.corporationCount ?? 1);
    if (count > 1) {
      const meta = { ...row.meta };
      delete meta.corporationId;
      delete meta.corporationName;
      row.meta = meta;
    }
    holderTxEntries.push(row);
  }
  for (const row of retainedRows.values()) {
    if (Number(row.meta?.corporationCount ?? 1) > 1) {
      const meta = { ...row.meta };
      delete meta.corporationId;
      row.meta = meta;
    }
    holderTxEntries.push(row);
  }
  for (const total of fundTxTotals.values()) {
    const corporationCount = total.corporationIds.size;
    fundTxDocs.push({
      fundId: total.fund._id,
      kind: "dividend_pass_through",
      navAnchor: total.fund.quotedNav,
      amountAnchor: total.distributed,
      note: `Dividend pass-through: ${total.distributed.toFixed(2)}₳ to ${total.holders} holders from ${corporationCount} corporations`,
      createdAt: now,
    });
    fundTxDocs.push({
      fundId: total.fund._id,
      kind: "dividend_reinvest",
      navAnchor: total.fund.quotedNav,
      amountAnchor: total.retained,
      note: `Dividend retained: ${total.retained.toFixed(2)}₳ from ${corporationCount} corporations`,
      createdAt: now,
    });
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

  // Bulk writes, one round-trip per collection.
  const fundOps = [...fundCashInc.values()]
    .filter((e) => e.amt !== 0)
    .map((e) => ({
      updateOne: {
        filter: { _id: e.id },
        update: { $inc: { cashAnchor: e.amt }, $set: { updatedAt: now } },
      },
    }));
  const corporateOps = [...corporateInc.values()].map((e) => ({
    updateOne: {
      filter: { _id: e.id },
      update: { $inc: { liquidCapital: e.amt }, $set: { updatedAt: now } },
    },
  }));
  await payFundHolderIncome(
    db,
    "fund-batch",
    turn,
    now,
    holderTxEntries,
    forexEnabled,
    referenceContext
  );
  const nppOps = [...nppInc.values()].map((e) => ({
    updateOne: {
      filter: { _id: e.id },
      update: { $inc: { nppInvestmentCashAnchor: e.amt }, $set: { updatedAt: now } },
    },
  }));

  if (
    corporateOps.length &&
    (await corporationsCollection(db).bulkWrite(corporateOps, { ordered: false })).matchedCount !==
      corporateOps.length
  )
    throw new Error("Dividend corporate recipients changed");
  if (
    fundOps.length &&
    (await indexFundsCollection<Document>(db).bulkWrite(fundOps, { ordered: false }))
      .matchedCount !== fundOps.length
  )
    throw new Error("Dividend fund recipients changed");
  if (
    nppOps.length &&
    (await nppsCollection<Document>(db).bulkWrite(nppOps, { ordered: false })).matchedCount !==
      nppOps.length
  )
    throw new Error("Dividend NPP recipients changed");
  await insertFundTransactionsBulk(db, fundTxDocs, { ordered: false });
  await afterCommit(db, async () => {
    const ledgerDb = unboundDb(db);
    const thresholds = options.thresholds;
    if (!thresholds) {
      await logIndexFundDividendBulk(ledgerDb, holderTxEntries);
      return;
    }
    const characters = holderTxEntries.filter((entry) => entry.subjectType === "character");
    const otherHolders = holderTxEntries.filter((entry) => entry.subjectType !== "character");
    const ratesMap =
      options.exchangeRatesByCurrency ??
      referenceContext?.rates ??
      new Map(
        Object.entries(preloadedFxRates).filter(
          (entry): entry is [CurrencyCode, number] => typeof entry[1] === "number"
        )
      );
    const emitOptions = {
      turnLengthMinutes: referenceContext?.config?.turnLengthMinutes ?? 60,
      ratesByCurrency: ratesMap,
    };
    const chunks: (typeof holderTxEntries)[] = characters.length > 0 ? [characters] : [];
    for (let start = 0; start < otherHolders.length; start += 2500)
      chunks.push(otherHolders.slice(start, start + 2500));
    if (chunks.length === 0) return;
    const task = runInLanes(chunks, 4, (chunk) =>
      emitTxBulk(ledgerDb, chunk, thresholds, emitOptions)
    );
    if (options.onNonCharacterTxTask) {
      void task.catch(() => undefined);
      options.onNonCharacterTxTask(task);
    } else await task;
  });
}

async function loadBatchFundPayoutRates(
  db: Db,
  funds: readonly Pick<IndexFund, "anchorCurrencyCode">[],
  rates: Partial<Record<CurrencyCode, number>>,
  forexEnabled: boolean
): Promise<Map<CurrencyCode, number>> {
  const resolved = new Map<CurrencyCode, number>();
  const missing = new Set<CurrencyCode>();
  for (const { anchorCurrencyCode: currency } of funds) {
    const rate = forexEnabled ? rates[currency] : 1;
    if (rate && Number.isFinite(rate) && rate > 0) resolved.set(currency, rate);
    else missing.add(currency);
  }
  if (missing.size === 1) {
    const [currency] = missing;
    const rate = await loadFundPayoutFxRate(db, currency, forexEnabled);
    if (rate !== null) resolved.set(currency, rate);
  } else if (missing.size > 1) {
    const rows = await exchangeRatesCollection(db)
      .find({ currencyCode: { $in: [...missing] } }, { projection: { currencyCode: 1, rate: 1 } })
      .toArray();
    // Match the single-currency fallback's first quote, including an invalid one.
    for (const { currencyCode, rate } of rows) {
      if (missing.delete(currencyCode) && Number.isFinite(rate) && rate > 0)
        resolved.set(currencyCode, rate);
    }
  }
  return resolved;
}

/** Aggregate each recipient/currency before the atomic source payout. */
async function payFundHolderIncome(
  db: Db,
  source: string,
  turn: number,
  now: Date,
  entries: ReturnType<typeof buildIndexFundDividendTxEntry>[],
  forexEnabled: boolean,
  preloadedContext?: IncomePayoutReferenceContext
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
  const credits = [...grouped.values()];
  const regularIds = new Set(
    preloadedContext?.regularActors.map((actor) => actor._id.toHexString()) ?? []
  );
  const imperialIds = new Set(
    preloadedContext?.imperialActors.map((actor) => actor._id.toHexString()) ?? []
  );
  const covered =
    preloadedContext &&
    credits.every((credit) =>
      (credit.ownerCollection === "characters" ? regularIds : imperialIds).has(
        credit.characterId.toHexString()
      )
    );
  const referenceContext =
    covered && preloadedContext
      ? preloadedContext
      : credits.length
        ? await loadIncomePayoutReferenceContext(db, credits, turn)
        : undefined;
  await creditIncomeAfterTax(db, source, turn, now, credits, { referenceContext });
}
