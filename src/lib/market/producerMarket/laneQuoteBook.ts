import type { QuoteVolumes } from "./productionPlan";
import { quoteProducer, nonNegative, ASK_BUYER_TIE_PROFIT_SHARE } from "./producerQuotes";
import { belowMarketAskFloor } from "./rules/belowMarketFloor";

export interface CompiledQuoteBook {
  demandPrices: number[];
  demandVolumes: Float64Array;
  demandAfter: Float64Array;
  maxPositiveDemandPrice: number;
  demandOwners: ReadonlyMap<string, ReadonlyMap<number, number>>;
  supplyPrices: number[];
  supplyVolumes: Float64Array;
  nonNegativeSupply: boolean;
  scalarSupplyExact: boolean;
  supplyBefore: Float64Array;
  supplyAfter: Float64Array;
  laneCandidates: number[];
  laneDemandIndices: Int32Array;
  laneSupplyBefore: number[];
  laneSupplyTied: number[];
  laneSupplyAfter: number[];
}

const EMPTY_DEMAND_OWNERS: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map();

export function compileLaneQuoteBooks(
  demandBooks: QuoteVolumes,
  supplyBooks: ReadonlyMap<string, { levels: ReadonlyMap<number, number>; sortedPrices: number[] }>
): Map<string, CompiledQuoteBook> {
  const compiled = new Map<string, CompiledQuoteBook>();
  for (const [lane, supply] of supplyBooks) {
    const demand = demandBooks.get(lane);
    const demandPrices = demand?.sortedPrices ?? [];
    const demandLen = demandPrices.length;
    const demandVolumes = new Float64Array(demandLen);
    if (demand) {
      const dLevels = demand.levels;
      for (let i = 0; i < demandLen; i++) demandVolumes[i] = dLevels.get(demandPrices[i])!;
    }
    const supplyPrices = supply.sortedPrices;
    const supplyLen = supplyPrices.length;
    const supplyVolumes = new Float64Array(supplyLen);
    const sLevels = supply.levels;
    let nonNegativeSupply = true;
    let allSafeInt = true;
    let totalSupply = 0;
    for (let i = 0; i < supplyLen; i++) {
      const units = sLevels.get(supplyPrices[i])!;
      supplyVolumes[i] = units;
      if (units < 0) nonNegativeSupply = false;
      if (!Number.isSafeInteger(units)) allSafeInt = false;
      totalSupply += units;
    }
    const scalarSupplyExact = allSafeInt && totalSupply <= Number.MAX_SAFE_INTEGER;
    const demandAfter = new Float64Array(demandLen + 1);
    const supplyBefore = new Float64Array(supplyLen + 1);
    const supplyAfter = new Float64Array(supplyLen + 1);
    let maxPositiveDemandPrice = 0;
    for (let i = demandLen - 1; i >= 0; i--) {
      const units = demandVolumes[i];
      demandAfter[i] = demandAfter[i + 1] + units;
      if (units > 0 && demandPrices[i] > maxPositiveDemandPrice)
        maxPositiveDemandPrice = demandPrices[i];
    }
    for (let i = 0; i < supplyLen; i++) supplyBefore[i + 1] = supplyBefore[i] + supplyVolumes[i];
    for (let i = supplyLen - 1; i >= 0; i--) supplyAfter[i] = supplyAfter[i + 1] + supplyVolumes[i];
    const maxCand = demandLen + supplyLen;
    const laneCandidates = new Array<number>(maxCand);
    const laneDemandIndicesRaw = new Int32Array(maxCand);
    const laneSupplyBefore = new Array<number>(maxCand);
    const laneSupplyTied = new Array<number>(maxCand);
    const laneSupplyAfter = new Array<number>(maxCand);
    let candCount = 0;
    let di = 0;
    let si = 0;
    while (di < demandLen || si < supplyLen) {
      const price =
        si >= supplyLen || (di < demandLen && demandPrices[di] < supplyPrices[si])
          ? demandPrices[di]
          : supplyPrices[si];
      laneCandidates[candCount] = price;
      laneDemandIndicesRaw[candCount] = di;
      laneSupplyBefore[candCount] = supplyBefore[si];
      laneSupplyTied[candCount] = supplyPrices[si] === price ? supplyVolumes[si] : 0;
      laneSupplyAfter[candCount] = supplyAfter[si];
      candCount++;
      if (demandPrices[di] === price) di++;
      if (supplyPrices[si] === price) si++;
    }
    laneCandidates.length = candCount;
    laneSupplyBefore.length = candCount;
    laneSupplyTied.length = candCount;
    laneSupplyAfter.length = candCount;
    compiled.set(lane, {
      demandPrices,
      demandVolumes,
      demandAfter,
      maxPositiveDemandPrice,
      demandOwners: demand?.owners ?? EMPTY_DEMAND_OWNERS,
      supplyPrices,
      supplyVolumes,
      nonNegativeSupply,
      scalarSupplyExact,
      supplyBefore,
      supplyAfter,
      laneCandidates,
      laneDemandIndices: laneDemandIndicesRaw.subarray(0, candCount),
      laneSupplyBefore,
      laneSupplyTied,
      laneSupplyAfter,
    });
  }
  return compiled;
}

