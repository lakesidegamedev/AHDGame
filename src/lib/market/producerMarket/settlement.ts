import { readSectorSnapshots } from "@/lib/db/sectorSnapshot";
import { markTrustedPlainRows, MAX_INLINE_RECEIPT_ROWS } from "./receiptPlainRows";
import { compareElectricity } from "@/lib/electricityNetwork/comparison";
import type { ElectricityReport } from "@/lib/electricityNetwork/rules/report";
import type { ElectricityNetwork } from "@/lib/electricityNetwork/rules/types";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { recordPhaseSubstep, substepMarker } from "@/lib/observability/phaseSubsteps";
import { ZOD_CURRENCY_ENUM } from "@/lib/constants/currencies";
import { accountId } from "@/lib/ledger/accounts";
import type { LedgerEntry } from "@/lib/ledger/types";
/** Freeze a complete turn before moving cash, then publish replayable absolute receipts. */
import { ObjectId, type Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { encodeReceiptAsync, decodeReceipt, stageReceiptChunks } from "./receiptStorage";
import {
  buildSyncFrozenPayload,
  maybeDeferTradeReceiptArchival,
  publishIdleProducerSectors,
} from "./deferredTradeReceipt";
export { publishIdleProducerSectors };
import { addStageTiming, roundStageTimings, stageClock, type StageTimings } from "./stageTimings";
import { verifyOpeningProducerPayables, publishProducerPayables } from "./payablesSettlement";
import { producerPayableReceiptKeys, type ProducerPayable } from "./payablesRules";
import { advanceProducerCapacity, type ProducerCapacityState } from "./capacityRules";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import { logger } from "@/lib/observability/logger";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { advanceProducerEconomy } from "./production";
import { producerPlanningWarnings } from "./planningRules";
import { freezeWithOperatingReserveRecovery } from "./protectedReserveRecovery";
import { scopeNeutralBook } from "./shadowCarryRules";
import {
  producerCashTransition,
  ProducerCashOverdrawError,
  type ProducerCashBinding,
  type ProducerCashOverdraw,
} from "./cashSettlementRules";
import {
  closingProducerCash,
  ProducerCashChanges,
  producerCashChangeMap,
} from "./cashChangesRules";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";

import { fundedShortageBuildOps } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";
import { bookPressure, plantPressure } from "./shortageGrowthRules";

type ClosingCapacity = ReturnType<typeof advanceProducerCapacity>;
type SectorTailFields = Record<string, Record<string, unknown>> & {
  idleSectorPublication?: { sectorIds: string; openingTurn: number; buildFactor?: number };
};

type EconomyInput = Parameters<typeof advanceProducerEconomy>[0];
export type EconomyResult = ReturnType<typeof advanceProducerEconomy>;
type ProducerTurnProduction = Omit<EconomyInput, "producers"> & {
  /** The shell derives capacity from owned stock and paid construction. */
  producers: readonly Omit<EconomyInput["producers"][number], "capacityUnits">[];
};

export interface ProducerSectorTarget {
  producerId: string;
  sectorId: string;
  corporationId: string;
  capacity: ProducerCapacityState;
  operatingRecipeRatio: number;
  recessionCapacityFactor: number;
  plantType: Pick<CorporateSector, "sectorType" | "strategyId">;
}

interface FrozenProducerTurn {
  version: 1;
  createdAt: string;
  worldEpoch: string;
  request: EconomyInput;
  bindings: readonly ProducerCashBinding[];
  targets: readonly ProducerSectorTarget[];
  capacities: Array<{ producerId: string; closing: ReturnType<typeof advanceProducerCapacity> }>;
  result: SettledEconomyResult;
  sectorTailFields?: SectorTailFields;
}

interface ProducerTurnRecord {
  electricityNetwork?: ElectricityNetwork;
  electricityReport?: ElectricityReport;
  _id: string;
  worldEpoch: string;
  turn: number;
  digest: string;
  payload: string;
  status: "frozen" | "settled";
  /**
   * Turn warnings observed while settling (planning limits and ownership drift). Stored beside the
   * receipt so a retry after the turn is marked settled returns the same list.
   */
  settlementWarnings?: string[];
  /** Compact target ids so excluded-entrant reconciliation avoids decoding the full receipt. */
  targetSectorIds?: string[];
  /** Timing diagnostics (ms) for the call that froze the turn; outside the hashed payload. */
  stageTimingsMs?: StageTimings;
}

async function readFrozen(db: Db, record: ProducerTurnRecord): Promise<FrozenProducerTurn> {
  const payload = (await decodeReceipt(db, record)) as FrozenProducerTurn;
  if (
    payload.version !== 1 ||
    payload.worldEpoch !== record.worldEpoch ||
    payload.request.turn !== record.turn
  )
    throw new Error("Producer receipt identity mismatch");
  return payload;
}

function cashWithLedger(payload: FrozenProducerTurn, receiptDigest: string) {
  const transition = producerCashTransition({
    worldEpoch: payload.worldEpoch,
    turn: payload.request.turn,
    opening: payload.request.accounts,
    closing: payload.result.accounts,
    cashChanges: payload.result.cashChanges,
    bindings: payload.bindings,
    receiptDigest,
  });
  const opening = new Map(payload.request.accounts.map((account) => [account.id, account.cash]));
  const closing = new Map(payload.result.accounts.map((account) => [account.id, account.cash]));
  const changes = payload.result.cashChanges
    ? producerCashChangeMap(payload.result.cashChanges)
    : null;
  const ledgerLegs: LedgerEntry["legs"] = [];
  for (const binding of payload.bindings) {
    const currency = ZOD_CURRENCY_ENUM.find((code) => code === binding.currency);
    if (!currency) throw new Error("Producer settlement requires a native ledger currency");
    const change =
      changes?.get(binding.accountId) ??
      closing.get(binding.accountId)! - opening.get(binding.accountId)!;
    if (change === 0) continue;
    ledgerLegs.push({
      account:
        binding.kind === "economyAccount"
          ? accountId("economy_wallet", binding.economyAccountId, currency)
          : accountId("corporation", binding.corporationId, currency),
      amount: change * binding.localPerAnchor,
      currencyCode: currency,
      anchorAmount: change,
      role: "primary",
    });
  }
  const bindingsByAccount = new Map(
    payload.bindings.map((binding) => [binding.accountId, binding])
  );
  const payableMeta: Record<string, number | string> = {};
  for (const payment of payload.result.payablePayments) {
    const binding = bindingsByAccount.get(payment.debtorAccountId)!;
    if (binding.kind !== "corporation") continue;
    const keys = producerPayableReceiptKeys(binding.corporationId);
    const paid = Number(payableMeta[keys.amount] ?? 0) + payment.amount * binding.localPerAnchor;
    if (!Number.isFinite(paid)) throw new Error("Producer payable native payment overflow");
    payableMeta[keys.amount] = paid;
    payableMeta[keys.currency] = binding.currency;
  }
  transition.event.meta = { ...transition.event.meta, ...payableMeta };
  const createdAt = new Date(payload.createdAt);
  if (!Number.isFinite(createdAt.getTime())) throw new Error("Invalid producer receipt time");
  if (ledgerLegs.length) {
    const entry: LedgerEntry = {
      _id: new ObjectId(
        createHash("sha256").update(`${transition.key}:ledger`).digest("hex").slice(0, 24)
      ),
      turn: payload.request.turn,
      createdAt,
      txType: "producer_market_settlement",
      legs: ledgerLegs,
      balanced: true,
      emitSite: "producerMarket/settlement",
    };
    transition.projections.push({
      collection: "ledgerEntries",
      insert: { ...entry },
      note: "Complete producer cash witness, all balance changes are primary",
    });
  }
  return transition;
}

function validateTargets(payload: FrozenProducerTurn) {
  const plans = new Map(payload.request.producers.map((p) => [p.id, p]));
  const bindings = new Map(payload.bindings.map((binding) => [binding.accountId, binding]));
  const sectors = new Set<string>();
  const producers = new Set<string>();
  const capacities = new Map(payload.capacities.map((row) => [row.producerId, row.closing]));
  for (const target of payload.targets) {
    const plan = plans.get(target.producerId);
    const binding = plan && bindings.get(plan.accountId);
    if (
      !plan ||
      !Array.isArray(plan.inputStock) ||
      !Array.isArray(plan.outputStock) ||
      !binding ||
      binding.kind !== "corporation" ||
      binding.corporationId !== target.corporationId ||
      !/^[a-f0-9]{24}$/i.test(target.sectorId) ||
      !/^[a-f0-9]{24}$/i.test(target.corporationId) ||
      sectors.has(target.sectorId) ||
      producers.has(target.producerId)
    )
      throw new Error("Invalid producer receipt target");
    const physical = capacities.get(target.producerId);
    if (
      !physical ||
      physical.state.completedTurn !== payload.request.turn ||
      plan.capacityUnits !== physical.capacityUnits
    )
      throw new Error("Producer plan differs from frozen physical capacity");
    sectors.add(target.sectorId);
    producers.add(target.producerId);
  }
  if (producers.size !== plans.size) throw new Error("Missing producer receipt target");
  if (capacities.size !== plans.size || payload.capacities.length !== plans.size)
    throw new Error("Invalid frozen physical capacity targets");
  return { plans, capacities };
}

function sameNumberMap(
  left: Readonly<Record<string, number | undefined>> | null | undefined,
  right: Readonly<Record<string, number | undefined>> | null | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const lk = Object.keys(left);
  const rk = Object.keys(right);
  if (lk.length !== rk.length) return false;
  return lk.every((k) => left[k] === right[k]);
}

function sameBuildQueue(
  left: unknown,
  right: readonly ProducerCapacityState["buildQueue"][number][]
): boolean {
  if (left === right) return true;
  if (!Array.isArray(left) || left.length !== right.length) return false;
  return left.every((raw, index) => {
    const a = raw as ProducerCapacityState["buildQueue"][number];
    const b = right[index];
    return (
      a.unitsOrdered === b.unitsOrdered &&
      a.strategyId === b.strategyId &&
      a.costPaidAnchor === b.costPaidAnchor &&
      a.materialBudgetAnchor === b.materialBudgetAnchor &&
      a.startTurn === b.startTurn &&
      a.onlineTurn === b.onlineTurn &&
      a.accelerated === b.accelerated &&
      a.acceleratedFromTurn === b.acceleratedFromTurn &&
      a.smooth === b.smooth &&
      a.plantUnits === b.plantUnits &&
      a.deliveryBaseFraction === b.deliveryBaseFraction &&
      a.constructionLoanId === b.constructionLoanId &&
      a.constructionClaimId === b.constructionClaimId &&
      a.capexMode === b.capexMode &&
      a.unitsDelivered === b.unitsDelivered &&
      a.maxUnitsPerTurn === b.maxUnitsPerTurn &&
      a.escrowAnchor === b.escrowAnchor &&
      a.initialEscrowAnchor === b.initialEscrowAnchor &&
      a.spentOnMaterialsAnchor === b.spentOnMaterialsAnchor &&
      a.nonMaterialFeesAnchor === b.nonMaterialFeesAnchor &&
      a.bookReleasedAnchor === b.bookReleasedAnchor &&
      a.awaitingFunding === b.awaitingFunding &&
      a.bottleneckCommodity === b.bottleneckCommodity &&
      a.escrowRefundTreasuryCountryId === b.escrowRefundTreasuryCountryId &&
      sameNumberMap(a.bomTotal, b.bomTotal) &&
      sameNumberMap(a.bomDelivered, b.bomDelivered)
    );
  });
}

function samePhysicalImage(sector: CorporateSector, state: ProducerCapacityState): boolean {
  return (
    sector.capitalStock === state.ownedDailyUnits &&
    sector.capacityBookAnchor === state.paidBookAnchor &&
    sameBuildQueue(sector.buildQueue, state.buildQueue)
  );
}

function publishedCapacity(
  frozen: FrozenProducerTurn,
  target: ProducerSectorTarget,
  closing: ClosingCapacity
) {
  const tail = frozen.sectorTailFields?.[target.sectorId];
  const materialClosing = tail?.materialCapexClosing as
    | {
        ownedDailyUnits: number;
        paidBookAnchor: number;
        buildQueue: ClosingCapacity["state"]["buildQueue"];
        wholePlants?: ClosingCapacity["state"]["wholePlants"];
        constructionInProgressAnchor: number;
      }
    | undefined;
  let next = materialClosing
    ? {
        ...closing,
        state: {
          ...closing.state,
          ownedDailyUnits: materialClosing.ownedDailyUnits,
          paidBookAnchor: materialClosing.paidBookAnchor,
          buildQueue: materialClosing.buildQueue,
          ...(materialClosing.wholePlants ? { wholePlants: materialClosing.wholePlants } : {}),
        },
        constructionInProgressAnchor: materialClosing.constructionInProgressAnchor,
      }
    : closing;
  const buildQueue = tail?.buildQueue as ClosingCapacity["state"]["buildQueue"] | undefined;
  if (buildQueue) next = { ...next, state: { ...next.state, buildQueue } };
  return next;
}

export function fundedBuildOps(
  sectors: readonly Pick<
    CorporateSector,
    "_id" | "buildQueue" | "mothballed" | "producerSettlement"
  >[],
  pressureByBook: ReadonlyMap<string, number> | undefined,
  turn: number,
  factor: number | undefined,
  now = new Date()
) {
  return fundedShortageBuildOps({
    sectors: sectors
      .filter((sector) =>
        sector.buildQueue?.some((o) => o.accelerated !== true && o.onlineTurn > turn + 1)
      )
      .map((sector) => ({
        ...sector,
        pressure:
          sector.producerSettlement?.turn === turn
            ? plantPressure(sector.producerSettlement.products, pressureByBook)
            : undefined,
      })),
    currentTurn: turn,
    factor,
    now,
  });
}

function coalesceFundedBuilds(
  fields: SectorTailFields,
  frozen: FrozenProducerTurn,
  { openingSectors, capacities, results }: PhysicalVerification,
  factor: number | undefined
) {
  if (!(typeof factor === "number" && factor > 0 && factor < 1)) return;
  let pressure: Map<string, number> | undefined;
  const turn = frozen.request.turn;
  const now = new Date(frozen.createdAt);
  for (let i = 0; i < frozen.targets.length; i++) {
    const target = frozen.targets[i];
    const materialQueue = (
      fields[target.sectorId]?.materialCapexClosing as
        { buildQueue?: ClosingCapacity["state"]["buildQueue"] } | undefined
    )?.buildQueue;
    const queue = materialQueue ?? capacities.get(target.producerId)!.state.buildQueue;
    if (
      !queue.some(
        (order) =>
          order.accelerated !== true &&
          (order.capexMode === "material_v1" || order.onlineTurn > turn + 1)
      )
    )
      continue;
    pressure ??= new Map(Object.entries(bookPressure(frozen.result.orderOutcomes ?? [])));
    const opening = openingSectors.get(target.sectorId)!;
    const ops = fundedBuildOps(
      [
        {
          _id: opening._id,
          mothballed: opening.mothballed,
          buildQueue: [...queue],
          producerSettlement: {
            ...results.get(target.producerId)!,
            worldEpoch: frozen.worldEpoch,
            turn,
          },
        },
      ],
      pressure,
      turn,
      factor,
      now
    );
    if (!ops.length) continue;
    fields[target.sectorId] = {
      ...fields[target.sectorId],
      buildQueue: queue.map((order) => {
        if (order.accelerated === true) return order;
        const match = ops.find(
          ({
            updateOne: {
              arrayFilters: [filter],
            },
          }) =>
            filter["o.startTurn"] === order.startTurn &&
            filter["o.onlineTurn"] === order.onlineTurn &&
            filter["o.unitsOrdered"] === order.unitsOrdered
        );
        if (!match) return order;
        const set = match.updateOne.update.$set;
        return {
          ...order,
          startTurn: Number(set["buildQueue.$[o].startTurn"]),
          onlineTurn: Number(set["buildQueue.$[o].onlineTurn"]),
          accelerated: true,
          acceleratedFromTurn: Number(set["buildQueue.$[o].acceleratedFromTurn"]),
        };
      }),
      buildAcceleratedAt: now.toISOString(),
    };
  }
}

function indexClosingProducers(frozen: FrozenProducerTurn) {
  type Producer = SettledEconomyResult["producers"][number];
  const results = new Map<string, Producer>();
  const closingInventories = new Map<
    string,
    {
      worldEpoch: FrozenProducerTurn["worldEpoch"];
      turn: number;
      inputStock: Producer["inputStock"][number][];
      outputStock: Producer["outputStock"][number][];
    }
  >();
  const producers = frozen.result.producers;
  for (let i = 0; i < producers.length; i++) {
    const producer = producers[i];
    results.set(producer.id, producer);
    closingInventories.set(producer.id, {
      worldEpoch: frozen.worldEpoch,
      turn: frozen.request.turn,
      inputStock: producer.inputStock.slice(),
      outputStock: producer.outputStock.slice(),
    });
  }
  return { results, closingInventories };
}

/** A stock row that holds no units and no value: nothing to carry or settle. */
function isEmptyStockRow(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const { units, value } = row as { units?: unknown; value?: unknown };
  return units === 0 && (value === undefined || value === 0);
}

/**
 * Compare inventory images with country-scoped books made comparable
 * (scopeNeutralBook) and empty stock rows left out. A plan drops a zero-unit
 * row for a good the plant no longer handles (a store carries no output
 * stock), so the stored image may still list it. Leaving it out changes no
 * units and no value; any row that holds stock still has to match.
 */
type StockImage = {
  commodity: string;
  book?: string;
  units: number;
  value?: number;
  quoteUnitCost?: number;
};
type InventoryImage = {
  worldEpoch?: string;
  turn?: number;
  inputStock?: StockImage[];
  outputStock?: StockImage[];
};

function sameStock(left: unknown, right: unknown, equivalent: boolean): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  let a = 0;
  let b = 0;
  while (true) {
    if (equivalent) {
      while (a < left.length && isEmptyStockRow(left[a])) a++;
      while (b < right.length && isEmptyStockRow(right[b])) b++;
    }
    if (a === left.length || b === right.length) return a === left.length && b === right.length;
    const x = left[a++] as StockImage;
    const y = right[b++] as StockImage;
    if (
      !x ||
      !y ||
      x.commodity !== y.commodity ||
      x.units !== y.units ||
      x.value !== y.value ||
      x.quoteUnitCost !== y.quoteUnitCost
    )
      return false;
    if (
      x.book !== y.book &&
      (!equivalent ||
        !x.book ||
        !y.book ||
        scopeNeutralBook(x.book, x.commodity) !== scopeNeutralBook(y.book, y.commodity))
    )
      return false;
  }
}

