/** Map a reconciled sector and explicit physical/cost facts into the one funded market. */
import { COMMODITY_TYPES, type CommodityType } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { activeCapacityFraction } from "@/lib/corporations/investment/rules";
import { clampPricingPosture } from "@/lib/market/sellerPricing/rules";
import { isStorable } from "@/lib/market/inventory";
import {
  advanceProducerCapacity,
  PRODUCER_CATCH_UP_TURNS,
} from "@/lib/market/producerMarket/capacityRules";
import { STORE_THROUGHPUT_MULTIPLE } from "@/lib/stores/rules/storeRules";
import { inputBuyingLimits } from "@/lib/market/producerMarket/inputBuyingRules";
import { producerRecipe } from "@/lib/market/producerMarket/recipeRules";
import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import type { ProducerQuotePolicy } from "@/lib/market/producerMarket/rules";
import { rememberProducerCapacityTransition } from "@/lib/market/producerMarket/settlement";
import type { ProducerSectorTarget } from "@/lib/market/producerMarket/sectorTarget";

const COMMODITY_SET: ReadonlySet<string> = new Set(COMMODITY_TYPES);

type SectorFacts = Pick<
  CorporateSector,
  | "_id"
  | "corporationId"
  | "sectorType"
  | "strategyId"
  | "capitalStock"
  | "capacityBookAnchor"
  | "buildQueue"
  | "mothballed"
  | "activeCapacityPercent"
  | "producerCapacity"
  | "producerInventory"
  | "producerQuotes"
  | "goodPricing"
  | "priceHoldTurns"
  | "plantUnitRemainder"
  | "plantWearUnits"
  | "pricingPosture"
  | "priceFloorMarkup"
  | "inputBuying"
> &
  Partial<Pick<CorporateSector, "stateId">>;

/**
 * How the owner prices one good: its own setting, then a stored quote, then the
 * site's. Every price follows the market; the target moves it above or below.
 * The world opening wrote a plain automatic quote for every good, which is the
 * absence of a choice, so it must not hide the price the CEO set for the site.
 */
function pricingFor(
  sector: SectorFacts,
  commodity: CommodityType
): { policy: ProducerQuotePolicy; holdTurns?: number; floorMarkup?: number } {
  const own = sector.goodPricing?.[commodity];
  const stored = own ? undefined : sector.producerQuotes?.[commodity];
  const policy: ProducerQuotePolicy =
    stored && !(stored.kind === "automatic" && stored.targetMarkup === 0)
      ? stored
      : {
          kind: "automatic",
          targetMarkup: clampPricingPosture((own ? own.posture : sector.pricingPosture) ?? 0),
        };
  const hold = own ? own.holdTurns : sector.priceHoldTurns;
  const floor = own ? own.floorMarkup : sector.priceFloorMarkup;
  return {
    policy,
    ...(hold === undefined ? {} : { holdTurns: hold === null ? Number.POSITIVE_INFINITY : hold }),
    ...(floor === undefined ? {} : { floorMarkup: clampPricingPosture(floor) }),
  };
}

const EMPTY_PLAN_ROWS = Object.freeze([]);

/** Preparation error for a sector with no physical stock yet; it produces nothing. */
export const NO_PHYSICAL_CAPACITY = "Producer sector requires physical stock and paid basis";

export function remapProducerStockBooks<T extends { book: string; commodity: string }>(
  rows: T[],
  bookFor: (book: string, commodity: string) => string
): T[];
export function remapProducerStockBooks<T extends { book: string; commodity: string }>(
  rows: readonly T[],
  bookFor: (book: string, commodity: string) => string
): readonly T[];
export function remapProducerStockBooks<T extends { book: string; commodity: string }>(
  rows: readonly T[],
  bookFor: (book: string, commodity: string) => string
): readonly T[] {
  let remapped: T[] | undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const book = bookFor(row.book, row.commodity);
    if (book !== row.book) {
      remapped ??= rows.slice(0, i);
      remapped.push({ ...row, book });
    } else remapped?.push(row);
  }
  return remapped ?? rows;
}

type ProducerSectorRecipe =
  | {
      recipe: Parameters<typeof producerRecipe>[0];
      normalizedRecipe?: ReturnType<typeof producerRecipe>;
    }
  | { normalizedRecipe: ReturnType<typeof producerRecipe>; recipe?: never };

type ProducerSectorMarkets = ReadonlyMap<
  CommodityType,
  { book: string; referenceUnitPrice: number; maximumInputUnitPrice: number }
>;