type LaneDemand = Pick<CompiledQuoteBook, "demandAfter" | "maxPositiveDemandPrice">;

const demandExceptByBook = new WeakMap<CompiledQuoteBook, Map<string, LaneDemand>>();

// A seller usually bids at only a few prices. Subtract those bids from a
// private copy before accumulating in the same descending price order.
export function fillDemandExcept(
  book: CompiledQuoteBook,
  ownDemand: ReadonlyMap<number, number>,
  demandAfter: Float64Array
): number {
  const prices = book.demandPrices;
  demandAfter.set(book.demandVolumes);
  demandAfter[prices.length] = 0;
  for (const [price, units] of ownDemand) {
    let lo = 0;
    let hi = prices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (prices[mid] < price) lo = mid + 1;
      else hi = mid;
    }
    if (prices[lo] === price) demandAfter[lo] -= units;
  }
  let highest = 0;
  for (let i = prices.length - 1; i >= 0; i--) {
    const units = Math.max(0, demandAfter[i]);
    demandAfter[i] = demandAfter[i + 1] + units;
    if (units > 0 && prices[i] > highest) highest = prices[i];
  }
  return highest;
}

export function laneDemandExcept(book: CompiledQuoteBook, sellerAccountId: string): LaneDemand {
  const ownDemand = book.demandOwners.get(sellerAccountId);
  if (!ownDemand?.size) return book;
  let bySeller = demandExceptByBook.get(book);
  if (!bySeller) demandExceptByBook.set(book, (bySeller = new Map()));
  let result = bySeller.get(sellerAccountId);
  if (!result) {
    const demandAfter = new Float64Array(book.demandPrices.length + 1);
    const maxPositiveDemandPrice = fillDemandExcept(book, ownDemand, demandAfter);
    result = { demandAfter, maxPositiveDemandPrice };
    bySeller.set(sellerAccountId, result);
  }
  return result;
}

export function highestLaneBidExcept(book: CompiledQuoteBook, sellerAccountId: string): number {
  const cached = demandExceptByBook.get(book)?.get(sellerAccountId);
  if (cached) return cached.maxPositiveDemandPrice;
  const ownDemand = book.demandOwners.get(sellerAccountId);
  if (!ownDemand?.size) return book.maxPositiveDemandPrice;
  for (let i = book.demandPrices.length - 1; i >= 0; i--) {
    const price = book.demandPrices[i];
    if (price > 0 && book.demandVolumes[i] - (ownDemand.get(price) ?? 0) > 0) return price;
  }
  return 0;
}