function sameInventory(left: unknown, right: unknown, equivalent: boolean): boolean {
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const a = left as InventoryImage;
  const b = right as InventoryImage;
  return (
    a.worldEpoch === b.worldEpoch &&
    a.turn === b.turn &&
    sameStock(a.inputStock, b.inputStock, equivalent) &&
    sameStock(a.outputStock, b.outputStock, equivalent)
  );
}

export function compareProducerInventory(
  storedInventory: unknown,
  expectedInventory: unknown
): "exact" | "equivalent" | "different" {
  if (
    Object.is(storedInventory, expectedInventory) ||
    sameInventory(storedInventory, expectedInventory, false)
  )
    return "exact";
  return sameInventory(storedInventory, expectedInventory, true) ? "equivalent" : "different";
}

interface PhysicalVerification {
  /** Deterministic turn warnings for sectors whose owner drifted after the plan froze. */
  turnWarnings: string[];
  /** Frozen corporation account -> the corporation account that receives its cash. */
  cashRedirect: Map<string, string>;
  capacities: ReadonlyMap<string, ClosingCapacity>;
  results: ReadonlyMap<string, SettledEconomyResult["producers"][number]>;
  closingInventories: ReturnType<typeof indexClosingProducers>["closingInventories"];
  openingSectors: Map<string, CorporateSector>;
}

