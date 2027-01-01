/**
 * A small closed economy that runs NPP companies against the real market.
 *
 * Each turn the producer market settles every open site, the receipts are
 * stored on the sites the way the turn stores them, and the full NPP decision
 * pass reads them back from the database and acts. Nothing about the NPP brain
 * or the market is stubbed, so a change on either side that leaves computer-run
 * companies stuck shows up here as a company that stops earning.
 *
 * Two lanes: farms that sell food, and stores that resell it. Player-run rivals
 * sit in both and never change anything, which makes them the yardstick.
 */
import { ObjectId, type Db } from "mongodb";
import { COMMODITY_BASE_PRICES, COMMODITY_TYPES } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import type { CorporateSector, Corporation } from "@/lib/db/types";
import {
  advanceProducerEconomy,
  type ProductionPlan,
} from "@/lib/market/producerMarket/production";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { demandPlanRunShare } from "@/lib/market/producerMarket/outputResponseRules";
import { STORE_MARKUP_DEFAULT } from "@/lib/stores/rules/storeRules";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { absoluteStreak, settledZeroSalesStep } from "@/lib/turn/corporation/settledSectorCounters";
import { FUNDED_TURN_SECTOR_PROJECTION } from "@/lib/turn/corporation/buildLookupsLoad";
import { processNppCorporationDecisions } from "@/lib/turn/nppCorporationBehavior";
import { fundedLowSaleStreakStep } from "@/lib/turn/npp/rules/fundedSellThrough";

const EPOCH = "npp-economy-loop";
const FIRST_TURN = 500;
const STATES = ["NY", "CA", "TX"] as const;
/** Company groups the live turn rotates through, one a turn. */
const COHORTS = 4;
const FOOD_PRICE = COMMODITY_BASE_PRICES.food;
/** Food one farm grows per turn at a full run. */
export const FARM_UNITS = 1_000;
/** What one farm earns per turn when it sells a full run at the base price. */
export const FARM_SALES = FARM_UNITS * FOOD_PRICE;

export interface LoopSite {
  lane: "agriculture" | "retail";
  closed?: boolean;
  /** Running cost over the lane's ordinary running cost. */
  costScale?: number;
}

export interface LoopCompany {
  name: string;
  /** `player` companies never act. `autopilot` and `caretaker` are player companies the computer minds. */
  run: "npp" | "player" | "autopilot" | "caretaker";
  cash?: number;
  sites: LoopSite[];
}

export interface LoopOptions {
  turns: number;
  companies: LoopCompany[];
  /** Household food budget for the turn (0-based), in base-price sales of one farm. */
  demandInFarms: (step: number) => number;
  /** Economy-wide running cost multiplier for the turn. */
  costLevel?: (step: number) => number;
  /**
   * `live` hands the pass what the running turn does: sites as loaded at the
   * start of the turn, through the turn's own field list, one company cohort at
   * a time. `database` lets the pass read everything itself.
   */
  load?: "live" | "database";
}

export interface LoopCompanyTurn {
  open: number;
  sites: number;
  capacity: number;
  revenue: number;
  profit: number;
  cash: number;
  openIds: string[];
}

export type LoopTurn = Record<string, LoopCompanyTurn>;

type Row = Record<string, unknown>;

function idFor(prefix: number, n: number): ObjectId {
  return new ObjectId(String(prefix).padStart(2, "0") + n.toString(16).padStart(22, "0"));
}

function commodityRows(turn: number, food: { price: number; supply: number; demand: number }) {
  return COMMODITY_TYPES.map((commodity) => {
    const base = COMMODITY_BASE_PRICES[commodity];
    const book = commodity === "food" ? food : { price: base, supply: 1_000, demand: 1_000 };
    const byState = (value: number) => Object.fromEntries(STATES.map((state) => [state, value]));
    return {
      commodity,
      basePrice: base,
      globalPrice: book.price,
      nationalPrices: { US: book.price },
      reachablePrices: { US: book.price },
      statePrices: byState(book.price),
      globalSupply: book.supply,
      globalDemand: book.demand,
      nationalSupply: { US: book.supply },
      nationalDemand: { US: book.demand },
      stateSupply: byState(book.supply / STATES.length),
      stateDemand: byState(book.demand / STATES.length),
      turn,
    };
  });
}

/** Copy one projected path, walking into arrays the way Mongo does. */
function copyPath(from: Row, to: Row, path: readonly string[]): void {
  const [key, ...rest] = path;
  if (key === undefined || !(key in from)) return;
  const value = from[key];
  if (rest.length === 0) {
    to[key] = value;
    return;
  }
  if (Array.isArray(value)) {
    const rows = (to[key] ??= value.map(() => ({}))) as Row[];
    value.forEach((row, n) => copyPath(row as Row, rows[n]!, rest));
  } else if (value !== null && typeof value === "object") {
    copyPath(value as Row, (to[key] ??= {}) as Row, rest);
  }
}