function demandIndex(book: CompiledQuoteBook, price: number): number {
  let lo = 0;
  let hi = book.demandPrices.length;
  const prices = book.demandPrices;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prices[mid] < price) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function supplyIndex(book: CompiledQuoteBook, price: number): number {
  let lo = 0;
  let hi = book.supplyPrices.length;
  const prices = book.supplyPrices;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prices[mid] < price) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

let excludedBefore = new Float64Array(0);
let excludedAfter = new Float64Array(0);

type Quote = ReturnType<typeof quoteProducer>;
type LaneQuoteRequest = {
  input: Parameters<typeof quoteProducer>[0];
  book: CompiledQuoteBook | undefined;
  sellerAccountId: string;
  ownPrice: number;
  ownUnits: number;
  exact: () => Quote;
};
type Score = (price: number, reach: number, cheaper: number, tied: number, above: number) => void;

// Both the native batch and the single-seller path read the same scan.
// Keep the per-seller values here so all sellers can share the scoring code.
type LaneQuoteScan = {
  book: CompiledQuoteBook;
  demandAfter: Float64Array;
  lo: number;
  hi: number;
  units: number;
  variable: number;
  fixed: number;
  ownPrice: number;
  ownUnits: number;
  flags: number;
  input: LaneQuoteRequest["input"];
  floorReach: number;
  floorBefore: number;
  floorTied: number;
  floorAfter: number;
  reference: number;
  anchor: number;
  minAskFloor: number;
  ceiling: number;
  effectiveFloor: number;
  breakEven: number | null;
  canResolveZeroSales: boolean;
  noSaleProfit: number;
};

type NativeBatchQuote = (
  candidates: Float64Array,
  demand: Float64Array,
  jobs: Float64Array,
  anchors: Float64Array,
  buyerTieShare: number
) => Float64Array;

export function quoteProducerOnLaneBook(
  input: LaneQuoteRequest["input"],
  book: LaneQuoteRequest["book"],
  sellerAccountId: string,
  ownPrice: number,
  ownUnits: number,
  exact: () => Quote
): Quote {
  const quote = prepareLaneQuote({ input, book, sellerAccountId, ownPrice, ownUnits, exact });
  return "unitPrice" in quote ? quote : finishQuote(quote);
}

function pushAnchor(
  scan: LaneQuoteScan,
  price: number,
  anchors: Float64Array,
  pos: number
): number {
  if (price < scan.effectiveFloor || price > scan.ceiling) return pos;
  anchors[pos] = price;
  if (price === scan.effectiveFloor) {
    anchors[pos + 1] = scan.floorReach;
    anchors[pos + 2] = scan.floorBefore;
    anchors[pos + 3] = scan.floorTied;
    anchors[pos + 4] = scan.floorAfter;
  } else {
    const { book, demandAfter } = scan;
    const d = demandIndex(book, price);
    const s = supplyIndex(book, price);
    anchors[pos + 1] = demandAfter[d];
    anchors[pos + 2] = book.supplyBefore[s];
    anchors[pos + 3] = book.supplyPrices[s] === price ? book.supplyVolumes[s] : 0;
    anchors[pos + 4] = book.supplyAfter[s];
  }
  return pos + 5;
}