async function verifyPhysicalTargets(
  db: Db,
  frozen: FrozenProducerTurn,
  { plans, capacities }: ReturnType<typeof validateTargets>
): Promise<PhysicalVerification> {
  const turn = frozen.request.turn;
  // Projected reads verify sectors and frozen owners before any cash lands.
  const sectors = corporateSectorsCollection(db);
  const sectorObjectIds: ObjectId[] = new Array(frozen.targets.length);
  const seenCorpIds = new Set<string>();
  const corpObjectIds: ObjectId[] = [];
  const addCorp = (id: string) => {
    if (seenCorpIds.has(id)) return;
    seenCorpIds.add(id);
    corpObjectIds.push(new ObjectId(id));
  };
  for (let i = 0; i < frozen.targets.length; i++) {
    sectorObjectIds[i] = new ObjectId(frozen.targets[i].sectorId);
    addCorp(frozen.targets[i].corporationId);
  }
  for (let i = 0; i < frozen.bindings.length; i++) {
    const binding = frozen.bindings[i];
    if (binding.kind === "corporation") addCorp(binding.corporationId);
  }
  const [existing, corporations] = await Promise.all([
    readSectorSnapshots(
      sectors.find<Buffer>(
        { _id: { $in: sectorObjectIds } },
        {
          raw: true,
          projection: {
            _id: 1,
            corporationId: 1,
            "producerSettlement.worldEpoch": 1,
            "producerSettlement.turn": 1,
            capitalStock: 1,
            capacityBookAnchor: 1,
            buildQueue: 1,
            producerCapacity: 1,
            sectorType: 1,
            producerInventory: 1,
            producerZeroSalesTurns: 1,
            fundedLowSaleTurns: 1,
            mothballed: 1,
            strategyId: 1,
          },
          batchSize: 10000,
        }
      )
    ),
    corporationsCollection(db)
      .find({ _id: { $in: corpObjectIds } }, { projection: { _id: 1 }, batchSize: 5000 })
      .toArray(),
  ]);
  const byId = new Map<string, CorporateSector>();
  for (let i = 0; i < existing.length; i++) byId.set(existing[i]._id.toHexString(), existing[i]);
  const existingCorporations = new Set<string>();
  for (let i = 0; i < corporations.length; i++)
    existingCorporations.add(corporations[i]._id.toHexString());
  const { results, closingInventories } = indexClosingProducers(frozen);
  const turnWarnings: string[] = [];
  const ownersByFrozenOwner = new Map<string, Set<string>>();
  for (let i = 0; i < frozen.targets.length; i++) {
    const target = frozen.targets[i];
    const sector = byId.get(target.sectorId);
    const prior = sector?.producerSettlement;
    if (!sector || (prior && (prior.worldEpoch !== frozen.worldEpoch || prior.turn > turn)))
      throw new Error(
        `Producer receipt generation changed: sector ${target.sectorId} ${
          !sector
            ? "is missing"
            : `carries receipt ${prior?.worldEpoch}:${prior?.turn} at turn ${turn}`
        }`
      );
    const currentOwner = sector.corporationId.toHexString();
    // A surviving owner settles its frozen balance directly. Only a
    // dissolved owner needs all of its successors checked for agreement.
    if (!existingCorporations.has(target.corporationId)) {
      const owners = ownersByFrozenOwner.get(target.corporationId);
      if (owners) owners.add(currentOwner);
      else ownersByFrozenOwner.set(target.corporationId, new Set([currentOwner]));
    }
    if (currentOwner !== target.corporationId) {
      // Ownership drift is not a settlement error. The plan froze this turn's cash with the then-owner, and the physical receipt belongs to the sector document keyed by id. The new owner takes over next turn, so spin-offs, sales and takeovers never block the turn.
      turnWarnings.push(
        `producer settlement booked sector ${target.sectorId} for frozen owner ${target.corporationId}, now owned by ${currentOwner}`
      );
    }
    const state =
      prior?.turn === turn
        ? publishedCapacity(frozen, target, capacities.get(target.producerId)!).state
        : target.capacity;
    if (
      sector.producerCapacity?.worldEpoch !== frozen.worldEpoch ||
      sector.producerCapacity.turn !== state.completedTurn ||
      !samePhysicalImage(sector, state)
    )
      throw new Error(
        `Producer physical opening changed or was not reconciled: sector ${target.sectorId} (capacity ${sector.producerCapacity?.worldEpoch === frozen.worldEpoch ? `turn ${sector.producerCapacity?.turn} vs ${state.completedTurn}` : "other world"}, stock ${sector.capitalStock} vs ${state.ownedDailyUnits}, queue ${(sector.buildQueue ?? []).length} vs ${(state.buildQueue ?? []).length})`
      );
    // A store plans with no output stock (it sells nothing of its own), so a
    // leftover output row on a store must not stop the turn. The check ignores
    // it; the receipt write still matches the stored image and then clears it.
    const storedInventory = sector.producerInventory;
    const storeLeftover =
      target.plantType.sectorType === "retail" && (storedInventory?.outputStock?.length ?? 0) > 0;
    const comparableInventory =
      storeLeftover && storedInventory ? { ...storedInventory, outputStock: [] } : storedInventory;
    // Validation established a unique target and plan for each producer.
    // Read the opening stock in place, at that plant's own generation.
    const plan = plans.get(target.producerId)!;
    const expectedInventory =
      prior?.turn === turn
        ? closingInventories.get(target.producerId)
        : {
            worldEpoch: frozen.worldEpoch,
            turn: target.capacity.completedTurn ?? turn - 1,
            inputStock: plan.inputStock,
            outputStock: plan.outputStock,
          };
    const inventoryMatch = compareProducerInventory(comparableInventory, expectedInventory);
    if (inventoryMatch === "different")
      throw new Error(
        `Producer inventory opening changed or was not reconciled: sector ${target.sectorId}`
      );
    if (sector.sectorType !== target.plantType.sectorType)
      throw new Error("Producer physical plant type changed");
  }
  const cashRedirect = new Map<string, string>();
  for (const [frozenOwner, currentOwners] of ownersByFrozenOwner) {
    // A dissolved owner's credit has no account to land in and the producer market
    // has no treasury or write-off fallback, so book it to the corporation that
    // took over its sectors. Only valid when every sector moved to one corporation
    // already settling this turn; otherwise the cash has nowhere to go.
    if (currentOwners.size !== 1)
      throw new Error(`Dissolved producer owner ${frozenOwner} has no single cash target`);
    const currentOwner = currentOwners.values().next().value!;
    const frozenBinding = frozen.bindings.find(
      (binding) => binding.kind === "corporation" && binding.corporationId === frozenOwner
    );
    const currentBinding = frozen.bindings.find(
      (binding) => binding.kind === "corporation" && binding.corporationId === currentOwner
    );
    if (!currentBinding || !existingCorporations.has(currentOwner))
      throw new Error(`Dissolved producer owner ${frozenOwner} has nowhere to book its cash`);
    if (frozenBinding) cashRedirect.set(frozenBinding.accountId, currentBinding.accountId);
  }
  return {
    turnWarnings,
    cashRedirect,
    capacities,
    results,
    closingInventories,
    openingSectors: byId,
  };
}

