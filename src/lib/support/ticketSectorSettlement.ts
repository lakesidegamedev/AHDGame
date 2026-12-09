import type { Db } from "mongodb";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";
import { decodeReceipt } from "@/lib/market/producerMarket/receiptStorage";
import type {
  ProducerSectorTarget,
  SettledEconomyResult,
} from "@/lib/market/producerMarket/settlement";
import type { FundedRegionalBookRow } from "@/lib/market/producerMarket/fundedBookRules";

type Selection = { targets: ProducerSectorTarget[]; producers: SettledEconomyResult["producers"] };
type Envelope = {
  worldEpoch: string;
  request: { turn: number };
  targets: Selection["targets"];
  result: Pick<SettledEconomyResult, "producers">;
};

export async function ticketSectorSettlement(
  db: Db,
  epoch: string,
  turn: number,
  corporationId: string,
  sectorId: string
) {
  const record = await producerEconomyTurnsCollection<{
    _id: string;
    payload: string;
    digest: string;
    status: string;
  }>(db).findOne(
    { _id: JSON.stringify([epoch, turn]), status: "settled" },
    { projection: { payload: 1, digest: 1 } }
  );
  if (!record || !record.payload) return null;
  const selected = (await decodeReceipt(db, record, (root) => {
    const receipt = root as Envelope;
    if (receipt.worldEpoch !== epoch || receipt.request.turn !== turn)
      throw new Error("Settlement identity mismatch");
    return { targets: receipt.targets, producers: receipt.result.producers };
  })) as Selection;
  const target = selected.targets.find(
    (t) => t.sectorId === sectorId && t.corporationId === corporationId
  );
  const site = target && selected.producers.find((p) => p.id === target.producerId);
  if (!site) return null;
  const book = await producerMarketOutcomesCollection<{
    _id: string;
    regionalBuildBooks?: FundedRegionalBookRow[];
  }>(db).findOne({ _id: `${epoch}:${turn}` }, { projection: { regionalBuildBooks: 1 } });
  return {
    turn,
    unit: "settlement units per turn",
    products: site.products.map((p) => ({
      commodity: p.commodity,
      book: p.book,
      offered: p.offeredUnits,
      sold: p.soldUnits,
      ask: p.askingUnitPrice,
      revenue: p.revenue,
      unservedBy: p.unservedBy,
      region:
        book?.regionalBuildBooks?.find(
          (r) => `state:${r.stateId}` === p.book && r.commodity === p.commodity
        ) ?? null,
    })),
  };
}