export function quoteProducersOnLaneBooks(
  requests: readonly LaneQuoteRequest[],
  native: NativeBatchQuote
): Quote[] {
  const n = requests.length;
  const candidateOffsets = new Map<CompiledQuoteBook, number>();
  const demandOffsets = new Map<Float64Array, number>();
  let candidatesBuf = new Float64Array(4096);
  let candLen = 0;
  let demandSize = 0;
  const jobsBuf = new Float64Array(n * 11);
  let jobsLen = 0;
  const anchorsBuf = new Float64Array(n * 20);
  let anchorsLen = 0;
  const prepared = new Array<Quote | LaneQuoteScan>(n);
  for (let r = 0; r < n; r++) {
    const quote = prepareLaneQuote(requests[r]);
    prepared[r] = quote;
    if ("unitPrice" in quote) continue;
    const { book, demandAfter, lo, hi, units, variable, fixed, ownPrice, ownUnits, flags } = quote;
    let candidate = candidateOffsets.get(book);
    if (candidate === undefined) {
      const cLen = book.laneCandidates.length;
      const needed = candLen + cLen * 5;
      if (needed > candidatesBuf.length) {
        let nextCap = candidatesBuf.length * 2;
        while (nextCap < needed) nextCap *= 2;
        const nextBuf = new Float64Array(nextCap);
        nextBuf.set(candidatesBuf.subarray(0, candLen));
        candidatesBuf = nextBuf;
      }
      candidate = candLen / 5;
      candidateOffsets.set(book, candidate);
      const lc = book.laneCandidates;
      const ldi = book.laneDemandIndices;
      const lsb = book.laneSupplyBefore;
      const lst = book.laneSupplyTied;
      const lsa = book.laneSupplyAfter;
      for (let i = 0; i < cLen; i++) {
        candidatesBuf[candLen] = lc[i];
        candidatesBuf[candLen + 1] = ldi[i];
        candidatesBuf[candLen + 2] = lsb[i];
        candidatesBuf[candLen + 3] = lst[i];
        candidatesBuf[candLen + 4] = lsa[i];
        candLen += 5;
      }
    }
    let demandStart = demandOffsets.get(demandAfter);
    if (demandStart === undefined) {
      demandOffsets.set(demandAfter, (demandStart = demandSize));
      demandSize += demandAfter.length;
    }
    const anchorStart = anchorsLen / 5;
    anchorsLen = pushAnchor(quote, quote.reference, anchorsBuf, anchorsLen);
    anchorsLen = pushAnchor(quote, quote.anchor, anchorsBuf, anchorsLen);
    anchorsLen = pushAnchor(quote, quote.minAskFloor, anchorsBuf, anchorsLen);
    anchorsLen = pushAnchor(quote, quote.ceiling, anchorsBuf, anchorsLen);
    jobsBuf[jobsLen] = candidate + lo;
    jobsBuf[jobsLen + 1] = candidate + hi;
    jobsBuf[jobsLen + 2] = demandStart;
    jobsBuf[jobsLen + 3] = anchorStart;
    jobsBuf[jobsLen + 4] = anchorsLen / 5;
    jobsBuf[jobsLen + 5] = units;
    jobsBuf[jobsLen + 6] = variable;
    jobsBuf[jobsLen + 7] = fixed;
    jobsBuf[jobsLen + 8] = ownPrice;
    jobsBuf[jobsLen + 9] = ownUnits;
    jobsBuf[jobsLen + 10] = flags;
    jobsLen += 11;
  }
  // Copy each distinct demand curve once into the final native buffer.
  const demand = new Float64Array(demandSize);
  for (const [curve, offset] of demandOffsets) demand.set(curve, offset);
  const result = jobsLen
    ? native(
        candidatesBuf.subarray(0, candLen),
        demand,
        jobsBuf.subarray(0, jobsLen),
        anchorsBuf.subarray(0, anchorsLen),
        ASK_BUYER_TIE_PROFIT_SHARE
      )
    : new Float64Array(0);
  let index = 0;
  const out = new Array<Quote>(n);
  for (let r = 0; r < n; r++) {
    const quote = prepared[r];
    if ("unitPrice" in quote) {
      out[r] = quote;
    } else {
      const hasScore = index + 9 <= result.length && Number.isFinite(result[index + 2]);
      out[r] = finishQuote(quote, hasScore ? result : undefined, index);
      index += 9;
    }
  }
  return out;
}

function noSaleQuote(minAskFloor: number, breakEven: number | null, noSaleProfit: number): Quote {
  return {
    unitPrice: minAskFloor,
    breakEvenUnitPrice: breakEven,
    expectedSoldUnits: 0,
    expectedProfit: noSaleProfit,
  };
}

function soldAt(units: number, reach: number, before: number, competition: number) {
  const denominator = units + competition;
  return denominator > 0 ? Math.min(units, (Math.max(0, reach - before) * units) / denominator) : 0;
}

