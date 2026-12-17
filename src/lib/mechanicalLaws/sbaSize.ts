import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import {
  corpCapitalToAnchor,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { smallBusinessRanks, type SmallBusinessRank } from "./rules";

type Peer = Pick<
  Corporation,
  | "_id"
  | "countryId"
  | "countryOwnerId"
  | "ownershipState"
  | "ceoType"
  | "ceoVacant"
  | "caretakerCeo"
  | "liquidCurrencyCode"
  | "sharePrice"
  | "totalShares"
>;
export function rankSbaCompanies(
  companies: readonly Peer[],
  rates: ReadonlyMap<CurrencyCode, number>,
  onlyId?: string
) {
  const rows = [];
  for (const c of companies) {
    if (isStateOwned(c) || c.ceoVacant || c.caretakerCeo) continue;
    const currency = resolveCorpLiquidCurrencyCode(c);
    const fx = currency && rates.get(currency);
    if (!fx || fx <= 0 || !Number.isFinite(fx)) continue;
    const cap = getRoundedPublicMarketCap(c, c.totalShares ?? 10_000_000);
    const group: SmallBusinessRank["group"] = c.ceoType === "npp" ? "npp" : "player";
    rows.push({ id: c._id.toString(), group, capAnchor: corpCapitalToAnchor(cap, currency, fx) });
  }
  return smallBusinessRanks(rows, onlyId);
}

export async function loadSbaRanks(db: Db, group: SmallBusinessRank["group"], onlyId?: string) {
  const [rows, rates] = await Promise.all([
    corporationsCollection(db)
      .find(
        {
          ceoType: group === "npp" ? "npp" : { $ne: "npp" },
          ceoVacant: { $ne: true },
          caretakerCeo: { $exists: false },
        },
        {
          batchSize: 2048,
          projection: {
            _id: 1,
            countryId: 1,
            countryOwnerId: 1,
            ownershipState: 1,
            ceoType: 1,
            liquidCurrencyCode: 1,
            sharePrice: 1,
            totalShares: 1,
          },
        }
      )
      .toArray(),
    loadValuationFxRates(db),
  ]);
  return rankSbaCompanies(rows, rates, onlyId);
}
