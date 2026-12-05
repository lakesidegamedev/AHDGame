import type { Db } from "mongodb";
import type { IndexFund } from "@/lib/db/types";
import { updateFundHoldings } from "@/lib/indexFunds/fundQueries";
import {
  holdingsNeedMarkToMarketRefresh,
  refreshFundHoldingsMarkToMarket,
} from "@/lib/indexFunds/fundHoldingsValuation";
import type { loadIndexFundCandidateCorporations } from "./fundCronRebalance";

type Candidate = Awaited<ReturnType<typeof loadIndexFundCandidateCorporations>>[number];

export function indexFundQuotesByCorpId(corps: Candidate[]): Map<string, Candidate> {
  return new Map(corps.map((corp) => [corp._id.toString(), corp]));
}

export async function applyFundMarkToMarket(
  db: Db,
  fund: IndexFund,
  corpById: Map<string, Candidate>,
  exchangeRates: Partial<Record<string, number>>
): Promise<IndexFund> {
  if (!holdingsNeedMarkToMarketRefresh(fund, corpById, exchangeRates)) return fund;
  const holdings = refreshFundHoldingsMarkToMarket(fund, corpById, exchangeRates);
  await updateFundHoldings(db, fund._id, holdings);
  return { ...fund, holdings };
}