/**
 * The in-memory database returns whole documents whatever fields were asked
 * for. Site reads here return only those fields, so a rule that needs a field
 * its loader forgot fails in this loop as it would live.
 */
function honourSiteProjections(db: Db): void {
  const sites = db.collection("corporateSectors") as unknown as {
    find: (
      filter?: Row,
      options?: { projection?: Row }
    ) => { toArray: () => Promise<Row[]>; [Symbol.asyncIterator]: () => AsyncIterator<Row> };
  };
  const find = sites.find.bind(sites);
  sites.find = (filter, options) => {
    const cursor = find(filter, options);
    const fields = Object.entries(options?.projection ?? {});
    if (!fields.some(([path, keep]) => path !== "_id" && Boolean(keep))) return cursor;
    const paths = [["_id"], ...fields.filter(([, keep]) => keep).map(([path]) => path.split("."))];
    const project = (row: Row): Row => {
      const out: Row = {};
      for (const path of paths) copyPath(row, out, path);
      return out;
    };
    const readAll = cursor.toArray;
    cursor.toArray = async () => (await readAll()).map(project);
    cursor[Symbol.asyncIterator] = async function* () {
      yield* await cursor.toArray();
    };
    return cursor;
  };
}

async function seed(options: LoopOptions): Promise<Db> {
  const db = createTransactionalMemoryDb().memory as unknown as Db;
  const now = new Date("2026-12-01T00:00:00Z");
  const corporations: Row[] = [];
  const sectors: Row[] = [];
  options.companies.forEach((company, index) => {
    const lane = company.sites[0]!.lane;
    // A caretaker is an NPP sitting in for a player who kept the company.
    const npp = company.run === "npp" || company.run === "caretaker";
    corporations.push({
      _id: idFor(70, index),
      name: company.name,
      type: lane,
      countryId: "US",
      headquartersState: STATES[index % STATES.length],
      ceoType: npp ? "npp" : "character",
      ceoId: npp ? idFor(80, index) : null,
      userId: npp ? null : idFor(81, index),
      ...(company.run === "autopilot" ? { autopilot: { enabledTurn: FIRST_TURN } } : {}),
      ...(company.run === "caretaker"
        ? { caretakerCeo: { underlyingUserId: idFor(81, index), appointedTurn: FIRST_TURN } }
        : {}),
      liquidCapital: company.cash ?? FARM_SALES * 200,
      liquidCurrencyCode: "USD",
      logisticsStrength: 100,
      marketingBudget: 0,
      logisticsBudget: 0,
      rdBudget: 0,
      ceoSalary: 0,
      totalShares: 1_000_000,
      sharePrice: 10,
      dividendRate: 0,
      createdAt: now,
      updatedAt: now,
    });
    company.sites.forEach((site, n) => {
      sectors.push({
        _id: idFor(60, sectors.length),
        corporationId: idFor(70, index),
        countryId: "US",
        stateId: STATES[(index + n) % STATES.length],
        sectorType: site.lane,
        strategyId: "standard",
        capitalStock: FARM_UNITS * TURNS_PER_DAY,
        operatingCapacityUnits: FARM_UNITS * TURNS_PER_DAY,
        revenue: FARM_SALES * TURNS_PER_DAY,
        profitMargin: 20,
        mothballed: site.closed === true,
        loopCostScale: site.costScale ?? 1,
        buildQueue: [],
        createdAt: now,
        updatedAt: now,
      });
    });
  });
  await db.collection("corporations").insertMany(corporations as never[]);
  await db.collection("corporateSectors").insertMany(sectors as never[]);
  await db
    .collection("states")
    .insertMany(STATES.map((_id) => ({ _id, countryId: "US", gdp: 1 })) as never[]);
  await db
    .collection("npps")
    .insertMany(
      corporations
        .filter((corp) => corp.ceoType === "npp")
        .map((corp) => ({ _id: corp.ceoId, personality: {} })) as never[]
    );
  await db
    .collection("exchangeRates")
    .insertOne({ _id: "USD", currencyCode: "USD", rate: 1, updatedAt: now } as never);
  await db.collection("gameState").insertOne({
    _id: "current",
    currentTurn: FIRST_TURN,
    currentYear: 2027,
    startingYear: 2027,
    preset: "2027-default",
    worldEpochId: EPOCH,
    producerOpening: { worldEpoch: EPOCH, turn: FIRST_TURN - 100 },
  } as never);
  await db.collection("gameConfig").insertOne({
    _id: "default",
    marketSystemMode: "plants",
    producerFundedRestartStage: 1,
    producerCaptiveDeliveryStage: 1,
    nppGrowthPerProductFillStage: 1,
  } as never);
  honourSiteProjections(db);
  return db;
}