function profitAt(units: number, variable: number, fixed: number, price: number, sold: number) {
  return sold * price - variable * units - fixed;
}

function supplyWithoutOwn(
  book: CompiledQuoteBook,
  ownPrice: number,
  ownUnits: number,
  index: number
) {
  return Math.max(
    0,
    book.supplyVolumes[index] - (book.supplyPrices[index] === ownPrice ? ownUnits : 0)
  );
}

function prepareLaneQuote({
  input,
  book,
  sellerAccountId,
  ownPrice,
  ownUnits,
  exact,
}: LaneQuoteRequest): Quote | LaneQuoteScan {
  if (!book || input.policy.kind !== "automatic" || input.autoAsk) return exact();
  const reference = nonNegative(input.referenceUnitPrice, "reference price");
  const variable = nonNegative(input.variableUnitCost, "variable unit cost");
  const fixed = nonNegative(input.fixedCost, "fixed cost");
  const units = nonNegative(input.offeredUnits, "offered units");
  const breakEven = units > 0 ? variable + fixed / units : null;
  const markup = input.policy.targetMarkup;
  if (!Number.isFinite(markup) || markup < -1) return exact();
  const clearing = input.clearingUnitPrice;
  const market =
    clearing != null && Number.isFinite(clearing) && clearing > 0 ? clearing : reference;
  const postureAnchor = input.postureAnchorUnitPrice;
  const anchor =
    markup !== 0 && postureAnchor != null && Number.isFinite(postureAnchor) && postureAnchor > 0
      ? postureAnchor
      : market;
  const undercut = anchor * (input.soldNothingLastTurn ? Math.min(1, 1 + markup) : 1 + markup);
  const postureFloor = belowMarketAskFloor({
    markup,
    marketUnitPrice: anchor,
    unitCost: breakEven,
  });
  const floorCost =
    input.costFloorUnitCost != null
      ? nonNegative(input.costFloorUnitCost, "cost floor unit cost")
      : variable;
  const costFloor =
    markup >= 0 &&
    reference > 0 &&
    !input.soldNothingLastTurn &&
    !input.lowSellThroughLastTurn &&
    Number.isFinite(floorCost) &&
    floorCost > 0
      ? Math.min(floorCost, reference * 3)
      : 0;
  const minAskFloor = Math.max(postureFloor, costFloor);
  const ceiling = Math.max(undercut, minAskFloor);
  const positiveFloorOnly = minAskFloor === 0 && ceiling > 0;
  const effectiveFloor = positiveFloorOnly ? Number.MIN_VALUE : minAskFloor;
  const noSaleProfit = 0 - variable * units - fixed;
  if (units === 0)
    return {
      unitPrice: ceiling,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: 0,
      expectedProfit: noSaleProfit,
    };
  const candidates = book.laneCandidates;
  const { demandAfter } = laneDemandExcept(book, sellerAccountId);
  const fd = demandIndex(book, effectiveFloor);
  const fs = supplyIndex(book, effectiveFloor);
  const floorReach = demandAfter[fd];
  const floorBefore = book.supplyBefore[fs];
  const floorTied = book.supplyPrices[fs] === effectiveFloor ? book.supplyVolumes[fs] : 0;
  const floorAfter = book.supplyAfter[fs];
  if (positiveFloorOnly && floorReach === 0)
    return {
      unitPrice: ceiling,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: 0,
      expectedProfit: noSaleProfit,
    };
  const canResolveZeroSales =
    input.priceOnly === true &&
    Number.isFinite(ceiling) &&
    Number.isFinite(noSaleProfit) &&
    !(minAskFloor === 0 && (Object.is(reference, -0) || Object.is(candidates[0], -0)));
  // Reach cannot increase above the floor, so zero sales favor the floor on both tie-breaks.
  if (canResolveZeroSales && floorReach === 0)
    return noSaleQuote(minAskFloor, breakEven, noSaleProfit);
  let lo = 0;
  let hi = candidates.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candidates[mid] < effectiveFloor) lo = mid + 1;
    else hi = mid;
  }
  let bound = lo;
  hi = candidates.length;
  while (bound < hi) {
    const mid = (bound + hi) >>> 1;
    if (candidates[mid] <= ceiling) bound = mid + 1;
    else hi = mid;
  }
  hi = bound;
  if (
    !Number.isFinite(ceiling) ||
    !Number.isFinite(floorReach) ||
    !Number.isFinite(noSaleProfit) ||
    !Number.isFinite(units * floorReach) ||
    !Number.isFinite(units * ceiling) ||
    !Number.isFinite(book.supplyBefore[book.supplyPrices.length])
  )
    return exact();
  return {
    book,
    demandAfter,
    lo,
    hi,
    units,
    variable,
    fixed,
    ownPrice,
    ownUnits,
    flags: Number(!!input.competitorsMatch) | (Number(!!input.buyerTieBreak) << 1),
    input,
    floorReach,
    floorBefore,
    floorTied,
    floorAfter,
    reference,
    anchor,
    minAskFloor,
    ceiling,
    effectiveFloor,
    breakEven,
    canResolveZeroSales,
    noSaleProfit,
  };
}

