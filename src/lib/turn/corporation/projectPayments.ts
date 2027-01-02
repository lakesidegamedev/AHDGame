/** Recent research and retooling payments, for the companies that supply that work. */
import { ObjectId, type Db } from "mongodb";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import {
  PROJECT_SPEND_TURNS,
  type ProjectPayment,
} from "@/lib/market/producerMarket/companyServicesBuyerRules";

const DAY_MS = 86_400_000;
/** Bounds the scan of the type index. Longer than the spending window, so a pause loses nothing. */
const LOOKBACK_MS = 7 * DAY_MS;

export async function loadProjectPayments(
  db: Db,
  turn: number,
  countryByCorpId: ReadonlyMap<string, string>
): Promise<ProjectPayment[]> {
  const since = ObjectId.createFromTime(Math.floor((Date.now() - LOOKBACK_MS) / 1000));
  const rows = await financialTxLogCollection(db)
    .find(
      {
        type: { $in: ["corp_tech_unlock", "corp_sector_retool"] },
        _id: { $gte: since },
        turn: { $gte: turn - PROJECT_SPEND_TURNS, $lt: turn },
      },
      { projection: { _id: 0, subjectId: 1, turn: 1, anchorAmount: 1 } }
    )
    .toArray();
  return rows.flatMap((row) => {
    const countryId = countryByCorpId.get(row.subjectId?.toString() ?? "");
    const amountAnchor = -(row.anchorAmount ?? 0);
    return countryId && amountAnchor > 0 ? [{ countryId, turn: row.turn, amountAnchor }] : [];
  });
}