function sitePlan(
  site: CorporateSector & { loopCostScale?: number },
  price: number,
  costLevel: number
): ProductionPlan {
  const store = site.sectorType === "retail";
  const units = (site.capitalStock ?? 0) / TURNS_PER_DAY;
  const cost = units * FOOD_PRICE * (site.loopCostScale ?? 1) * costLevel;
  const runShare = store
    ? 1
    : demandPlanRunShare(site.producerSettlement as Parameters<typeof demandPlanRunShare>[0]);
  return {
    id: site._id.toString(),
    accountId: site.corporationId.toString(),
    stateId: site.stateId,
    capacityUnits: units,
    activeFraction: 1,
    outputMultiplier: runShare,
    plannedRunShare: runShare,
    // A store lives on its markup, so its bill is a small share of its shelf value.
    labourCost: cost * (store ? 0.006 : 0.4) * runShare,
    otherOperatingCost: cost * (store ? 0.002 : 0.1),
    idleOperatingCost: cost * (store ? 0.0005 : 0.02),
    labourRecipientAccountId: "wages",
    operatingRecipientAccountId: "services",
    inputs: [],
    outputs: store
      ? []
      : [
          {
            commodity: "food",
            unitsPerOutput: 1,
            book: "world",
            policy: { kind: "automatic", targetMarkup: 0 },
            referenceUnitPrice: price,
            storable: false,
          },
        ],
    inputStock: [],
    outputStock: [],
    ...(store ? { store: { resaleValuePerRunUnit: FOOD_PRICE } } : {}),
  } as ProductionPlan;
}