function visitAnchorPrice(scan: LaneQuoteScan, price: number, score: Score) {
  if (price < scan.effectiveFloor || price > scan.ceiling) return;
  if (price === scan.effectiveFloor) {
    score(price, scan.floorReach, scan.floorBefore, scan.floorTied, scan.floorAfter);
    return;
  }
  const { book, demandAfter } = scan;
  const d = demandIndex(book, price);
  const s = supplyIndex(book, price);
  score(
    price,
    demandAfter[d],
    book.supplyBefore[s],
    book.supplyPrices[s] === price ? book.supplyVolumes[s] : 0,
    book.supplyAfter[s]
  );
}

function visitAnchors(scan: LaneQuoteScan, score: Score) {
  visitAnchorPrice(scan, scan.reference, score);
  visitAnchorPrice(scan, scan.anchor, score);
  visitAnchorPrice(scan, scan.minAskFloor, score);
  visitAnchorPrice(scan, scan.ceiling, score);
}

function visitCandidates(scan: LaneQuoteScan, score: Score) {
  const { book, demandAfter, lo, hi } = scan;
  const candidates = book.laneCandidates;
  for (let i = lo; i < hi; i++)
    score(
      candidates[i],
      demandAfter[book.laneDemandIndices[i]],
      book.laneSupplyBefore[i],
      book.laneSupplyTied[i],
      book.laneSupplyAfter[i]
    );
  visitAnchors(scan, score);
}

function approximateSold(
  scan: LaneQuoteScan,
  price: number,
  reach: number,
  cheaper: number,
  tied: number,
  above: number
) {
  const { units, ownPrice, ownUnits, input } = scan;
  return soldAt(
    units,
    reach,
    cheaper - (ownPrice < price ? ownUnits : 0),
    input.competitorsMatch
      ? above - (ownPrice >= price ? ownUnits : 0)
      : tied - (ownPrice === price ? ownUnits : 0)
  );
}

