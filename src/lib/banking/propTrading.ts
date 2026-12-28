import { ObjectId, type Db } from "mongodb";
import type { BankCharter, PropPosition } from "@/lib/db/types/bank";
import type { Bond } from "@/lib/db/types/bond";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import type { IndexFund } from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { COUNTRY_CURRENCY_MAP, ZOD_CURRENCY_ENUM } from "@/lib/constants/currencies";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
  shareTradeAnchorValue,
} from "@/lib/currency/corporationCapital";
import { mayDistribute, type BalanceSheetOptions } from "./rules/balanceSheet";
import { getCashReserves } from "./bankCash";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { settlePropBookChange } from "./propSettlement";
import { releasePropBondUnits, reservePropBondUnits } from "./propBondHolders";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import {
  loadPropForexFeeQuote,
  propForexFeeReceipt,
  settlePendingPropForexFee,
} from "./propForexFees";
import { addPropForexVolume } from "./rules/propForexFees";
import { loadBankingPolicy } from "./policy";
import { allowedPropOpeningAssets } from "./rules/propAssets";
import { savingsReadsAuthoritative } from "./rules/policy";
import {
  nonConvertibleCurrencyMessage,
  nonConvertibleTradeCurrency,
} from "@/lib/economy/rules/commandEconomy";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Leverage math lives in the rules zone (`rules/propLeverage.ts`) so
 * read-only consumers need no database import to use the same numbers.
 * Imported for local use and re-exported so every existing import keeps
 * resolving to the one implementation.
 */
import {
  PROP_LEVERAGE_MULTIPLE,
  computePropEquityBase,
  sumPositionMarks,
} from "@/lib/banking/rules/propLeverage";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";

export { PROP_LEVERAGE_MULTIPLE, computePropEquityBase, sumPositionMarks };

/** Provisional - max forex mark value per currency as a fraction of equityBase. */
export const PER_CURRENCY_FOREX_CAP_FRACTION = 0.5;

function isCurrencyCode(value: string): value is CurrencyCode {
  return (ZOD_CURRENCY_ENUM as readonly string[]).includes(value);
}

export type PropAsset = PropPosition["asset"];

export type OpenPositionInput = {
  asset: PropAsset;
  ref: string;
  units: number;
  maxCost?: number;
  minProceeds?: number;
};

/**
 * Why a bank may not buy `foreign` with `home`, or null when it may. A planned
 * economy's money has a fixed rate and no open market, so a bank desk is refused
 * exactly where the player exchange is. Only new positions are checked: a
 * position already held can always be closed.
 */
async function nonConvertiblePositionError(
  db: Db,
  home: CurrencyCode,
  foreign: CurrencyCode
): Promise<string | null> {
  const [gameState, gameConfig] = await Promise.all([
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1 } }
    ),
  ]);
  const blocked = nonConvertibleTradeCurrency(
    [home, foreign],
    gameState?.currentYear,
    gameConfig?.commandEconomyEnabled === true
  );
  return blocked ? nonConvertibleCurrencyMessage(blocked) : null;
}

/** Read-only cash preview; the execution checks the player's accepted cash bound. */
export async function quoteForexPosition(
  db: Db,
  corporationId: ObjectId,
  input: OpenPositionInput
) {
  const policy = await loadBankingPolicy(db);
  if (!policy.propForexFees || input.asset !== "forex")
    return { ok: false as const, error: "Forex fee quoting is not enabled" };
  if (!Number.isFinite(input.units) || input.units <= 0)
    return { ok: false as const, error: "Units must be positive" };
  const corp = await corporationsCollection(db).findOne(
    { _id: corporationId },
    { projection: { bankCharter: 1, bankPropForexVolume: 1 } }
  );
  if (!corp || !isPropCharter(corp.bankCharter))
    return { ok: false as const, error: "No active investment charter" };
  const currencyCode = corp.bankCharter.currency as CurrencyCode;
  const foreign = input.ref.trim().toUpperCase();
  if (!isCurrencyCode(foreign) || foreign === currencyCode)
    return { ok: false as const, error: "Choose a foreign currency" };
  try {
    const quote = await loadPropForexFeeQuote(
      db,
      corp,
      currencyCode,
      foreign,
      input.units,
      await getCurrentTurn(db)
    );
    return {
      ok: true as const,
      fee: quote.feeLocal,
      feeRate: quote.feeRate,
      mark: quote.markLocal,
      cost: quote.markLocal + quote.feeLocal,
      proceeds: quote.markLocal - quote.feeLocal,
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Forex quote unavailable",
    };
  }
}