function producerMarketFor(markets: ProducerSectorMarkets, commodity: CommodityType) {
  const market = markets.get(commodity);
  if (
    !market ||
    !market.book ||
    !Number.isFinite(market.referenceUnitPrice) ||
    market.referenceUnitPrice < 0 ||
    !Number.isFinite(market.maximumInputUnitPrice) ||
    market.maximumInputUnitPrice < 0
  )
    throw new Error("Missing valued producer market");
  return market;
}

/** Input rows depend only on the valued recipe and its book routing. */
export function producerPlanInputs(
  recipe: ReturnType<typeof producerRecipe>,
  markets: ProducerSectorMarkets,
  bookFor?: (book: string, commodity: CommodityType) => string
): ProductionPlan["inputs"] {
  if (!recipe.inputs.length) return EMPTY_PLAN_ROWS;
  const inputs: ProductionPlan["inputs"][number][] = [];
  for (const { commodity, unitsPerOutput } of recipe.inputs) {
    const market = producerMarketFor(markets, commodity);
    inputs.push({
      commodity,
      unitsPerOutput,
      book: bookFor ? bookFor(market.book, commodity) : market.book,
      maximumUnitPrice: market.maximumInputUnitPrice,
    });
  }
  return inputs;
}

/** The recipe's inputs at the most the owner lets this site pay for them. */
function ownerPlanInputs(
  sector: SectorFacts,
  inputs: ProductionPlan["inputs"],
  salesValuePerOutput: number,
  markets: ProducerSectorMarkets
): ProductionPlan["inputs"] {
  const setting = sector.inputBuying;
  if (setting === undefined || setting === "normal" || inputs.length === 0) return inputs;
  const limits = inputBuyingLimits(
    setting,
    inputs.map((input) => ({
      unitsPerOutput: input.unitsPerOutput,
      maximumUnitPrice: input.maximumUnitPrice,
      referenceUnitPrice: producerMarketFor(markets, input.commodity as CommodityType)
        .referenceUnitPrice,
    })),
    salesValuePerOutput
  );
  return inputs.map((input, k) => ({
    ...input,
    maximumUnitPrice: limits[k],
    ordinaryUnitPrice: input.maximumUnitPrice,
  }));
}