/** Run the economy and report every company every turn. */
export async function runNppEconomyLoop(options: LoopOptions): Promise<LoopTurn[]> {
  const db = await seed(options);
  const sites = db.collection<CorporateSector>("corporateSectors");
  const companies = db.collection<Corporation>("corporations");
  const nameById = new Map(
    options.companies.map((company, index) => [idFor(70, index).toString(), company.name])
  );
  const history: LoopTurn[] = [];
  let price = FOOD_PRICE;

  for (let step = 0; step < options.turns; step += 1) {
    const turn = FIRST_TURN + step;
    const now = new Date(Date.UTC(2026, 11, 1, step));
    const startOfTurn = (await sites
      .find({}, { projection: FUNDED_TURN_SECTOR_PROJECTION })
      .toArray()) as CorporateSector[];

    // Builds land, then every open site settles on the real market.
    for (const site of await sites.find({}).toArray()) {
      const landed = (site.buildQueue ?? []).filter((order) => order.onlineTurn <= turn);
      if (landed.length === 0) continue;
      const added = landed.reduce((sum, order) => sum + order.unitsOrdered, 0);
      const capitalStock = (site.capitalStock ?? 0) + added;
      await sites.updateOne(
        { _id: site._id },
        {
          $set: {
            capitalStock,
            operatingCapacityUnits: capitalStock,
            buildQueue: (site.buildQueue ?? []).filter((order) => order.onlineTurn > turn),
          },
        }
      );
    }
    const allSites = await sites.find({}).toArray();
    const open = allSites.filter(
      (site) => site.mothballed !== true && (site.capitalStock ?? 0) > 0
    );
    const corps = await companies.find({}).toArray();
    const budget = options.demandInFarms(step) * FARM_SALES;
    const result = advanceProducerEconomy({
      turn,
      accounts: [
        ...corps.map((corp) => ({
          id: corp._id.toString(),
          cash: Math.max(0, corp.liquidCapital ?? 0),
        })),
        { id: "wages", cash: 0 },
        { id: "services", cash: 0 },
        ...STATES.map((state) => ({ id: `households-${state}`, cash: budget / STATES.length })),
      ],
      producers: open.map((site) => sitePlan(site, price, options.costLevel?.(step) ?? 1)),
      // Shoppers live in every state, because a store only sells where it stands.
      households: STATES.map((stateId) => ({
        accountId: `households-${stateId}`,
        stateId,
        spendFraction: 1,
        products: [
          { commodity: "food", book: "world", maximumUnitPrice: FOOD_PRICE * 2, weight: 1 },
        ],
      })),
      storeMarkup: STORE_MARKUP_DEFAULT,
      clearingPriceByLane: { [laneKeyOf("food", "world")]: price },
      resilientProfitability: true,
    });
    const cleared = result.prices.find((row) => row.commodity === "food")?.unitPrice;
    if (cleared != null && cleared > 0) price = cleared;

    // Store the receipts the way the turn does.
    const turnRow: LoopTurn = {};
    const receipts = new Map(result.producers.map((receipt) => [receipt.id, receipt]));
    let supply = 0;
    for (const site of allSites) {
      const receipt = receipts.get(site._id.toString());
      const name = nameById.get(site.corporationId.toString())!;
      const row = (turnRow[name] ??= {
        open: 0,
        sites: 0,
        capacity: 0,
        revenue: 0,
        profit: 0,
        cash: 0,
        openIds: [],
      });
      row.sites += 1;
      row.capacity += site.capitalStock ?? 0;
      if (!receipt) {
        // A closed site settles an empty receipt every turn.
        await sites.updateOne(
          { _id: site._id },
          {
            $set: {
              producerSettlement: {
                worldEpoch: EPOCH,
                turn,
                capacityUnits: (site.capitalStock ?? 0) / TURNS_PER_DAY,
                activeUnits: 0,
                producedUnits: 0,
                offeredUnits: 0,
                soldUnits: 0,
                revenue: 0,
                profit: 0,
                products: [],
              } as never,
              plantsPnl: { turn, revenue: 0, profit: 0, totalCost: 0 } as never,
            },
          }
        );
        continue;
      }
      row.open += 1;
      row.openIds.push(receipt.id);
      row.revenue += receipt.revenue;
      row.profit += receipt.profit;
      if (site.sectorType !== "retail") supply += receipt.producedUnits;
      const soldShare =
        receipt.offeredUnits > 0 ? Math.min(1, receipt.soldUnits / receipt.offeredUnits) : null;
      await sites.updateOne(
        { _id: site._id },
        {
          $set: {
            producerSettlement: { ...receipt, worldEpoch: EPOCH, turn } as never,
            plantsPnl: {
              turn,
              revenue: receipt.revenue * TURNS_PER_DAY,
              profit: receipt.profit * TURNS_PER_DAY,
              totalCost: (receipt.revenue - receipt.profit) * TURNS_PER_DAY,
            } as never,
            realizedRevenue: receipt.revenue * TURNS_PER_DAY,
            effectiveProfitMargin:
              receipt.revenue > 0 ? (100 * receipt.profit) / receipt.revenue : 0,
            producedUnits: receipt.producedUnits * TURNS_PER_DAY,
            soldUnits: receipt.soldUnits * TURNS_PER_DAY,
            demandIdleTurns:
              soldShare != null && soldShare < 1 ? (site.demandIdleTurns ?? 0) + 1 : 0,
            producerZeroSalesTurns: absoluteStreak(
              site.producerZeroSalesTurns,
              settledZeroSalesStep(receipt, true)
            ),
            fundedLowSaleTurns: absoluteStreak(
              site.fundedLowSaleTurns,
              fundedLowSaleStreakStep(soldShare)
            ),
          },
        }
      );
    }
    for (const account of result.accounts) {
      const name = nameById.get(account.id);
      if (!name) continue;
      turnRow[name]!.cash = account.cash;
      await companies.updateOne(
        { _id: new ObjectId(account.id) },
        { $set: { liquidCapital: account.cash } }
      );
    }
    history.push(turnRow);

    const prices = db.collection("commodityPrices");
    await prices.deleteMany({});
    await prices.insertMany(
      commodityRows(turn, {
        price,
        supply: supply * TURNS_PER_DAY,
        demand: (budget / Math.max(price, 1e-9)) * TURNS_PER_DAY,
      }) as never[]
    );
    await db
      .collection("gameState")
      .updateOne({ _id: "current" } as never, { $set: { currentTurn: turn } });

    // The real NPP pass reads all of it back and acts.
    const decisions = await processNppCorporationDecisions(
      db,
      turn,
      now,
      false,
      options.load === "database"
        ? undefined
        : {
            corporations: await companies.find({}).toArray(),
            cohortParity: { modulus: COHORTS, remainder: turn % COHORTS },
            globalSectors: startOfTurn,
            issuerBondsByCorpId: new Map(),
            heldBondsByCorpId: new Map(),
          }
    );
    for (const op of decisions.corpUpdates) {
      await companies.updateOne(op.filter as never, op.update as never);
    }
    for (const op of decisions.sectorUpdates) {
      await sites.updateOne(op.filter as never, op.update as never);
    }
    if (decisions.divestedSectorIds.length > 0) {
      await sites.deleteMany({ _id: { $in: decisions.divestedSectorIds } });
    }
    for (const founded of decisions.newSectors) await sites.insertOne(founded as never);
  }
  return history;
}