export type OpenPositionResult =
  | {
      ok: true;
      position: PropPosition;
      cost: number;
      cashReserves: number;
      propBookMarkValue: number;
      fee?: number;
    }
  | { ok: false; error: string };

export type ClosePositionResult =
  | {
      ok: true;
      proceeds: number;
      realizedPnl: number;
      cashReserves: number;
      propBookMarkValue: number;
      fee?: number;
    }
  | { ok: false; error: string };

export type MarkBookResult = {
  positions: PropPosition[];
  propBookMarkValue: number;
};

type ResolvedPositionRef = { ok: true; ref: string } | { ok: false; error: string };

function finiteOrZero(value: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isPropCharter(charter: BankCharter | undefined): charter is BankCharter {
  return charterMay(charter, "proprietaryTrading");
}

/**
 * Player-facing prop tickets can identify an equity by its displayed company
 * name or public sequential ID. Positions always retain the canonical ObjectId
 * so subsequent marks, closes, and duplicate detection are unambiguous.
 */
async function resolvePositionRef(
  db: Db,
  asset: PropAsset,
  submittedRef: string
): Promise<ResolvedPositionRef> {
  const ref = submittedRef.trim();
  if (!ref) return { ok: false, error: "Position ref is required" };

  if (asset === "forex") {
    const currency = ref.toUpperCase();
    return isCurrencyCode(currency)
      ? { ok: true, ref: currency }
      : { ok: false, error: "Forex ref must be a currency code" };
  }

  if (asset !== "equity") {
    if (asset === "bond") {
      return ObjectId.isValid(ref)
        ? { ok: true, ref: new ObjectId(ref).toString() }
        : { ok: false, error: "Bond positions require a valid id" };
    }
    if (ObjectId.isValid(ref)) return { ok: true, ref: new ObjectId(ref).toString() };
    const fund = await indexFundsCollection(db).findOne(
      {
        $or: [
          { slug: ref.toLowerCase() },
          { name: { $regex: `^${escapeRegex(ref)}$`, $options: "i" } },
        ],
      },
      { projection: { _id: 1 } }
    );
    return fund
      ? { ok: true, ref: fund._id.toString() }
      : { ok: false, error: "Index fund not found" };
  }

  const corporations = corporationsCollection(db);
  let corporation: Pick<Corporation, "_id"> | null = null;
  if (ObjectId.isValid(ref)) {
    corporation = await corporations.findOne(
      { _id: new ObjectId(ref) },
      { projection: { _id: 1 } }
    );
  } else if (/^\d+$/.test(ref)) {
    corporation = await corporations.findOne(
      { sequentialId: Number(ref) },
      { projection: { _id: 1 } }
    );
  } else {
    corporation = await corporations.findOne(
      { name: { $regex: `^${escapeRegex(ref)}$`, $options: "i" } },
      { projection: { _id: 1 } }
    );
  }

  return corporation
    ? { ok: true, ref: corporation._id.toString() }
    : { ok: false, error: "Equity corporation not found" };
}

function forexMarkByCurrency(positions: PropPosition[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of positions) {
    if (p.asset !== "forex") continue;
    const key = p.ref;
    map.set(key, (map.get(key) ?? 0) + Math.max(0, finiteOrZero(p.markValue ?? p.costBasis)));
  }
  return map;
}

type MarkCorp = Pick<Corporation, "_id" | "sharePrice" | "liquidCurrencyCode" | "countryId">;
type MarkBond = Pick<
  Bond,
  "_id" | "marketPrice" | "faceValue" | "countryId" | "corporationId" | "currencyCode" | "matured"
>;

/** Price inputs for a set of positions, keyed by `_id` hex string. */
interface MarkInputs {
  corporations: Map<string, MarkCorp>;
  indexFunds: Map<string, Pick<IndexFund, "_id" | "quotedNav">>;
  bonds: Map<string, MarkBond>;
}

function uniqueObjectIds(refs: string[]): ObjectId[] {
  return [...new Set(refs.filter((ref) => ObjectId.isValid(ref)))].map((ref) => new ObjectId(ref));
}

/**
 * Batch-load every price source a set of positions needs: one read per asset
 * collection plus one for bond issuers not already loaded, instead of one or two
 * reads per position (Sentry N+1 on the prop positions route).
 */
async function loadMarkInputs(
  db: Db,
  positions: Pick<PropPosition, "asset" | "ref" | "units">[]
): Promise<MarkInputs> {
  const priced = positions.filter((p) => finiteOrZero(p.units) > 0);
  const refsFor = (asset: PropPosition["asset"]) =>
    uniqueObjectIds(priced.filter((p) => p.asset === asset).map((p) => p.ref));
  const equityIds = refsFor("equity");
  const fundIds = refsFor("indexUnit");
  const bondIds = refsFor("bond");

  const [corps, funds, bonds] = await Promise.all([
    equityIds.length > 0
      ? corporationsCollection(db)
          .find(
            { _id: { $in: equityIds } },
            { projection: { sharePrice: 1, liquidCurrencyCode: 1, countryId: 1 } }
          )
          .toArray()
      : Promise.resolve([] as Corporation[]),
    fundIds.length > 0
      ? indexFundsCollection(db)
          .find({ _id: { $in: fundIds } }, { projection: { quotedNav: 1 } })
          .toArray()
      : Promise.resolve([] as IndexFund[]),
    bondIds.length > 0
      ? bondsCollection(db)
          .find(
            { _id: { $in: bondIds } },
            {
              projection: {
                marketPrice: 1,
                faceValue: 1,
                countryId: 1,
                corporationId: 1,
                currencyCode: 1,
                matured: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([] as Bond[]),
  ]);

  const corporations = new Map<string, MarkCorp>(corps.map((c) => [c._id.toString(), c]));
  const issuerIds = [
    ...new Map(
      bonds
        .filter(
          (b) => !b.currencyCode && b.corporationId && !corporations.has(b.corporationId.toString())
        )
        .map((b) => [b.corporationId!.toString(), b.corporationId!])
    ).values(),
  ];
  if (issuerIds.length > 0) {
    const issuers = await corporationsCollection(db)
      .find({ _id: { $in: issuerIds } }, { projection: { liquidCurrencyCode: 1, countryId: 1 } })
      .toArray();
    for (const issuer of issuers) corporations.set(issuer._id.toString(), issuer);
  }

  return {
    corporations,
    indexFunds: new Map(funds.map((f) => [f._id.toString(), f])),
    bonds: new Map(bonds.map((b) => [b._id.toString(), b])),
  };
}

/** Pure mark of one position against preloaded price inputs. */
function markFromInputs(
  position: Pick<PropPosition, "asset" | "ref" | "units">,
  homeCurrency: CurrencyCode,
  rates: Map<CurrencyCode, number>,
  inputs: MarkInputs
): number {
  const units = finiteOrZero(position.units);
  if (!(units > 0)) return 0;

  const homeRate = rates.get(homeCurrency) ?? 1;

  if (position.asset === "equity") {
    if (!ObjectId.isValid(position.ref)) return 0;
    const corp = inputs.corporations.get(new ObjectId(position.ref).toString());
    if (!corp) return 0;
    const corpCode = resolveCorpLiquidCurrencyCode(corp);
    const corpRate = corpCode ? (rates.get(corpCode) ?? 1) : 1;
    const anchor = shareTradeAnchorValue(units, corp, corpRate);
    return anchorToCorpCapital(anchor, homeCurrency, homeRate);
  }

  if (position.asset === "indexUnit") {
    if (!ObjectId.isValid(position.ref)) return 0;
    const fund = inputs.indexFunds.get(new ObjectId(position.ref).toString());
    const navAnchor = finiteOrZero(fund?.quotedNav ?? 0);
    return anchorToCorpCapital(units * navAnchor, homeCurrency, homeRate);
  }

  if (position.asset === "bond") {
    if (!ObjectId.isValid(position.ref)) return 0;
    const bond = inputs.bonds.get(new ObjectId(position.ref).toString());
    if (!bond || bond.matured) return 0;
    const face = finiteOrZero(bond.faceValue) || BOND_UNIT_FACE_VALUE;
    const price = finiteOrZero(bond.marketPrice);
    const localFace = units * face * price;
    // Bond face is in the bond's currency (explicit currencyCode, issuer corp, or issuing country).
    let bondCurrency: CurrencyCode | undefined = bond.currencyCode as CurrencyCode | undefined;
    if (!bondCurrency && bond.corporationId) {
      const issuer = inputs.corporations.get(bond.corporationId.toString()) ?? null;
      bondCurrency = resolveCorpLiquidCurrencyCode(issuer) ?? undefined;
    }
    if (!bondCurrency && bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP) {
      bondCurrency = COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP];
    }
    if (bondCurrency && bondCurrency !== homeCurrency) {
      const bondRate = rates.get(bondCurrency) ?? 1;
      const anchor = corpCapitalToAnchor(localFace, bondCurrency, bondRate);
      return anchorToCorpCapital(anchor, homeCurrency, homeRate);
    }
    return localFace;
  }

  // forex: ref is the foreign currency code; units are foreign face amount.
  if (!isCurrencyCode(position.ref)) return 0;
  const foreign = position.ref as CurrencyCode;
  if (foreign === homeCurrency) return units;
  const foreignRate = rates.get(foreign) ?? 1;
  const anchor = corpCapitalToAnchor(units, foreign, foreignRate);
  return anchorToCorpCapital(anchor, homeCurrency, homeRate);
}

/**
 * Resolve a single position's mark value in the bank's home currency.
 * Price sources:
 * - equity: corporation.sharePrice (local) via shareTradeAnchorValue → home FX
 * - indexUnit: indexFunds.quotedNav (anchor) → home FX
 * - bond: units × BOND_UNIT_FACE_VALUE × marketPrice in bond currency → home FX
 * - forex: foreign units converted through FX rates (local per ₳)
 */
export async function markPositionValue(
  db: Db,
  position: Pick<PropPosition, "asset" | "ref" | "units">,
  homeCurrency: CurrencyCode,
  fxRates?: Map<CurrencyCode, number>
): Promise<number> {
  if (!(finiteOrZero(position.units) > 0)) return 0;
  const rates = fxRates ?? (await loadFxRatesByCurrency(db));
  const inputs = await loadMarkInputs(db, [position]);
  return markFromInputs(position, homeCurrency, rates, inputs);
}

/**
 * Mark every position; returns a new array with fresh markValue fields.
 * Price sources load in one batch per collection, not one read per position.
 */
export async function markBook(db: Db, charter: BankCharter): Promise<MarkBookResult> {
  const homeCurrency = charter.currency as CurrencyCode;
  const book = charter.propBook ?? [];
  if (book.length === 0) {
    return { positions: [], propBookMarkValue: 0 };
  }
  const [fxRates, inputs] = await Promise.all([
    loadFxRatesByCurrency(db),
    loadMarkInputs(db, book),
  ]);
  const positions: PropPosition[] = [];
  let total = 0;
  for (const p of book) {
    const markValue = markFromInputs(p, homeCurrency, fxRates, inputs);
    positions.push({ ...p, markValue });
    total += markValue;
  }
  return { positions, propBookMarkValue: total };
}

/**
 * Open (or add to) a prop position. Buys debit the bank's reserves at the live mark
 * into the position cost basis; the market is the cash counterparty (same cash
 * leg shape as float share trading: buyer pays mark × units up front).
 */
export async function openPosition(
  db: Db,
  corporationId: ObjectId,
  input: OpenPositionInput
): Promise<OpenPositionResult> {
  const policy = await loadBankingPolicy(db);
  if (!policy.propTrading) {
    return { ok: false, error: "Prop trading is not enabled" };
  }
  if (!Number.isFinite(input.units) || !(input.units > 0)) {
    return { ok: false, error: "Units must be a positive number" };
  }
  if (!input.ref || typeof input.ref !== "string")
    return { ok: false, error: "Position ref is required" };
  if (policy.advancedCharters && input.asset === "equity") {
    const owner = await corporationsCollection(db).findOne(
      { _id: corporationId },
      { projection: { ceoType: 1 } }
    );
    if (!owner) return { ok: false, error: "Corporation not found" };
    if (!allowedPropOpeningAssets(true, owner.ceoType).includes(input.asset))
      return {
        ok: false,
        error: "Player bank prop purchases are limited to bonds, index units and forex",
      };
  }
  const resolvedRef = await resolvePositionRef(db, input.asset, input.ref);
  if (!resolvedRef.ok) return resolvedRef;
  const positionInput = { ...input, ref: resolvedRef.ref };

  if (policy.propForexFees && !(await settlePendingPropForexFee(db, corporationId)))
    return { ok: false, error: "A previous forex fee is still settling" };
  const corp = await corporationsCollection(db).findOne(
    { _id: corporationId },
    policy.propForexFees ? {} : { projection: { bankPropForexFee: 0, bankPropForexVolume: 0 } }
  );
  if (!corp) return { ok: false, error: "Corporation not found" };
  if (!allowedPropOpeningAssets(policy.advancedCharters, corp.ceoType).includes(input.asset))
    return {
      ok: false,
      error: "Player bank prop purchases are limited to bonds, index units and forex",
    };
  const charter = corp.bankCharter;
  if (!isPropCharter(charter)) {
    return {
      ok: false,
      error: "Only active investment or universal charters may run a prop book",
    };
  }

  // B7: a bank that fails the supervisory capital test may not take on NEW
  // risk. Closing positions stays open — forcing a thin bank to hold a book it
  // cannot support would be the opposite of the intent.
  if (charter.capitalStanding && !mayDistribute(charter.capitalStanding)) {
    return {
      ok: false,
      error:
        charter.capitalStanding === "undercapitalized"
          ? "This bank is below the minimum capital requirement and cannot open new positions until it recapitalizes."
          : "This bank does not survive the supervisory stress scenario and cannot open new positions until its capital improves.",
    };
  }

  const homeCurrency = charter.currency as CurrencyCode;
  if (positionInput.asset === "forex") {
    const blocked = await nonConvertiblePositionError(
      db,
      homeCurrency,
      positionInput.ref as CurrencyCode
    );
    if (blocked) return { ok: false, error: blocked };
  }
  let markCost = await markPositionValue(
    db,
    { asset: positionInput.asset, ref: positionInput.ref, units: positionInput.units },
    homeCurrency
  );
  if (!(markCost > 0)) {
    return { ok: false, error: "Could not price position (missing market data)" };
  }
  const turn = await getCurrentTurn(db);
  let forexQuote: Awaited<ReturnType<typeof loadPropForexFeeQuote>> | undefined;
  if (positionInput.asset === "forex" && policy.propForexFees) {
    if (positionInput.ref === homeCurrency)
      return { ok: false, error: "Choose a foreign currency" };
    try {
      forexQuote = await loadPropForexFeeQuote(
        db,
        corp,
        homeCurrency,
        positionInput.ref as CurrencyCode,
        positionInput.units,
        turn
      );
      markCost = forexQuote.markLocal;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Forex quote unavailable",
      };
    }
  }
  const cost = markCost + (forexQuote?.feeLocal ?? 0);
  if (input.maxCost !== undefined && cost > input.maxCost + 1e-9)
    return { ok: false, error: "Cash quote changed; request a new quote" };

  const liquid = getCashReserves(corp.bankCharter);
  if (cost > liquid + 1e-9) {
    return { ok: false, error: "Insufficient liquid capital for purchase" };
  }

  const marked = await markBook(db, charter);
  const nextBook = marked.positions.map((p) => ({ ...p }));
  const existingIdx = nextBook.findIndex(
    (p) => p.asset === positionInput.asset && p.ref === positionInput.ref
  );
  if (existingIdx >= 0) {
    const prev = nextBook[existingIdx]!;
    nextBook[existingIdx] = {
      ...prev,
      units: prev.units + positionInput.units,
      costBasis: prev.costBasis + cost,
      markValue: (prev.markValue ?? prev.costBasis) + markCost,
    };
  } else {
    nextBook.push({
      asset: positionInput.asset,
      ref: positionInput.ref,
      units: positionInput.units,
      costBasis: cost,
      markValue: markCost,
    });
  }

  const nextMark = sumPositionMarks(nextBook);
  const nextLiquid = liquid - cost;
  const equity = computePropEquityBase(nextLiquid, charter, nextMark, {
    playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, homeCurrency),
  });
  if (equity <= 0 || nextMark > PROP_LEVERAGE_MULTIPLE * equity + 1e-9) {
    return { ok: false, error: "Trade would breach prop leverage multiple" };
  }

  if (positionInput.asset === "forex") {
    const byCcy = forexMarkByCurrency(nextBook);
    const cap = PER_CURRENCY_FOREX_CAP_FRACTION * equity;
    const ccyMark = byCcy.get(positionInput.ref) ?? 0;
    if (ccyMark > cap + 1e-9) {
      return { ok: false, error: "Trade would breach per-currency forex cap" };
    }
  }

  // A bond buy has to consume the issue's public float and register the bank as
  // a holder on the bond, not only add a prop-book row: the float is the whole
  // supply a player can buy from, and the coupon phase pays holder rows. Without
  // this the same units could be bought over and over.
  const bankId = new ObjectId(corporationId);
  const bondNow = new Date();
  const bondBuy = positionInput.asset === "bond";
  if (bondBuy) {
    const reserved = await reservePropBondUnits(
      db,
      new ObjectId(positionInput.ref),
      bankId,
      positionInput.units,
      bondNow
    );
    if (!reserved.ok) return { ok: false, error: reserved.error };
  }

  const updated = await settlePropBookChange(db, {
    bankId,
    bankName: corp.name,
    charter,
    revision: corp.bankPropBookRevision,
    operation: "buy",
    ...(policy.advancedCharters && input.asset === "equity"
      ? { requiredCeoType: corp.ceoType }
      : {}),
    turn,
    cashDelta: -cost,
    nextBook,
    nextMark,
    ...(forexQuote
      ? {
          forexFee: propForexFeeReceipt(forexQuote, homeCurrency, charter.charteredTurn, turn),
          forexVolume: addPropForexVolume(
            corp.bankPropForexVolume ?? [],
            turn,
            forexQuote.anchorAmount
          ),
        }
      : {}),
    meta: { asset: positionInput.asset, ref: positionInput.ref, units: positionInput.units },
  });
  if (!updated.ok) {
    // The book write lost the race, so hand the reserved units back to the float.
    if (bondBuy)
      await releasePropBondUnits(
        db,
        new ObjectId(positionInput.ref),
        bankId,
        positionInput.units,
        bondNow
      );
    return { ok: false, error: "Failed to settle purchase (capital moved)" };
  }

  const position = nextBook.find(
    (p) => p.asset === positionInput.asset && p.ref === positionInput.ref
  )!;
  return {
    ok: true,
    position,
    cost,
    fee: forexQuote?.feeLocal,
    cashReserves: nextLiquid,
    propBookMarkValue: nextMark,
  };
}

/**
 * Close units of a prop position at the live mark. Credits the bank's reserves;
 * realized P&L is proceeds vs pro-rata cost basis (market is cash counterparty).
 */
export async function closePosition(
  db: Db,
  corporationId: ObjectId,
  input: OpenPositionInput
): Promise<ClosePositionResult> {
  const policy = await loadBankingPolicy(db);
  if (!policy.propTrading) {
    return { ok: false, error: "Prop trading is not enabled" };
  }
  if (!Number.isFinite(input.units) || !(input.units > 0)) {
    return { ok: false, error: "Units must be a positive number" };
  }

  if (policy.propForexFees && !(await settlePendingPropForexFee(db, corporationId)))
    return { ok: false, error: "A previous forex fee is still settling" };
  const corp = await corporationsCollection(db).findOne(
    { _id: corporationId },
    policy.propForexFees ? {} : { projection: { bankPropForexFee: 0, bankPropForexVolume: 0 } }
  );
  if (!corp) return { ok: false, error: "Corporation not found" };
  const charter = corp.bankCharter;
  if (!isPropCharter(charter)) {
    return {
      ok: false,
      error: "Only active investment or universal charters may run a prop book",
    };
  }

  const book = charter.propBook ?? [];
  const trimmedRef = typeof input.ref === "string" ? input.ref.trim() : "";
  const lookupRef =
    input.asset === "bond" && ObjectId.isValid(trimmedRef)
      ? new ObjectId(trimmedRef).toString()
      : input.asset === "forex"
        ? trimmedRef.toUpperCase()
        : input.ref;
  const idx = book.findIndex(
    (p) => p.asset === input.asset && (p.ref === lookupRef || p.ref === input.ref)
  );
  if (idx < 0) return { ok: false, error: "Position not found" };
  const held = book[idx]!;
  if (input.units > held.units + 1e-9) {
    return { ok: false, error: "Cannot close more units than held" };
  }

  const homeCurrency = charter.currency as CurrencyCode;
  let grossProceeds = await markPositionValue(
    db,
    { asset: input.asset, ref: held.ref, units: input.units },
    homeCurrency
  );
  const turn = await getCurrentTurn(db);
  let forexQuote: Awaited<ReturnType<typeof loadPropForexFeeQuote>> | undefined;
  if (input.asset === "forex" && policy.propForexFees) {
    try {
      forexQuote = await loadPropForexFeeQuote(
        db,
        corp,
        homeCurrency,
        held.ref as CurrencyCode,
        input.units,
        turn
      );
      grossProceeds = forexQuote.markLocal;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Forex quote unavailable",
      };
    }
  }
  const proceeds = grossProceeds - (forexQuote?.feeLocal ?? 0);
  if (input.minProceeds !== undefined && proceeds + 1e-9 < input.minProceeds)
    return { ok: false, error: "Cash quote changed; request a new quote" };
  const fullClose = input.units >= held.units - 1e-9;
  const fraction = fullClose ? 1 : input.units / held.units;
  const costReleased = held.costBasis * fraction;
  const realizedPnl = proceeds - costReleased;

  const nextBook = book.map((p) => ({ ...p }));
  if (fullClose) {
    nextBook.splice(idx, 1);
  } else {
    const prev = nextBook[idx]!;
    nextBook[idx] = {
      ...prev,
      units: prev.units - input.units,
      costBasis: prev.costBasis - costReleased,
      markValue: Math.max(0, (prev.markValue ?? prev.costBasis) - grossProceeds),
    };
  }

  const nextMark = sumPositionMarks(nextBook);
  const nextLiquid = Math.max(0, getCashReserves(corp.bankCharter) + proceeds);

  // Selling prop-book bonds returns the units to the issuer's public float and
  // shrinks the bank's holder row, so the sale cannot leave phantom supply off
  // the float. A failed book write puts the reservation back below.
  const bankId = new ObjectId(corporationId);
  const bondNow = new Date();
  const bondSell = input.asset === "bond";
  if (bondSell && !ObjectId.isValid(held.ref)) {
    return { ok: false, error: "Bond positions require a valid id" };
  }
  const bondId = bondSell ? new ObjectId(held.ref) : null;
  const bondUnitsToRelease = fullClose ? held.units : input.units;
  if (bondId) {
    const released = await releasePropBondUnits(db, bondId, bankId, bondUnitsToRelease, bondNow);
    if (!released.ok) return { ok: false, error: released.error };
  }

  const updated = await settlePropBookChange(db, {
    bankId,
    bankName: corp.name,
    charter,
    revision: corp.bankPropBookRevision,
    operation: "sell",
    turn,
    cashDelta: proceeds,
    nextBook,
    nextMark,
    ...(forexQuote
      ? {
          forexFee: propForexFeeReceipt(forexQuote, homeCurrency, charter.charteredTurn, turn),
          forexVolume: addPropForexVolume(
            corp.bankPropForexVolume ?? [],
            turn,
            forexQuote.anchorAmount
          ),
        }
      : {}),
    meta: { asset: input.asset, ref: held.ref, units: input.units },
  });
  if (!updated.ok) {
    if (bondId) await reservePropBondUnits(db, bondId, bankId, bondUnitsToRelease, bondNow);
    return { ok: false, error: "Failed to settle sale" };
  }

  return {
    ok: true,
    proceeds,
    fee: forexQuote?.feeLocal,
    realizedPnl,
    cashReserves: nextLiquid,
    propBookMarkValue: nextMark,
  };
}