export function prepareProducerSector(
  input: {
    worldEpoch: string;
    turn: number;
    sector: SectorFacts;
    sectorIdHex?: string;
    corpId?: string;
    suspended?: boolean;
    outputStock?: Readonly<NonNullable<CorporateSector["producerInventory"]>["outputStock"]>;
    markets: ProducerSectorMarkets;
    planInputs?: ProductionPlan["inputs"];
    /** Physical effects only, including staffing, disasters and branch allocation. */
    outputMultiplier: number;
    operatingRecipeRatio: number;
    recessionCapacityFactor: number;
    labourCost: number;
    otherOperatingCost: number;
    labourRecipientAccountId: string;
    operatingRecipientAccountId: string;
    /** gameConfig.wholePlantsStage on: capacity moves in whole plants. */
    wholePlants?: boolean;
    /**
     * Last settled producer turn when it lags the previous turn because an
     * economy step failed. A plant may open anywhere from it to the previous
     * turn; absent means the previous turn exactly.
     */
    openingTurn?: number;
  } & ProducerSectorRecipe
): { plan: ProductionPlan; target: ProducerSectorTarget } {
  const { sector } = input;
  const generation = sector.producerCapacity;
  const inventory = sector.producerInventory;
  const oldest = input.openingTurn ?? input.turn - 1;
  if (
    !Number.isSafeInteger(oldest) ||
    oldest > input.turn - 1 ||
    oldest < input.turn - 1 - PRODUCER_CATCH_UP_TURNS ||
    !generation ||
    !inventory ||
    generation.worldEpoch !== input.worldEpoch ||
    inventory.worldEpoch !== input.worldEpoch ||
    generation.turn > input.turn - 1 ||
    generation.turn < oldest ||
    inventory.turn !== generation.turn
  )
    throw new Error("Producer sector requires a reconciled opening generation");
  if (
    sector.capitalStock == null ||
    sector.capacityBookAnchor == null ||
    !Array.isArray(sector.buildQueue)
  )
    throw new Error(NO_PHYSICAL_CAPACITY);
  for (const amount of [input.outputMultiplier, input.labourCost, input.otherOperatingCost])
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid producer operating facts");
  const id = input.sectorIdHex ?? sector._id.toHexString();
  const target: ProducerSectorTarget = {
    producerId: id,
    sectorId: id,
    corporationId: input.corpId ?? sector.corporationId.toHexString(),
    capacity: {
      completedTurn: generation.turn,
      ownedDailyUnits: sector.capitalStock,
      paidBookAnchor: sector.capacityBookAnchor,
      buildQueue: sector.buildQueue,
      ...(input.wholePlants
        ? {
            wholePlants: {
              plantUnits: plantSizeForSector(sector),
              creditUnits: Math.max(0, sector.plantUnitRemainder ?? 0),
              wearUnits: Math.max(0, sector.plantWearUnits ?? 0),
            },
          }
        : {}),
    },
    operatingRecipeRatio: input.operatingRecipeRatio,
    recessionCapacityFactor: input.recessionCapacityFactor,
    plantType: {
      sectorType: sector.sectorType,
      // Plant size follows the recipe; a vehicle strategy builds vehicle plants.
      strategyId: sector.strategyId,
    },
  };
  const activeFraction = input.suspended ? 0 : activeCapacityFraction(sector);
  const capacity = advanceProducerCapacity({
    state: target.capacity,
    turn: input.turn,
    activeFraction,
    operatingRecipeRatio: input.operatingRecipeRatio,
    recessionCapacityFactor: input.recessionCapacityFactor,
  });
  rememberProducerCapacityTransition(target, input.turn, activeFraction, capacity);
  const recipe =
    input.recipe === undefined
      ? input.normalizedRecipe
      : (input.normalizedRecipe ?? producerRecipe(input.recipe));
  const outputStock = input.outputStock ?? inventory.outputStock;
  // A store resells goods bought by households' orders; it offers nothing to the book.
  const isStore = sector.sectorType === "retail";
  let outputs: ProductionPlan["outputs"][number][] | undefined;
  if (!isStore && recipe.outputs.length > 0) {
    outputs = [];
    for (const { commodity, unitsPerOutput } of recipe.outputs) {
      const market = producerMarketFor(input.markets, commodity);
      outputs.push({
        commodity,
        unitsPerOutput,
        book: market.book,
        ...pricingFor(sector, commodity),
        referenceUnitPrice: market.referenceUnitPrice,
        storable: isStorable(commodity),
      });
    }
  }
  let retained: Map<string, typeof inventory.outputStock> | undefined;
  if (!isStore) {
    for (const stock of outputStock) {
      if (stock.units === 0 || outputs?.some((output) => output.commodity === stock.commodity))
        continue;
      retained ??= new Map();
      const rows = retained.get(stock.commodity);
      if (rows) rows.push(stock);
      else retained.set(stock.commodity, [stock]);
    }
  }
  if (retained) {
    for (const [name, rows] of [...retained].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!COMMODITY_SET.has(name) || !isStorable(name as CommodityType))
        throw new Error("Unrecognized retained producer goods");
      const commodity = name as CommodityType;
      const market = producerMarketFor(input.markets, commodity);
      if (rows.some((stock) => stock.book !== market.book))
        throw new Error("Retained stock requires market-scope reconciliation");
      const units = rows.reduce((sum, stock) => sum + stock.units, 0);
      const retainedUnitCost = rows.every((stock) => stock.quoteUnitCost != null)
        ? rows.reduce((sum, stock) => sum + stock.units * stock.quoteUnitCost!, 0) / units
        : undefined;
      (outputs ??= []).push({
        commodity,
        unitsPerOutput: 0,
        book: market.book,
        ...pricingFor(sector, commodity),
        referenceUnitPrice: market.referenceUnitPrice,
        storable: true,
        ...(retainedUnitCost != null ? { retainedUnitCost } : {}),
      });
    }
  }
  const recipeValue = recipe.outputs.reduce(
    (sum, { commodity, unitsPerOutput }) =>
      sum + unitsPerOutput * producerMarketFor(input.markets, commodity).referenceUnitPrice,
    0
  );
  const resaleValuePerRunUnit = recipeValue * STORE_THROUGHPUT_MULTIPLE;
  return {
    target,
    plan: {
      id,
      accountId: target.corporationId,
      stateId: sector.stateId,
      capacityUnits: capacity.capacityUnits,
      activeFraction,
      outputMultiplier: input.outputMultiplier,
      inputs: ownerPlanInputs(
        sector,
        input.planInputs ?? producerPlanInputs(recipe, input.markets),
        isStore ? resaleValuePerRunUnit : recipeValue,
        input.markets
      ),
      outputs: outputs ?? EMPTY_PLAN_ROWS,
      ...(isStore
        ? {
            store: {
              resaleValuePerRunUnit,
            },
          }
        : {}),
      labourCost: input.labourCost,
      otherOperatingCost: input.otherOperatingCost,
      labourRecipientAccountId: input.labourRecipientAccountId,
      operatingRecipientAccountId: input.operatingRecipientAccountId,
      inputStock: inventory.inputStock,
      outputStock: isStore ? EMPTY_PLAN_ROWS : outputStock,
    },
  };
}