/**
 * Retarget the frozen owner's account balance change at the account that now
 * owns its sectors. Opening balances are untouched, so the corporation write
 * guard still sees the current owner's stored cash; only the closing change
 * moves. Payables follow the same debtor so no claim is dropped.
 */
function redirectFrozenOwnerCash(
  frozen: FrozenProducerTurn,
  cashRedirect: ReadonlyMap<string, string>
): FrozenProducerTurn {
  if (cashRedirect.size === 0) return frozen;
  const opening = new Map(frozen.request.accounts.map((account) => [account.id, account.cash]));
  const closing = new Map(frozen.result.accounts.map((account) => [account.id, account.cash]));
  const changes = new Map<string, number>();
  const witnessed = frozen.result.cashChanges
    ? producerCashChangeMap(frozen.result.cashChanges)
    : null;
  for (const [from, to] of cashRedirect) {
    const change = witnessed?.get(from) ?? closing.get(from)! - opening.get(from)!;
    changes.set(to, (changes.get(to) ?? 0) + change);
  }
  const accounts = (
    rows: readonly { id: string; cash: number }[],
    applyChange: boolean
  ): { id: string; cash: number }[] =>
    rows
      .filter((row) => !cashRedirect.has(row.id))
      .map((row) =>
        applyChange ? { ...row, cash: row.cash + (changes.get(row.id) ?? 0) } : { ...row }
      );
  const claims = (rows: readonly ProducerPayable[]): ProducerPayable[] =>
    rows.map((claim) =>
      cashRedirect.has(claim.debtorAccountId)
        ? { ...claim, debtorAccountId: cashRedirect.get(claim.debtorAccountId)! }
        : claim
    );
  const redirected = witnessed
    ? new ProducerCashChanges([...opening.keys()].filter((id) => !cashRedirect.has(id)))
    : null;
  if (redirected)
    for (const [id, change] of witnessed!) redirected.add(cashRedirect.get(id) ?? id, change);
  const redirectedOpening = accounts(frozen.request.accounts, false);
  const redirectedClosing = accounts(frozen.result.accounts, true);
  const redirectedChanges = redirected?.rows();
  return {
    ...frozen,
    bindings: frozen.bindings.filter((binding) => !cashRedirect.has(binding.accountId)),
    request: {
      ...frozen.request,
      accounts: redirectedOpening,
      payables: claims(frozen.request.payables ?? []),
    },
    result: {
      ...frozen.result,
      ...(redirectedChanges ? { cashChanges: redirectedChanges } : {}),
      accounts: redirectedChanges
        ? closingProducerCash(redirectedOpening, redirectedChanges, redirectedClosing)
        : redirectedClosing,
      payables: claims(frozen.result.payables),
      payablePayments: frozen.result.payablePayments.map((payment) =>
        cashRedirect.has(payment.debtorAccountId)
          ? {
              ...payment,
              debtorAccountId: cashRedirect.get(payment.debtorAccountId)!,
            }
          : payment
      ),
    },
  };
}

