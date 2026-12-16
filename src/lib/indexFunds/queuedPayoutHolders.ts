import { buildPersonalBalanceInc } from "@/lib/currency/characterFunds";
import type { IndexFund, IndexFundRedemptionQueueEntry } from "@/lib/db/types/indexFund";

export interface HolderCreditTarget {
  collection: string;
  path: string;
}

/** The balance document a queued payout credits. */
export function queuedRedemptionHolderKey(
  entry: Pick<IndexFundRedemptionQueueEntry, "characterId" | "imperialCharacterId" | "nppId">
): string {
  if (entry.characterId) return `characters:${entry.characterId}`;
  if (entry.imperialCharacterId) return `imperialCharacters:${entry.imperialCharacterId}`;
  return `npps:${entry.nppId}`;
}

export function holderCreditTarget(
  fund: IndexFund,
  entry: Pick<IndexFundRedemptionQueueEntry, "characterId" | "imperialCharacterId" | "nppId">,
  credit: number,
  forexEnabled: boolean
): HolderCreditTarget | null {
  if (entry.characterId)
    return {
      collection: "characters",
      path: Object.keys(buildPersonalBalanceInc(credit, fund.anchorCurrencyCode, forexEnabled))[0],
    };
  if (entry.imperialCharacterId)
    return {
      collection: "imperialCharacters",
      path: Object.keys(buildPersonalBalanceInc(credit, fund.anchorCurrencyCode, forexEnabled))[0],
    };
  if (entry.nppId) return { collection: "npps", path: "nppInvestmentCashAnchor" };
  return null;
}