/**
 * Proportionally shrink every position so markValue <= PROP_LEVERAGE_MULTIPLE *
 * equityBase. Sells at current marks (cash back, positions shrunk). Equity is
 * unchanged at flat marks; leverage falls with the mark side.
 */
export async function forceLiquidateToLeverageCap(
  db: Db,
  corporationId: ObjectId,
  cashReserves: number,
  charter: BankCharter,
  marked: MarkBookResult,
  revision?: number,
  bankName?: string,
  turn?: number,
  options: BalanceSheetOptions = {}
): Promise<{ cashReserves: number; charter: BankCharter; forced: boolean; stale?: boolean }> {
  const equity = computePropEquityBase(cashReserves, charter, marked.propBookMarkValue, options);
  const cap = PROP_LEVERAGE_MULTIPLE * Math.max(0, equity);
  if (!(marked.propBookMarkValue > cap + 1e-9) || marked.propBookMarkValue <= 0) {
    return {
      cashReserves,
      charter: {
        ...charter,
        propBook: marked.positions,
        propBookMarkValue: marked.propBookMarkValue,
      },
      forced: false,
    };
  }

  const bankId = new ObjectId(corporationId);
  const keepFraction = Math.max(0, Math.min(1, cap / marked.propBookMarkValue));
  const sellFraction = 1 - keepFraction;
  let cashBack = 0;
  const nextPositions: PropPosition[] = [];
  const bondReleases = new Map<string, { bondId: ObjectId; units: number }>();
  for (const p of marked.positions) {
    const mark = Math.max(0, finiteOrZero(p.markValue ?? p.costBasis));
    const keepUnits = p.units * keepFraction;
    const fullClose = keepUnits <= 1e-9;
    const soldMark = fullClose ? mark : mark * sellFraction;
    cashBack += soldMark;
    const soldUnits = fullClose ? p.units : p.units - keepUnits;
    if (p.asset === "bond" && soldUnits > 0 && ObjectId.isValid(p.ref)) {
      const bondId = new ObjectId(p.ref);
      const key = bondId.toString();
      const prev = bondReleases.get(key);
      bondReleases.set(key, { bondId, units: (prev?.units ?? 0) + soldUnits });
    }
    if (fullClose) continue;
    nextPositions.push({
      asset: p.asset,
      ref: p.ref,
      units: keepUnits,
      costBasis: p.costBasis * keepFraction,
      markValue: mark * keepFraction,
    });
  }

  const nextMark = sumPositionMarks(nextPositions);
  const nextLiquid = cashReserves + cashBack;
  const nextCharter: BankCharter = {
    ...charter,
    cashReserves: nextLiquid,
    propBook: nextPositions,
    propBookMarkValue: nextMark,
  };

  // Return liquidated bond units to publicFloat and shrink/remove the bank's
  // holder row, rolling back every release if any bond or the charter write
  // loses a concurrency guard.
  const bondNow = new Date();
  const releasedBonds: Array<{ bondId: ObjectId; units: number }> = [];
  const rollbackReleasedBonds = async () => {
    for (const released of releasedBonds) {
      await reservePropBondUnits(db, released.bondId, bankId, released.units, bondNow);
    }
  };
  for (const release of bondReleases.values()) {
    const released = await releasePropBondUnits(db, release.bondId, bankId, release.units, bondNow);
    if (!released.ok) {
      await rollbackReleasedBonds();
      return { cashReserves, charter, forced: false, stale: true };
    }
    releasedBonds.push(release);
  }

  const updated = await settlePropBookChange(db, {
    bankId,
    bankName,
    charter,
    revision,
    operation: "forced_liquidation",
    turn: turn ?? (await getCurrentTurn(db)),
    cashDelta: cashBack,
    nextBook: nextPositions,
    nextMark,
    meta: { reason: "leverage_cap" },
  });
  if (!updated.ok) {
    await rollbackReleasedBonds();
    return { cashReserves, charter, forced: false, stale: true };
  }

  return { cashReserves: nextLiquid, charter: nextCharter, forced: true };
}
