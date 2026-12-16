import { apiErrorText, parseErrorBody } from "@/lib/errors/catalog";
import type { ForSaleInfo, SectorData } from "../types";

const STALE_QUOTE_MESSAGES = new Set([
  "The total changed. Refresh the quote.",
  "The sites changed. Refresh the purchase quote.",
  "Refresh and confirm the current strategy conversion cost.",
  "Site changed. Refresh the quote.",
  "The sector offer changed. Get a fresh quote.",
]);

const QUOTE_REFRESHED_TEXT =
  "The total changed. The quote has been refreshed. Check the new total and confirm again.";

export interface RefreshedSectorQuote {
  sector: SectorData;
  forSaleInfo: ForSaleInfo | null;
}

export interface SectorPurchaseOutcome {
  ok: boolean;
  errorText: string | null;
  refreshed: RefreshedSectorQuote | null;
}

export function isStaleQuoteRefusal(status: number, body: unknown): boolean {
  if (status !== 409) return false;
  const message = parseErrorBody(body).message;
  return message !== undefined && STALE_QUOTE_MESSAGES.has(message);
}

export async function submitSectorPurchase(args: {
  corpId: string;
  sectorId: string;
  forSaleInfo: ForSaleInfo;
  expectedPriceAnchor: number;
  fetchImpl?: typeof fetch;
}): Promise<SectorPurchaseOutcome> {
  const { corpId, sectorId, forSaleInfo, expectedPriceAnchor } = args;
  const doFetch = args.fetchImpl ?? fetch;
  const res = await doFetch(`/api/corporations/${corpId}/sectors/${sectorId}/buy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      buyerCorporationId: forSaleInfo.viewerCorporationId,
      expectedPriceAnchor,
      ...(forSaleInfo.npcOffer
        ? {
            npcOffer: {
              premiumPercent: forSaleInfo.npcOffer.premiumPercent,
              quotedTurn: forSaleInfo.npcOffer.quotedTurn,
              worldEpoch: forSaleInfo.npcOffer.worldEpoch,
              totalLocal: forSaleInfo.priceInViewerCapital,
            },
          }
        : {}),
      expectedConversion: forSaleInfo.conversion
        ? { ...forSaleInfo.conversion.terms, totalLocal: forSaleInfo.priceInViewerCapital }
        : undefined,
    }),
  });
  const result = await res.json();
  if (res.ok) return { ok: true, errorText: null, refreshed: null };
  const errorText = apiErrorText(result, "Purchase failed");
  if (res.status !== 409) return { ok: false, errorText, refreshed: null };
  const staleQuote = isStaleQuoteRefusal(res.status, result);
  try {
    const query = forSaleInfo.npcOffer
      ? `?npcPremiumPercent=${forSaleInfo.npcOffer.premiumPercent}`
      : "";
    const quoteRes = await doFetch(`/api/corporations/${corpId}/sectors/${sectorId}${query}`, {
      cache: "no-store",
    });
    if (!quoteRes.ok) return { ok: false, errorText, refreshed: null };
    const data = await quoteRes.json();
    return {
      ok: false,
      errorText: staleQuote ? QUOTE_REFRESHED_TEXT : errorText,
      refreshed: {
        sector: data.sector as SectorData,
        forSaleInfo: (data.forSaleInfo ?? null) as ForSaleInfo | null,
      },
    };
  } catch {
    return { ok: false, errorText, refreshed: null };
  }
}