export async function assertProducerTurnFence(
  db: Db,
  worldEpoch: string,
  turn: number
): Promise<void> {
  const state = await gameStateCollection<{
    _id: string;
    worldEpochId?: string;
    isActive?: boolean;
    isProcessing?: boolean;
    processingKind?: string | null;
    processingTargetTurn?: number;
  }>(db).findOne(
    { _id: "current" },
    {
      projection: {
        worldEpochId: 1,
        isActive: 1,
        isProcessing: 1,
        processingKind: 1,
        processingTargetTurn: 1,
      },
    }
  );
  if (
    state?.worldEpochId !== worldEpoch ||
    state.isActive !== true ||
    state.isProcessing !== true ||
    state.processingKind !== "turn" ||
    state.processingTargetTurn !== turn
  )
    throw new Error("Producer settlement requires the matching active turn fence");
}

/**
 * A retry uses the original complete receipt, including its native cash guards.
 * Current prices, policy changes or partially applied cash never re-quote it.
 * This shell is called inside the corporation phase's exclusive turn fence.
 */
/** One closing transfer between two bound accounts, anchor units. */
export interface SettlementCloseTransfer {
  reason: string;
  fromAccountId: string;
  toAccountId: string;
  amountAnchor: number;
}

/** Transfers settled with the market in the same receipt, plus what the caller wants kept. */
export interface SettlementClose {
  transfers: SettlementCloseTransfer[];
  meta?: Record<string, unknown>;
}

export type SettledEconomyResult = EconomyResult & {
  close?: SettlementClose;
  sectorTailCoalesced?: boolean;
  sectorWritesCoalesced?: boolean;
  publishedSectors?: CorporateSector[];
  /**
   * Frozen planning-limit and ownership warnings,
   * for the corporation host to forward to the turn warning channel.
   */
  turnWarnings?: string[];
};

function withPublicationMetadata(
  result: SettledEconomyResult,
  fields: SectorTailFields | undefined,
  sectors?: CorporateSector[]
): SettledEconomyResult {
  Object.defineProperties(result, {
    sectorTailCoalesced: { value: fields !== undefined },
    sectorWritesCoalesced: { value: fields?.idleSectorPublication !== undefined },
    ...(sectors ? { publishedSectors: { value: sectors } } : {}),
  });
  return result;
}

/**
 * Apply closing transfers to the settled account balances before the receipt
 * is frozen. Transfers stay between bound accounts and sum to zero, so the
 * settlement still publishes, and witnesses, one balanced set of balance
 * changes: distributions and support land with the market in one write
 * instead of thousands of separate money moves.
 */
export function applySettlementClose(
  result: EconomyResult,
  close: SettlementClose,
  boundAccountIds: ReadonlySet<string>
): SettledEconomyResult {
  const cash = new Map<string, number>();
  for (let i = 0; i < result.accounts.length; i++) {
    const a = result.accounts[i];
    cash.set(a.id, a.cash);
  }
  const changes = result.cashChanges
    ? new ProducerCashChanges(cash.keys(), result.cashChanges)
    : null;
  const closeChanges = changes ? new ProducerCashChanges(cash.keys()) : null;
  for (const t of close.transfers) {
    if (!Number.isFinite(t.amountAnchor) || t.amountAnchor < 0)
      throw new Error(`Invalid closing transfer ${t.reason}`);
    if (!boundAccountIds.has(t.fromAccountId) || !boundAccountIds.has(t.toAccountId))
      throw new Error(`Closing transfer ${t.reason} names an unbound account`);
    const fromCash = cash.get(t.fromAccountId);
    if (fromCash === undefined) throw new Error("Closing transfer source has no balance");
    cash.set(t.fromAccountId, fromCash - t.amountAnchor);
    cash.set(t.toAccountId, (cash.get(t.toAccountId) ?? 0) + t.amountAnchor);
    changes?.transfer(t.fromAccountId, t.toAccountId, t.amountAnchor);
    closeChanges?.transfer(t.fromAccountId, t.toAccountId, t.amountAnchor);
  }
  const overdrawn: ProducerCashOverdraw[] = [];
  const reported: { id: string; cash: number }[] = [];
  for (const [id, value] of cash) {
    if (value < -1e-6) {
      const opening = result.accounts.find((a) => a.id === id)?.cash ?? 0;
      overdrawn.push({
        accountId: id,
        openingLocal: opening,
        debitLocal: Math.max(0, opening - value),
        currency: "anchor",
      });
    }
    reported.push({ id, cash: Math.max(0, value) });
  }
  if (overdrawn.length > 0) throw new ProducerCashOverdrawError(overdrawn);
  return {
    ...result,
    accounts: closeChanges
      ? closingProducerCash(result.accounts, closeChanges.rows(), reported)
      : reported,
    ...(changes ? { cashChanges: changes.rows() } : {}),
    close,
  };
}

/**
 * Parts of the economy step, named as pieces of `producerMarket.advanceEconomy`
 * so a slow turn shows which pass or the final clearing took the time.
 */
function recordEconomyBreakdown(timings: StageTimings): void {
  const part = (key: string) => (typeof timings[key] === "number" ? (timings[key] as number) : 0);
  recordPhaseSubstep("producerMarket.advanceEconomy.setup", part("economySetupMs"));
  for (const stage of [
    "finalClearing",
    "spilloverClearing",
    "residualClearing",
    "billing",
    "attribution",
    "results",
  ])
    recordPhaseSubstep(`producerMarket.advanceEconomy.${stage}`, part(`${stage}Ms`));
  recordPhaseSubstep("producerMarket.advanceEconomy.planningPasses", 0, part("planningPasses"));
  const passes = Array.isArray(timings.planningPassMs) ? timings.planningPassMs : [];
  passes.forEach((ms, i) =>
    recordPhaseSubstep(`producerMarket.advanceEconomy.pass${String(i + 1).padStart(2, "0")}`, ms)
  );
  const changed = Array.isArray(timings.planningPassChangedSites)
    ? timings.planningPassChangedSites
    : [];
  // Sites still moving per pass, kept in the call count of a zero-time step.
  changed.forEach((sites, i) =>
    recordPhaseSubstep(
      `producerMarket.advanceEconomy.pass${String(i + 1).padStart(2, "0")}.changedSites`,
      0,
      sites
    )
  );
}

const preparedCapacityTransitions = new WeakMap<
  ProducerSectorTarget,
  { turn: number; activeFraction: number; closing: ReturnType<typeof advanceProducerCapacity> }
>();

/** Keep the prepared transition in memory so it cannot change the frozen target or its digest. */
export function rememberProducerCapacityTransition(
  target: ProducerSectorTarget,
  turn: number,
  activeFraction: number,
  closing: ReturnType<typeof advanceProducerCapacity>
): void {
  preparedCapacityTransitions.set(target, { turn, activeFraction, closing });
}