function finishQuote(scan: LaneQuoteScan, scores?: Float64Array, scoreOffset = 0): Quote {
  const {
    input,
    book,
    demandAfter,
    units,
    variable,
    fixed,
    ownPrice,
    ownUnits,
    canResolveZeroSales,
    floorReach,
    floorBefore,
    minAskFloor,
    breakEven,
    noSaleProfit,
  } = scan;
  const scalarSupplyExact = book.scalarSupplyExact && Number.isSafeInteger(ownUnits);
  let bestPrice = scores ? scores[scoreOffset] : 0;
  let bestSold = scores ? scores[scoreOffset + 1] : 0;
  let bestProfit = scores ? scores[scoreOffset + 2] : -Infinity;
  let runnerProfit = scores ? scores[scoreOffset + 3] : -Infinity;
  let anySold = scores ? scores[scoreOffset + 4] === 1 : false;
  if (!scores)
    visitCandidates(scan, (price, reach, cheaper, tied, above) => {
      const sold = approximateSold(scan, price, reach, cheaper, tied, above);
      if (sold > 0) anySold = true;
      const profit = profitAt(units, variable, fixed, price, sold);
      if (profit > bestProfit || (profit === bestProfit && price < bestPrice)) {
        if (bestPrice !== price) runnerProfit = Math.max(runnerProfit, bestProfit);
        bestProfit = profit;
        bestPrice = price;
        bestSold = sold;
      } else if (price !== bestPrice) {
        runnerProfit = Math.max(runnerProfit, profit);
      }
    });
  if (canResolveZeroSales && !anySold && bestPrice === minAskFloor) {
    // The prefix before our own level is unchanged by exclusion and bounds exact supply below.
    const cheaper =
      ownPrice >= minAskFloor
        ? floorBefore
        : scalarSupplyExact
          ? floorBefore - ownUnits
          : book.supplyBefore[supplyIndex(book, ownPrice)];
    if (Number.isFinite(floorReach) && cheaper >= floorReach)
      return noSaleQuote(minAskFloor, breakEven, noSaleProfit);
  }
  if (!scalarSupplyExact && bestProfit - runnerProfit <= 1e-12 && (anySold || floorReach > 0))
    return exactLaneQuote(scan, bestPrice, "reselect");
  let tiePrice = scores ? scores[scoreOffset + 5] : bestPrice;
  let tieSold = scores ? scores[scoreOffset + 6] : bestSold;
  let tieProfit = scores ? scores[scoreOffset + 7] : bestProfit;
  if (scores && !scalarSupplyExact && scores[scoreOffset + 8] === 1)
    return exactLaneQuote(scan, bestPrice, "reselect");
  if (!scores && input.buyerTieBreak) {
    const boundary = bestProfit - Math.abs(bestProfit) * ASK_BUYER_TIE_PROFIT_SHARE;
    let tieReach = demandAfter[demandIndex(book, bestPrice)];
    let nearBoundary = false;
    visitCandidates(scan, (price, reach, cheaper, tied, above) => {
      const sold = approximateSold(scan, price, reach, cheaper, tied, above);
      const profit = profitAt(units, variable, fixed, price, sold);
      if (Math.abs(profit - boundary) <= 1e-12) nearBoundary = true;
      if (
        profit >= boundary &&
        (reach > tieReach ||
          (reach === tieReach &&
            (profit > tieProfit || (profit === tieProfit && price < tiePrice))))
      ) {
        tieReach = reach;
        tieProfit = profit;
        tiePrice = price;
        tieSold = sold;
      }
    });
    if (!scalarSupplyExact && nearBoundary) return exactLaneQuote(scan, bestPrice, "reselect");
  }
  return input.priceOnly === true || scalarSupplyExact
    ? {
        unitPrice: tiePrice,
        breakEvenUnitPrice: breakEven,
        expectedSoldUnits: tieSold,
        expectedProfit: tieProfit,
      }
    : exactLaneQuote(scan, tiePrice, "estimate");
}

