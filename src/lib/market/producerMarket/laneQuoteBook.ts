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

export function laneDemandExcept(book: CompiledQuoteBook, sellerAccountId: string): LaneDemand {
  const ownDemand = book.demandOwners.get(sellerAccountId);
  if (!ownDemand?.size) return book;
  let bySeller = demandExceptByBook.get(book);
  if (!bySeller) demandExceptByBook.set(book, (bySeller = new Map()));
  let result = bySeller.get(sellerAccountId);
  if (!result) {
    const demandAfter = new Float64Array(book.demandPrices.length + 1);
    let maxPositiveDemandPrice = 0;
    for (let i = book.demandPrices.length - 1; i >= 0; i--) {
      const price = book.demandPrices[i];
      const units = Math.max(0, book.demandVolumes[i] - (ownDemand.get(price) ?? 0));
      demandAfter[i] = demandAfter[i + 1] + units;
      if (units > 0 && price > maxPositiveDemandPrice) maxPositiveDemandPrice = price;
    }
    result = { demandAfter, maxPositiveDemandPrice };
    bySeller.set(sellerAccountId, result);
  }
  return result;
}

export function quoteProducerOnLaneBook(
  input: Parameters<typeof quoteProducer>[0],
  book: CompiledQuoteBook | undefined,
  sellerAccountId: string,
  ownPrice: number,
  ownUnits: number,
  exact: () => ReturnType<typeof quoteProducer>
): ReturnType<typeof quoteProducer> {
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
  const costFloor =
    markup >= 0 &&
    reference > 0 &&
    !input.soldNothingLastTurn &&
    Number.isFinite(variable) &&
    variable > 0
      ? Math.min(variable, reference * 3)
      : 0;
  const minAskFloor = Math.max(postureFloor, costFloor);
  const ceiling = Math.max(undercut, minAskFloor);
  const candidates = book.laneCandidates;
  const { demandAfter } = laneDemandExcept(book, sellerAccountId);
  const lookup = (price: number) => {
    let d = 0;
    let end = book.demandPrices.length;
    while (d < end) {
      const mid = (d + end) >>> 1;
      if (book.demandPrices[mid] < price) d = mid + 1;
      else end = mid;
    }
    let s = 0;
    end = book.supplyPrices.length;
    while (s < end) {
      const mid = (s + end) >>> 1;
      if (book.supplyPrices[mid] < price) s = mid + 1;
      else end = mid;
    }
    return [
      demandAfter[d],
      book.supplyBefore[s],
      book.supplyPrices[s] === price ? book.supplyVolumes[s] : 0,
      book.supplyAfter[s],
    ] as const;
  };
  const floorVolumes = lookup(minAskFloor);
  const floorReach = floorVolumes[0];
  const noSaleProfit = 0 - variable * units - fixed;
  const canResolveZeroSales =
    input.priceOnly === true &&
    Number.isFinite(ceiling) &&
    Number.isFinite(noSaleProfit) &&
    !(minAskFloor === 0 && (Object.is(reference, -0) || Object.is(candidates[0], -0)));
  const noSaleQuote = () => ({
    unitPrice: minAskFloor,
    breakEvenUnitPrice: breakEven,
    expectedSoldUnits: 0,
    expectedProfit: noSaleProfit,
  });
  // Reach cannot increase above the floor, so zero sales favor the floor on both tie-breaks.
  if (canResolveZeroSales && (floorReach === 0 || (units === 0 && Number.isFinite(floorReach))))
    return noSaleQuote();
  let lo = 0;
  let hi = candidates.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candidates[mid] < minAskFloor) lo = mid + 1;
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
  let bestPrice = 0;
  let bestSold = 0;
  let anySold = false;
  let bestProfit = -Infinity;
  let runnerProfit = -Infinity;
  const score = (
    price: number,
    reach: number,
    cheaper: number,
    tied: number,
    atOrAbove: number
  ) => {
    if (price < minAskFloor || price > ceiling) return;
    const otherBefore = cheaper - (ownPrice < price ? ownUnits : 0);
    const otherTied = tied - (ownPrice === price ? ownUnits : 0);
    const otherAfter = atOrAbove - (ownPrice >= price ? ownUnits : 0);
    const denominator = units + (input.competitorsMatch ? otherAfter : otherTied);
    const sold =
      denominator > 0
        ? Math.min(units, (Math.max(0, reach - otherBefore) * units) / denominator)
        : 0;
    if (sold > 0) anySold = true;
    const profit = sold * price - variable * units - fixed;
    if (profit > bestProfit || (profit === bestProfit && price < bestPrice)) {
      if (bestPrice !== price) runnerProfit = Math.max(runnerProfit, bestProfit);
      bestProfit = profit;
      bestPrice = price;
      bestSold = sold;
    } else if (price !== bestPrice) {
      runnerProfit = Math.max(runnerProfit, profit);
    }
  };
  for (let i = lo; i < hi; i++)
    score(
      candidates[i],
      demandAfter[book.laneDemandIndices[i]],
      book.laneSupplyBefore[i],
      book.laneSupplyTied[i],
      book.laneSupplyAfter[i]
    );
  const endpoints = [reference, anchor, minAskFloor, ceiling];
  for (const price of endpoints) {
    const [reach, cheaper, tied, atOrAbove] = price === minAskFloor ? floorVolumes : lookup(price);
    score(price, reach, cheaper, tied, atOrAbove);
  }
  const scalarSupplyExact = book.scalarSupplyExact && Number.isSafeInteger(ownUnits);
  if (canResolveZeroSales && !anySold && bestPrice === minAskFloor) {
    // The prefix before our own level is unchanged by exclusion and bounds exact supply below.
    const cheaper =
      ownPrice >= minAskFloor
        ? floorVolumes[1]
        : scalarSupplyExact
          ? floorVolumes[1] - ownUnits
          : lookup(ownPrice)[1];
    if (Number.isFinite(floorReach) && cheaper >= floorReach) return noSaleQuote();
  }
  if (bestProfit - runnerProfit <= 1e-12 && (anySold || floorReach > 0)) return exact();
  let excludedSupply: { before: number[]; after: number[] } | undefined;
  const supplyExcept = () => {
    if (excludedSupply) return excludedSupply;
    const excludedBefore = new Array<number>(book.supplyPrices.length + 1).fill(0);
    const excludedAfter = new Array<number>(book.supplyPrices.length + 1).fill(0);
    for (let i = 0; i < book.supplyPrices.length; i++) {
      const current = book.supplyPrices[i];
      const volume = Math.max(0, book.supplyVolumes[i] - (current === ownPrice ? ownUnits : 0));
      excludedBefore[i + 1] = excludedBefore[i] + volume;
    }
    for (let i = book.supplyPrices.length - 1; i >= 0; i--) {
      const current = book.supplyPrices[i];
      excludedAfter[i] =
        excludedAfter[i + 1] +
        Math.max(0, book.supplyVolumes[i] - (current === ownPrice ? ownUnits : 0));
    }
    excludedSupply = { before: excludedBefore, after: excludedAfter };
    return excludedSupply;
  };
  const exactAt = (price: number): ReturnType<typeof quoteProducer> => {
    const excluded = supplyExcept();
    let lo = 0;
    let hi = book.supplyPrices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (book.supplyPrices[mid] < price) lo = mid + 1;
      else hi = mid;
    }
    const before = excluded.before[lo];
    const after = excluded.after[lo];
    const tied =
      book.supplyPrices[lo] === price
        ? Math.max(0, book.supplyVolumes[lo] - (ownPrice === price ? ownUnits : 0))
        : 0;
    const reach = lookup(price)[0];
    const denominator = units + (input.competitorsMatch ? after : tied);
    const sold =
      denominator > 0 ? Math.min(units, (Math.max(0, reach - before) * units) / denominator) : 0;
    return {
      unitPrice: price,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: sold,
      expectedProfit: sold * price - variable * units - fixed,
    };
  };
  if (!input.buyerTieBreak)
    return input.priceOnly === true || scalarSupplyExact
      ? {
          unitPrice: bestPrice,
          breakEvenUnitPrice: breakEven,
          expectedSoldUnits: bestSold,
          expectedProfit: bestProfit,
        }
      : exactAt(bestPrice);
  const boundary = bestProfit - Math.abs(bestProfit) * ASK_BUYER_TIE_PROFIT_SHARE;
  let tiePrice = bestPrice;
  let tieSold = bestSold;
  let tieProfit = bestProfit;
  let tieReach = lookup(bestPrice)[0];
  let nearBoundary = false;
  const tieScore = (
    price: number,
    reach: number,
    cheaper: number,
    tied: number,
    atOrAbove: number
  ) => {
    if (price < minAskFloor || price > ceiling) return;
    const otherBefore = cheaper - (ownPrice < price ? ownUnits : 0);
    const otherTied = tied - (ownPrice === price ? ownUnits : 0);
    const otherAfter = atOrAbove - (ownPrice >= price ? ownUnits : 0);
    const denominator = units + (input.competitorsMatch ? otherAfter : otherTied);
    const sold =
      denominator > 0
        ? Math.min(units, (Math.max(0, reach - otherBefore) * units) / denominator)
        : 0;
    const profit = sold * price - variable * units - fixed;
    if (Math.abs(profit - boundary) <= 1e-12) nearBoundary = true;
    if (profit < boundary) return;
    if (
      reach > tieReach ||
      (reach === tieReach && (profit > tieProfit || (profit === tieProfit && price < tiePrice)))
    ) {
      tieReach = reach;
      tieProfit = profit;
      tiePrice = price;
      tieSold = sold;
    }
  };
  for (let i = lo; i < hi; i++)
    tieScore(
      candidates[i],
      demandAfter[book.laneDemandIndices[i]],
      book.laneSupplyBefore[i],
      book.laneSupplyTied[i],
      book.laneSupplyAfter[i]
    );
  for (const price of endpoints) {
    const [reach, cheaper, tied, atOrAbove] = price === minAskFloor ? floorVolumes : lookup(price);
    tieScore(price, reach, cheaper, tied, atOrAbove);
  }
  if (nearBoundary) return exact();
  // The exact estimate at a selected price cannot change that price.
  return input.priceOnly === true || scalarSupplyExact
    ? {
        unitPrice: tiePrice,
        breakEvenUnitPrice: breakEven,
        expectedSoldUnits: tieSold,
        expectedProfit: tieProfit,
      }
    : exactAt(tiePrice);
}