export async function settleProducerTurn(
  db: Db,
  input: {
    worldEpoch: string;
    production: ProducerTurnProduction;
    /** Cooperative market budget; a clearing pass and final settlement are never interrupted. */
    planningBudgetMs?: number;
    /** Compute and receipt-preparation ceiling; expiry stops before claiming or moving cash. */
    executionBudgetMs?: number;
    bindings: readonly ProducerCashBinding[];
    targets: readonly ProducerSectorTarget[];
    /** Closing transfers computed from the settled market, frozen with it. */
    close?: (result: EconomyResult) => SettlementClose;
    sectorTailFields?: (
      result: SettledEconomyResult,
      openingSectors: ReadonlyMap<string, CorporateSector>,
      targets: readonly ProducerSectorTarget[],
      capacities: readonly { producerId: string; closing: ClosingCapacity }[],
      producers: PhysicalVerification["results"]
    ) => SectorTailFields;
    /** Timing-only sink the caller may read afterwards; never part of the receipt or digest. */
    stageTimingsMs?: StageTimings;
    deferTradeReceiptArchival?: boolean;
    defer?: (label: string, run: () => Promise<void>) => void;
  }
): Promise<SettledEconomyResult> {
  const timings: StageTimings = input.stageTimingsMs ?? {};
  const phaseSteps = substepMarker();
  const startedAt = performance.now();
  const clock = stageClock(timings);
  const turn = input.production.turn;
  const key = JSON.stringify([input.worldEpoch, turn]);
  await assertProducerTurnFence(db, input.worldEpoch, turn);
  const turns = producerEconomyTurnsCollection<ProducerTurnRecord>(db);
  let record = await turns.findOne({ _id: key });
  clock.lap("fenceAndLookupMs");
  let claimedPayload: FrozenProducerTurn | undefined;
  let claimedVerification: Awaited<ReturnType<typeof verifyPhysicalTargets>> | undefined;
  let claimedCash: ReturnType<typeof cashWithLedger> | undefined;
  if (!record) {
    const started = performance.now();
    if (
      input.executionBudgetMs != null &&
      (!Number.isFinite(input.executionBudgetMs) || input.executionBudgetMs <= 0)
    )
      throw new Error("Invalid producer execution budget");
    const checkBudget = () => {
      if (input.executionBudgetMs != null && performance.now() - started >= input.executionBudgetMs)
        throw new Error(
          `Producer market execution deadline exceeded before settlement (stage timings ms: ${JSON.stringify(roundStageTimings(timings))})`
        );
    };
    await verifyOpeningProducerPayables(db, {
      worldEpoch: input.worldEpoch,
      turn,
      bindings: input.bindings,
      payables: input.production.payables ?? [],
    });
    clock.lap("verifyOpeningPayablesMs");
    const plans = new Map(input.production.producers.map((plan) => [plan.id, plan]));
    const capacities = input.targets.map((target) => {
      const plan = plans.get(target.producerId);
      if (!plan) throw new Error("Missing physical producer plan");
      const prepared = preparedCapacityTransitions.get(target);
      return {
        producerId: target.producerId,
        closing:
          prepared?.turn === turn && Object.is(prepared.activeFraction, plan.activeFraction)
            ? prepared.closing
            : advanceProducerCapacity({
                state: target.capacity,
                turn,
                activeFraction: plan.activeFraction,
                operatingRecipeRatio: target.operatingRecipeRatio,
                recessionCapacityFactor: target.recessionCapacityFactor,
              }),
      };
    });
    const targets = input.targets.every(
      (target) =>
        preparedCapacityTransitions.has(target) &&
        target.capacity.buildQueue.length <= MAX_INLINE_RECEIPT_ROWS
    )
      ? markTrustedPlainRows(input.targets)
      : input.targets;
    const capacityByProducer = new Map(capacities.map((row) => [row.producerId, row.closing]));
    if (
      capacities.every(({ closing }) => closing.state.buildQueue.length <= MAX_INLINE_RECEIPT_ROWS)
    )
      markTrustedPlainRows(capacities);
    const producers = input.production.producers.map((plan) => ({
      ...plan,
      capacityUnits: capacityByProducer.get(plan.id)?.capacityUnits ?? NaN,
    }));
    if (
      producers.every(
        (plan) =>
          plan.inputs.length <= MAX_INLINE_RECEIPT_ROWS &&
          plan.outputs.length <= MAX_INLINE_RECEIPT_ROWS &&
          plan.inputStock.length <= MAX_INLINE_RECEIPT_ROWS &&
          plan.outputStock.length <= MAX_INLINE_RECEIPT_ROWS
      )
    )
      markTrustedPlainRows(producers);
    const production: EconomyInput = { ...input.production, producers };
    clock.lap("capacityMs");
    const electricityPassLimit = production.maximumPlanningPasses;
    const boundAccountIds = input.close
      ? new Set(input.bindings.map((b) => b.accountId))
      : undefined;
    // Freeze one market run. Runs again at most once, below, with the
    // companies a first run would overdraw kept out of buying.
    const freeze = async () => {
      const runStarted = performance.now();
      // Recovery needs opening balances, producer stocks, payables, and host background orders.
      const frozenRequest: EconomyInput = {
        turn: production.turn,
        accounts: production.accounts,
        payables: production.payables,
        producers: production.producers,
        protectedOperatingReserves: production.protectedOperatingReserves,
        externalOffers: production.externalOffers,
        externalOrders: production.externalOrders,
        maximumPlanningPasses: production.maximumPlanningPasses,
      };
      const payload: FrozenProducerTurn = {
        version: 1,
        createdAt: new Date().toISOString(),
        worldEpoch: input.worldEpoch,
        request: frozenRequest,
        bindings: input.bindings,
        targets,
        capacities,
        result: (() => {
          phaseSteps.mark("producerMarket.prepare");
          const market = advanceProducerEconomy(
            production,
            input.planningBudgetMs == null && input.executionBudgetMs == null
              ? undefined
              : {
                  maximumElapsedMs: input.planningBudgetMs ?? Number.MAX_VALUE,
                  elapsedMs: () => performance.now() - runStarted,
                  checkBudget,
                },
            timings
          );
          phaseSteps.mark("producerMarket.advanceEconomy");
          recordEconomyBreakdown(timings);
          clock.lap("advanceEconomyMs"); // total; the economy's own stages are itemised by advanceProducerEconomy
          // Freeze the actual pass count so offline replay does not need a clock.
          // The requested ceiling and stop reason remain in the diagnostics.
          if (market.planning) {
            production.maximumPlanningPasses = market.planning.passes;
            frozenRequest.maximumPlanningPasses = market.planning.passes;
          }
          return input.close
            ? applySettlementClose(market, input.close(market), boundAccountIds!)
            : market;
        })(),
      };
      clock.lap("closeMs");
      phaseSteps.mark("producerMarket.close");
      const electricityReport = compareElectricity(
        production,
        payload.result,
        input.targets,
        electricityPassLimit
      );
      clock.lap("electricityComparisonMs");
      phaseSteps.mark("producerMarket.electricityComparison");
      const validated = validateTargets(payload);
      clock.lap("validateTargetsMs");
      phaseSteps.mark("producerMarket.validateTargets");
      // The market is fully computed here. The execution deadline guards the
      // expensive clearing only: encoding and staging a finished receipt must not
      // discard it, because a retry recomputes the same market against the same
      // ceiling. The phase timeout still bounds this tail and keeps late completion.
      const verificationPromise = verifyPhysicalTargets(db, payload, validated);
      const tail = verificationPromise.then((verification) => {
        const { openingSectors } = verification;
        const fields = input.sectorTailFields?.(
          payload.result,
          openingSectors,
          payload.targets,
          payload.capacities,
          verification.results
        );
        if (!fields?.idleSectorPublication) return fields;
        const { sectorIds, openingTurn, buildFactor } = fields.idleSectorPublication;
        if (sectorIds) {
          const targetIds = new Set(payload.targets.map((t) => t.sectorId));
          const kept = sectorIds.split(",").filter((id) => !targetIds.has(id));
          fields.idleSectorPublication = { sectorIds: kept.join(","), openingTurn };
        } else fields.idleSectorPublication = { sectorIds, openingTurn };
        coalesceFundedBuilds(fields, payload, verification, buildFactor);
        return fields;
      });
      let stageMs = 0;
      let activeStages = 0;
      let stageStarted = 0;
      const syncPayload =
        input.deferTradeReceiptArchival && input.defer ? buildSyncFrozenPayload(payload) : payload;
      const encoding = encodeReceiptAsync(syncPayload, undefined, {
        timings,
        trustedPlain: true,
        stageBatchSize: 64,
        sectorTailFields: tail,
        onCompressedBatch: async (chunks) => {
          if (activeStages++ === 0) stageStarted = performance.now();
          try {
            await stageReceiptChunks(db, chunks);
          } finally {
            if (--activeStages === 0) stageMs += performance.now() - stageStarted;
          }
        },
      });
      const [verifiedTail, encodedReceipt] = await Promise.allSettled([tail, encoding]);
      if (verifiedTail.status === "rejected") throw verifiedTail.reason;
      if (encodedReceipt.status === "rejected") throw encodedReceipt.reason;
      const verification = await verificationPromise;
      const encoded = encodedReceipt.value;
      const sectorTail = verifiedTail.value;
      if (sectorTail !== undefined) payload.sectorTailFields = sectorTail;
      phaseSteps.mark("producerMarket.encodeReceipt");
      clock.lap("encodeReceiptMs");
      const candidate: ProducerTurnRecord = {
        _id: key,
        worldEpoch: input.worldEpoch,
        turn,
        status: "frozen",
        ...(production.electricityNetwork
          ? { electricityNetwork: production.electricityNetwork }
          : {}),
        ...(electricityReport ? { electricityReport } : {}),
        digest: encoded.digest,
        payload: encoded.payload,
        targetSectorIds: targets.map((target) => target.sectorId),
      };
      // Validate native balances and restricted cash targets before claiming any receipt.
      return { payload, candidate, verification, stageMs };
    };
    const isolationWarnings: string[] = [];
    let frozenRun: Awaited<ReturnType<typeof freeze>> | undefined;
    let precomputedCash: ReturnType<typeof cashWithLedger>;
    try {
      frozenRun = await freezeWithOperatingReserveRecovery(production, freeze, isolationWarnings);
      precomputedCash = cashWithLedger(
        redirectFrozenOwnerCash(frozenRun.payload, frozenRun.verification.cashRedirect),
        frozenRun.candidate.digest
      );
    } catch (error) {
      if (!(error instanceof ProducerCashOverdrawError)) throw error;
      // One company's bad cash result must not stop every player's turn. Keep
      // the accounts it names (and any dissolved owners booked onto them) out
      // of buying and clear again; a second failure stops the turn as before.
      const named = new Set(error.overdrawn.map((o) => o.accountId));
      if (frozenRun) {
        for (const [from, to] of frozenRun.verification.cashRedirect)
          if (named.has(to)) named.add(from);
      }
      production.excludedBuyerAccounts = [
        ...new Set([...(production.excludedBuyerAccounts ?? []), ...named]),
      ].sort();
      production.maximumPlanningPasses = electricityPassLimit;
      isolationWarnings.push(
        `producer settlement isolated ${named.size} account(s) after a cash overdraw; they bought nothing this turn and need review: ${error.message}`
      );
      logger.warn("Producer Settlement", `turn ${turn}: ${isolationWarnings.at(-1)}`);
      frozenRun = await freezeWithOperatingReserveRecovery(production, freeze, isolationWarnings);
      precomputedCash = cashWithLedger(
        redirectFrozenOwnerCash(frozenRun.payload, frozenRun.verification.cashRedirect),
        frozenRun.candidate.digest
      );
    }
    const { payload, candidate, verification } = frozenRun;
    candidate.settlementWarnings = [
      ...isolationWarnings,
      ...verification.turnWarnings,
      ...producerPlanningWarnings(payload.result.planning),
    ];
    clock.lap("verifyPhysicalAndCashMs");
    addStageTiming(timings, "stageChunksMs", frozenRun.stageMs);
    try {
      await turns.insertOne(candidate);
      record = candidate;
      claimedPayload = payload;
      claimedVerification = verification;
      claimedCash = precomputedCash;
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === 11000))
        throw error;
      record = await turns.findOne({ _id: key });
      if (!record) throw new Error("Missing claimed producer receipt");
    }
    clock.lap("insertReceiptMs");
    phaseSteps.mark("producerMarket.verifyStageClaim");
  }
  const frozen = claimedPayload ?? (await readFrozen(db, record));
  if (
    frozen.worldEpoch !== input.worldEpoch ||
    frozen.request.turn !== turn ||
    (record.status !== "frozen" && record.status !== "settled")
  )
    throw new Error("Invalid frozen producer turn");
  if (record.status === "settled")
    return withPublicationMetadata(
      { ...frozen.result, turnWarnings: record.settlementWarnings ?? [] },
      frozen.sectorTailFields
    );
  let verification = claimedVerification;
  if (!verification) {
    // A competing claim or retry has its own receipt and must be checked afresh.
    const validated = validateTargets(frozen);
    clock.lap("validateTargetsMs");
    verification = await verifyPhysicalTargets(db, frozen, validated);
  } else clock.lap("validateTargetsMs");
  clock.lap("verifyPhysicalAgainMs");
  const prepared = redirectFrozenOwnerCash(frozen, verification.cashRedirect);
  const sectors = corporateSectorsCollection(db);
  const { capacities, closingInventories, results } = verification;
  // Prepare the caller's sector images alongside the writes. A replay has
  // no caller to hydrate. Only expose the images after every batch matches.
  const publishedSectors = claimedPayload
    ? new Array<CorporateSector>(frozen.targets.length)
    : undefined;
  let sectorsPublished: Promise<void> | undefined;
  let sectorsPublishStarted = 0;
  const startSectorsPublish = () => {
    if (sectorsPublished) return sectorsPublished;
    sectorsPublishStarted = performance.now();
    sectorsPublished = (async () => {
      // Only turn-owned absolute receipt fields are published here. Replaying a
      // completed batch changes no cash, stock quantity or user command field.
      // Targets have distinct sector _ids, so split large cohorts into bounded
      // concurrent bulk writes to overlap server and network time.
      const targets = frozen.targets;
      const SECTOR_WRITE_BATCH = 1_000;
      const laneCount = Math.min(12, Math.max(1, Math.ceil(targets.length / 500)));
      const laneSize = Math.ceil(targets.length / laneCount);
      const laneRanges = Array.from({ length: laneCount }, (_, lane) => ({
        start: lane * laneSize,
        end: Math.min(targets.length, (lane + 1) * laneSize),
      }));
      const producerCapacityObj = { worldEpoch: frozen.worldEpoch, turn };
      const openingSettlementOr = [
        { producerSettlement: { $exists: false } },
        {
          "producerSettlement.worldEpoch": frozen.worldEpoch,
          "producerSettlement.turn": { $lt: turn },
        },
      ];
      let matchedCount = 0;
      const writeSectorOps = (ops: Parameters<typeof sectors.bulkWrite>[0]) =>
        sectors.bulkWrite(ops, { ordered: false });
      await runInLanes(laneRanges, laneCount, async ({ start: laneStart, end: laneEnd }) => {
        for (let start = laneStart; start < laneEnd; start += SECTOR_WRITE_BATCH) {
          const end = Math.min(start + SECTOR_WRITE_BATCH, laneEnd);
          const ops = new Array(end - start);
          for (let offset = 0; offset < ops.length; offset++) {
            const target = targets[start + offset];
            const closing = publishedCapacity(frozen, target, capacities.get(target.producerId)!);
            const sector = verification.openingSectors.get(target.sectorId)!;
            const liveQueue = sector.buildQueue;
            const includeQueue = !sameBuildQueue(liveQueue, closing.state.buildQueue);
            const tailEntry = frozen.sectorTailFields?.[target.sectorId];
            const settled = {
              "producerSettlement.worldEpoch": frozen.worldEpoch,
              "producerSettlement.turn": turn,
              "producerCapacity.turn": turn,
              capitalStock: closing.state.ownedDailyUnits,
              capacityBookAnchor: closing.state.paidBookAnchor,
              "producerInventory.turn": turn,
            };
            const opening = {
              "producerCapacity.turn": target.capacity.completedTurn,
              capitalStock: target.capacity.ownedDailyUnits,
              capacityBookAnchor: target.capacity.paidBookAnchor,
              "producerInventory.turn": target.capacity.completedTurn,
              $or: openingSettlementOr,
            };
            const whole = closing.state.wholePlants;
            const fields: Record<string, unknown> = {
              capitalStock: closing.state.ownedDailyUnits,
              capacityBookAnchor: closing.state.paidBookAnchor,
              ...(whole
                ? {
                    plantCount: Math.round(closing.state.ownedDailyUnits / whole.plantUnits),
                    plantUnitRemainder: whole.creditUnits,
                    plantWearUnits: whole.wearUnits,
                  }
                : seedPlantLedger(target.plantType, closing.state.ownedDailyUnits)),
              constructionInProgressAnchor: closing.constructionInProgressAnchor,
              buildDeliverySettledTurn: closing.state.completedTurn,
              producerCapacity: producerCapacityObj,
              producerInventory: closingInventories.get(target.producerId),
              producerSettlement: {
                ...results.get(target.producerId)!,
                worldEpoch: frozen.worldEpoch,
                turn,
                ...(tailEntry?.["producerSettlement.zeroSalesCounted"] === true
                  ? { zeroSalesCounted: true }
                  : {}),
              },
            };
            if (includeQueue) fields.buildQueue = [...closing.state.buildQueue];
            if (tailEntry) {
              for (const tailKey in tailEntry) {
                if (
                  !Object.hasOwn(tailEntry, tailKey) ||
                  tailKey === "producerSettlement.zeroSalesCounted" ||
                  tailKey === "buildQueue" ||
                  tailKey === "buildAcceleratedAt" ||
                  tailKey === "materialCapexClosing"
                )
                  continue;
                fields[tailKey] = tailEntry[tailKey];
              }
              if (includeQueue && typeof tailEntry.buildAcceleratedAt === "string") {
                fields.updatedAt = new Date(tailEntry.buildAcceleratedAt);
              }
            }
            if (publishedSectors) {
              // The caller always receives the closing queue and acceleration
              // timestamp, even when the persisted queue needed no update.
              const accelerated = tailEntry?.buildAcceleratedAt;
              Object.assign(sector, fields);
              if (!includeQueue) sector.buildQueue = [...closing.state.buildQueue];
              if (!includeQueue && typeof accelerated === "string")
                sector.updatedAt = new Date(accelerated);
              publishedSectors[start + offset] = sector;
            }
            ops[offset] = {
              updateOne: {
                filter: {
                  _id: sector._id instanceof ObjectId ? sector._id : new ObjectId(target.sectorId),
                  "producerCapacity.worldEpoch": frozen.worldEpoch,
                  "producerInventory.worldEpoch": frozen.worldEpoch,
                  $or:
                    includeQueue && (tailEntry?.buildQueue || tailEntry?.materialCapexClosing)
                      ? [
                          { ...settled, buildQueue: closing.state.buildQueue },
                          { ...opening, buildQueue: liveQueue },
                        ]
                      : [settled, opening],
                },
                update: { $set: fields },
              },
            };
          }
          const published = await writeSectorOps(ops);
          matchedCount += published.matchedCount;
        }
      });
      if (matchedCount !== targets.length)
        throw new Error("Producer receipt publication lost its target");
    })().then(() =>
      addStageTiming(timings, "sectorBulkWriteMs", performance.now() - sectorsPublishStarted)
    );
    return sectorsPublished;
  };
  const cash = claimedCash ?? cashWithLedger(prepared, record.digest);
  clock.lap("settlePrepMs");
  const settled = await settleTransition(db, cash, {
    onCreditsAcknowledged: () => {
      void startSectorsPublish();
    },
  });
  clock.lap("settleTransitionMs");
  if (settled.status !== "applied" && settled.status !== "replayed")
    throw new Error(settled.error ?? "Producer cash settlement is incomplete");
  const publishStarted = performance.now();
  const payablesPublished = publishProducerPayables(db, {
    worldEpoch: frozen.worldEpoch,
    turn,
    bindings: prepared.bindings,
    openingPayables: prepared.request.payables ?? [],
    closingPayables: prepared.result.payables,
  }).then(() => addStageTiming(timings, "publishPayablesMs", performance.now() - publishStarted));
  const ensureSectorsPublished = startSectorsPublish();
  const idle = frozen.sectorTailFields?.idleSectorPublication;
  const published = await Promise.allSettled([
    payablesPublished,
    ensureSectorsPublished,
    idle?.sectorIds
      ? publishIdleProducerSectors(db, frozen.worldEpoch, turn, {
          ids: idle.sectorIds.split(","),
          openingTurn: idle.openingTurn,
        })
      : undefined,
  ]);
  for (const write of published) if (write.status === "rejected") throw write.reason;
  clock.lap("publishMs");
  // Only the call that froze this turn records timings; replays and resumes skip them.
  const stageTimingsMs = claimedPayload
    ? { ...roundStageTimings(timings), settleTotalMs: Math.round(performance.now() - startedAt) }
    : undefined;
  const turnPublished = turns.updateOne(
    { _id: key, digest: record.digest, status: "frozen" },
    {
      $set: {
        status: "settled",
        ...(stageTimingsMs ? { stageTimingsMs } : {}),
        settlementWarnings: [
          ...verification.turnWarnings,
          ...producerPlanningWarnings(frozen.result.planning),
        ],
      },
    }
  );
  const result: SettledEconomyResult = {
    ...frozen.result,
    turnWarnings: [
      ...verification.turnWarnings,
      ...producerPlanningWarnings(frozen.result.planning),
    ],
  };
  await turnPublished;
  maybeDeferTradeReceiptArchival(db, input, key, turn, claimedPayload);
  phaseSteps.mark("producerMarket.publish");
  return withPublicationMetadata(result, frozen.sectorTailFields, publishedSectors);
}

/** Recover before preparing a new turn from sectors that may already have advanced. */
export async function resumeProducerTurn(db: Db, input: { worldEpoch: string; turn: number }) {
  await assertProducerTurnFence(db, input.worldEpoch, input.turn);
  const record = await producerEconomyTurnsCollection<ProducerTurnRecord>(db).findOne({
    _id: JSON.stringify([input.worldEpoch, input.turn]),
  });
  if (!record) return null;
  const frozen = await readFrozen(db, record);
  const result = await settleProducerTurn(db, {
    worldEpoch: input.worldEpoch,
    production: frozen.request,
    bindings: frozen.bindings,
    targets: frozen.targets,
  });
  return {
    result,
    bindings: frozen.bindings,
    targets: frozen.targets,
    openingAccounts: frozen.request.accounts,
    request: frozen.request,
  };
}
