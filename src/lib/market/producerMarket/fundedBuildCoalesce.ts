import type { CorporateSector } from "@/lib/db/types/corporation";
import { fundedShortageBuildOps } from "@/lib/turn/corporation/sectorTurn/shortageBuildSpeedup";
import { bookPressure, plantPressure } from "./shortageGrowthRules";
import type {
  ClosingCapacity,
  FrozenProducerTurn,
  PhysicalVerification,
  SectorTailFields,
} from "./settlement";

const bookPressureByOutcomes = new WeakMap<readonly object[], Map<string, number>>();

/** Shared map view of bookPressure for one immutable settled outcome array. */
export function fundedBookPressureMap(
  outcomes: readonly {
    commodity: string;
    book: string;
    requestedUnits: number;
    deliveredUnits: number;
    spilloverRequestedUnits?: number;
  }[]
): Map<string, number> {
  const cached = bookPressureByOutcomes.get(outcomes);
  if (cached) return cached;
  const pressure = new Map(Object.entries(bookPressure(outcomes)));
  bookPressureByOutcomes.set(outcomes, pressure);
  return pressure;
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

export function coalesceFundedBuilds(
  fields: SectorTailFields,
  frozen: FrozenProducerTurn,
  { openingSectors, capacities, results }: PhysicalVerification,
  factor: number | undefined
) {
  if (!(typeof factor === "number" && factor > 0 && factor < 1)) return;
  const turn = frozen.request.turn;
  const now = new Date(frozen.createdAt);
  const candidates: Array<{
    target: FrozenProducerTurn["targets"][number];
    queue: ClosingCapacity["state"]["buildQueue"];
    opening: CorporateSector;
  }> = [];
  for (let i = 0; i < frozen.targets.length; i++) {
    const target = frozen.targets[i];
    const materialQueue = (
      fields[target.sectorId]?.materialCapexClosing as
        { buildQueue?: ClosingCapacity["state"]["buildQueue"] } | undefined
    )?.buildQueue;
    const queue = materialQueue ?? capacities.get(target.producerId)!.state.buildQueue;
    if (
      queue.some(
        (order) =>
          order.accelerated !== true &&
          (order.capexMode === "material_v1" || order.onlineTurn > turn + 1)
      )
    )
      candidates.push({ target, queue, opening: openingSectors.get(target.sectorId)! });
  }
  if (!candidates.length) return;
  const pressure = fundedBookPressureMap(frozen.result.orderOutcomes ?? []);
  const buildCandidates: Array<{
    _id: unknown;
    mothballed?: boolean | null;
    buildQueue: ClosingCapacity["state"]["buildQueue"];
    pressure: number | undefined;
  }> = [];
  for (const { target, queue, opening } of candidates) {
    if (!queue.some((order) => order.accelerated !== true && order.onlineTurn > turn + 1)) continue;
    const producer = results.get(target.producerId);
    buildCandidates.push({
      _id: opening._id,
      mothballed: opening.mothballed,
      buildQueue: queue,
      pressure: producer ? plantPressure(producer.products, pressure) : undefined,
    });
  }
  if (!buildCandidates.length) return;
  const allOps = fundedShortageBuildOps({
    sectors: buildCandidates,
    currentTurn: turn,
    factor,
    now,
  });
  const opsBySector = new Map<string, ReturnType<typeof fundedBuildOps>>();
  for (const op of allOps) {
    const id = String(op.updateOne.filter._id);
    const rows = opsBySector.get(id);
    if (rows) rows.push(op);
    else opsBySector.set(id, [op]);
  }
  for (const { target, queue, opening } of candidates) {
    const ops = opsBySector.get(String(opening._id));
    if (!ops?.length) continue;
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