// Only build the exact supply scan for close decisions or a caller that
// needs the exact sales figures at the selected price.
function exactLaneQuote(
  scan: LaneQuoteScan,
  bestPrice: number,
  mode: "reselect" | "estimate"
): Quote {
  const { input, book, demandAfter, units, variable, fixed, ownPrice, ownUnits, breakEven } = scan;
  let ownIndex: number | undefined;
  let prefixEnd = 0;
  let suffixStart = 0;
  const exactAt = (
    price: number,
    reach = demandAfter[demandIndex(book, price)]
  ): ReturnType<typeof quoteProducer> => {
    const length = book.supplyPrices.length;
    if (ownIndex === undefined) {
      ownIndex = supplyIndex(book, ownPrice);
      if (excludedBefore.length <= length) {
        const capacity = Math.max(length + 1, excludedBefore.length * 2);
        excludedBefore = new Float64Array(capacity);
        excludedAfter = new Float64Array(capacity);
      }
      // Sums before the adjustment retain their original floating-point order.
      prefixEnd = book.nonNegativeSupply ? ownIndex : 0;
      suffixStart =
        book.nonNegativeSupply && book.supplyPrices[ownIndex] === ownPrice ? ownIndex + 1 : length;
      excludedBefore[prefixEnd] = book.supplyBefore[prefixEnd];
      excludedAfter[suffixStart] = book.supplyAfter[suffixStart];
    }
    const index = supplyIndex(book, price);
    for (; prefixEnd < index; prefixEnd++)
      excludedBefore[prefixEnd + 1] =
        excludedBefore[prefixEnd] + supplyWithoutOwn(book, ownPrice, ownUnits, prefixEnd);
    const before =
      book.nonNegativeSupply && index <= ownIndex
        ? book.supplyBefore[index]
        : excludedBefore[index];
    let competition =
      book.supplyPrices[index] === price ? supplyWithoutOwn(book, ownPrice, ownUnits, index) : 0;
    if (input.competitorsMatch) {
      for (; suffixStart > index; suffixStart--)
        excludedAfter[suffixStart - 1] =
          excludedAfter[suffixStart] + supplyWithoutOwn(book, ownPrice, ownUnits, suffixStart - 1);
      competition =
        book.nonNegativeSupply && index > ownIndex ? book.supplyAfter[index] : excludedAfter[index];
    }
    const sold = soldAt(units, reach, before, competition);
    return {
      unitPrice: price,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: sold,
      expectedProfit: profitAt(units, variable, fixed, price, sold),
    };
  };
  if (mode === "estimate") return exactAt(bestPrice);
  const original = exactAt(bestPrice);
  let best = original;
  // Bound the error from summing and then subtracting our offer. A candidate
  // whose upper bound cannot reach the cutoff needs no exact estimate.
  const error =
    book.supplyBefore[book.supplyPrices.length] *
    Number.EPSILON *
    (4 * book.supplyPrices.length + 8);
  const score = (
    minimum: () => number,
    consider: (quote: typeof best, reach: number) => void,
    minimumReach?: () => number
  ) =>
    visitCandidates(scan, (price, reach, cheaper, tied, above) => {
      if (minimumReach && reach < minimumReach()) return;
      if (price === bestPrice) {
        consider(original, reach);
        return;
      }
      const before = ownPrice < price ? Math.max(0, cheaper - ownUnits - error) : cheaper;
      const competition = input.competitorsMatch
        ? ownPrice >= price
          ? Math.max(0, above - ownUnits - error)
          : above
        : Math.max(0, tied - (ownPrice === price ? ownUnits : 0));
      if (
        profitAt(units, variable, fixed, price, soldAt(units, reach, before, competition)) >=
        minimum()
      )
        consider(exactAt(price, reach), reach);
    });
  const higherProfit = (a: typeof best, b: typeof best) =>
    a.expectedProfit > b.expectedProfit ||
    (a.expectedProfit === b.expectedProfit && a.unitPrice < b.unitPrice);
  score(
    () => best.expectedProfit,
    (quote) => {
      if (higherProfit(quote, best)) best = quote;
    }
  );
  if (!input.buyerTieBreak) return best;
  const boundary = best.expectedProfit - Math.abs(best.expectedProfit) * ASK_BUYER_TIE_PROFIT_SHARE;
  let reach = demandAfter[demandIndex(book, best.unitPrice)];
  score(
    () => boundary,
    (quote, candidateReach) => {
      if (
        quote.expectedProfit >= boundary &&
        (candidateReach > reach || (candidateReach === reach && higherProfit(quote, best)))
      ) {
        best = quote;
        reach = candidateReach;
      }
    },
    () => reach
  );
  return best;
}
