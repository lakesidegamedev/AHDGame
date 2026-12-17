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

export function compileLaneQuoteBooks(
  demandBooks: QuoteVolumes,
  supplyBooks: ReadonlyMap<string, { levels: ReadonlyMap<number, number>; sortedPrices: number[] }>
): Map<string, CompiledQuoteBook> {
  const compiled = new Map<string, CompiledQuoteBook>();
  for (const [lane, supply] of supplyBooks) {
    const demand = demandBooks.get(lane);
    const demandPrices = demand?.sortedPrices ?? [];
    const demandVolumes = Float64Array.from(demandPrices, (price) => demand!.levels.get(price)!);
    const supplyPrices = supply.sortedPrices;
    const supplyVolumes = Float64Array.from(supplyPrices, (price) => supply.levels.get(price)!);
    const nonNegativeSupply = supplyVolumes.every((units) => units >= 0);
    const scalarSupplyExact =
      supplyVolumes.every(Number.isSafeInteger) &&
      supplyVolumes.reduce((sum, units) => sum + units, 0) <= Number.MAX_SAFE_INTEGER;
    const demandAfter = new Float64Array(demandPrices.length + 1);
    const supplyBefore = new Float64Array(supplyPrices.length + 1);
    const supplyAfter = new Float64Array(supplyPrices.length + 1);
    let maxPositiveDemandPrice = 0;
    for (let i = demandPrices.length - 1; i >= 0; i--) {
      const units = demandVolumes[i];
      demandAfter[i] = demandAfter[i + 1] + units;
      if (units > 0 && demandPrices[i] > maxPositiveDemandPrice)
        maxPositiveDemandPrice = demandPrices[i];
    }
    for (let i = 0; i < supplyPrices.length; i++)
      supplyBefore[i + 1] = supplyBefore[i] + supplyVolumes[i];
    for (let i = supplyPrices.length - 1; i >= 0; i--)
      supplyAfter[i] = supplyAfter[i + 1] + supplyVolumes[i];
    const laneCandidates: number[] = [];
    const laneDemandIndices: number[] = [];
    const laneSupplyBefore: number[] = [];
    const laneSupplyTied: number[] = [];
    const laneSupplyAfter: number[] = [];
    let di = 0;
    let si = 0;
    while (di < demandPrices.length || si < supplyPrices.length) {
      const price =
        si >= supplyPrices.length ||
        (di < demandPrices.length && demandPrices[di] < supplyPrices[si])
          ? demandPrices[di]
          : supplyPrices[si];
      laneCandidates.push(price);
      laneDemandIndices.push(di);
      laneSupplyBefore.push(supplyBefore[si]);
      laneSupplyTied.push(supplyPrices[si] === price ? supplyVolumes[si] : 0);
      laneSupplyAfter.push(supplyAfter[si]);
      if (demandPrices[di] === price) di++;
      if (supplyPrices[si] === price) si++;
    }
    compiled.set(lane, {
      demandPrices,
      demandVolumes,
      demandAfter,
      maxPositiveDemandPrice,
      demandOwners: demand?.owners ?? new Map(),
      supplyPrices,
      supplyVolumes,
      nonNegativeSupply,
      scalarSupplyExact,
      supplyBefore,
      supplyAfter,
      laneCandidates,
      laneDemandIndices: Int32Array.from(laneDemandIndices),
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

function supplyIndex(book: CompiledQuoteBook, price: number): number {
  let lo = 0;
  let hi = book.supplyPrices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (book.supplyPrices[mid] < price) lo = mid + 1;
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
  floorVolumes: ReturnType<typeof lookup>;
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

export function quoteProducersOnLaneBooks(
  requests: readonly LaneQuoteRequest[],
  native: NativeBatchQuote
): Quote[] {
  const candidateOffsets = new Map<CompiledQuoteBook, number>();
  const demandOffsets = new Map<Float64Array, number>();
  const candidates: number[] = [];
  let demandSize = 0;
  const jobs: number[] = [];
  const anchors: number[] = [];
  const prepared = requests.map((request) => {
    const quote = prepareLaneQuote(request);
    if ("unitPrice" in quote) return quote;
    const { book, demandAfter, lo, hi, units, variable, fixed, ownPrice, ownUnits, flags } = quote;
    let candidate = candidateOffsets.get(book);
    if (candidate === undefined) {
      candidateOffsets.set(book, (candidate = candidates.length / 5));
      for (let i = 0; i < book.laneCandidates.length; i++) {
        candidates.push(
          book.laneCandidates[i],
          book.laneDemandIndices[i],
          book.laneSupplyBefore[i],
          book.laneSupplyTied[i],
          book.laneSupplyAfter[i]
        );
      }
    }
    let demandStart = demandOffsets.get(demandAfter);
    if (demandStart === undefined) {
      demandOffsets.set(demandAfter, (demandStart = demandSize));
      demandSize += demandAfter.length;
    }
    const anchorStart = anchors.length / 5;
    visitAnchors(quote, (...row) => anchors.push(...row));
    jobs.push(
      candidate + lo,
      candidate + hi,
      demandStart,
      anchorStart,
      anchors.length / 5,
      units,
      variable,
      fixed,
      ownPrice,
      ownUnits,
      flags
    );
    return quote;
  });
  // Copy each distinct demand curve once into the final native buffer.
  const demand = new Float64Array(demandSize);
  for (const [curve, offset] of demandOffsets) demand.set(curve, offset);
  const result = jobs.length
    ? native(
        Float64Array.from(candidates),
        demand,
        Float64Array.from(jobs),
        Float64Array.from(anchors),
        ASK_BUYER_TIE_PROFIT_SHARE
      )
    : new Float64Array(0);
  let index = 0;
  return prepared.map((quote) => {
    if ("unitPrice" in quote) return quote;
    const scores = result.subarray(index, (index += 9));
    return finishQuote(
      quote,
      scores.length === 9 && Number.isFinite(scores[2]) ? scores : undefined
    );
  });
}

function lookup(book: CompiledQuoteBook, demandAfter: Float64Array, price: number) {
  let d = 0;
  let end = book.demandPrices.length;
  while (d < end) {
    const mid = (d + end) >>> 1;
    if (book.demandPrices[mid] < price) d = mid + 1;
    else end = mid;
  }
  const s = supplyIndex(book, price);
  return [
    demandAfter[d],
    book.supplyBefore[s],
    book.supplyPrices[s] === price ? book.supplyVolumes[s] : 0,
    book.supplyAfter[s],
  ] as const;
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
  const floorVolumes = lookup(book, demandAfter, effectiveFloor);
  const floorReach = floorVolumes[0];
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
    floorVolumes,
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

function visitAnchors(scan: LaneQuoteScan, score: Score) {
  const {
    reference,
    anchor,
    minAskFloor,
    ceiling,
    effectiveFloor,
    floorVolumes,
    book,
    demandAfter,
  } = scan;
  for (const price of [reference, anchor, minAskFloor, ceiling]) {
    if (price >= effectiveFloor && price <= ceiling)
      score(price, ...(price === effectiveFloor ? floorVolumes : lookup(book, demandAfter, price)));
  }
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

function finishQuote(scan: LaneQuoteScan, scores?: Float64Array): Quote {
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
    floorVolumes,
    minAskFloor,
    breakEven,
    noSaleProfit,
  } = scan;
  const floorReach = floorVolumes[0];
  const scalarSupplyExact = book.scalarSupplyExact && Number.isSafeInteger(ownUnits);
  let bestPrice = scores?.[0] ?? 0;
  let bestSold = scores?.[1] ?? 0;
  let bestProfit = scores?.[2] ?? -Infinity;
  let runnerProfit = scores?.[3] ?? -Infinity;
  let anySold = scores?.[4] === 1;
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
        ? floorVolumes[1]
        : scalarSupplyExact
          ? floorVolumes[1] - ownUnits
          : lookup(book, demandAfter, ownPrice)[1];
    if (Number.isFinite(floorReach) && cheaper >= floorReach)
      return noSaleQuote(minAskFloor, breakEven, noSaleProfit);
  }
  if (!scalarSupplyExact && bestProfit - runnerProfit <= 1e-12 && (anySold || floorReach > 0))
    return exactLaneQuote(scan, bestPrice, "reselect");
  let tiePrice = scores?.[5] ?? bestPrice;
  let tieSold = scores?.[6] ?? bestSold;
  let tieProfit = scores?.[7] ?? bestProfit;
  if (scores && !scalarSupplyExact && scores[8] === 1)
    return exactLaneQuote(scan, bestPrice, "reselect");
  if (!scores && input.buyerTieBreak) {
    const boundary = bestProfit - Math.abs(bestProfit) * ASK_BUYER_TIE_PROFIT_SHARE;
    let tieReach = lookup(book, demandAfter, bestPrice)[0];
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
    reach = lookup(book, demandAfter, price)[0]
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
  let reach = lookup(book, demandAfter, best.unitPrice)[0];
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
