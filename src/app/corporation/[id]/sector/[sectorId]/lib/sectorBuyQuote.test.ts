import { describe, expect, it, vi } from "vitest";
import type { ForSaleInfo, SectorData } from "../types";
import { isStaleQuoteRefusal, submitSectorPurchase } from "./sectorBuyQuote";

const forSaleInfo: ForSaleInfo = {
  viewerCorporationId: "buyer",
  viewerCapitalAnchor: 5000,
  priceInViewerCapital: 1000,
  conversion: {
    terms: {
      from: "standard",
      to: "retail",
      siteId: "site-1",
      costLocal: 250,
      currency: "USD",
      turns: 4,
    },
    name: "Retail",
    purchaseLocal: 750,
  },
  eligible: true,
  conflict: false,
  hasFunds: true,
};

const refreshedSector = { _id: "s1", forSale: { priceAnchor: 120 } } as SectorData;
const refreshedForSale: ForSaleInfo = {
  ...forSaleInfo,
  priceInViewerCapital: 1250,
};

function response(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function buyBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("submitSectorPurchase", () => {
  it("refreshes the quote when the server refuses a stale total", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(409, { error: "The total changed. Refresh the quote.", code: "CONFLICT" })
      )
      .mockResolvedValueOnce(
        response(200, { sector: refreshedSector, forSaleInfo: refreshedForSale })
      );

    const outcome = await submitSectorPurchase({
      corpId: "c1",
      sectorId: "s1",
      forSaleInfo,
      expectedPriceAnchor: 100,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [buyUrl] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(buyUrl).toBe("/api/corporations/c1/sectors/s1/buy");
    expect(buyBody(fetchMock)).toMatchObject({
      buyerCorporationId: "buyer",
      expectedPriceAnchor: 100,
      expectedConversion: {
        from: "standard",
        to: "retail",
        siteId: "site-1",
        costLocal: 250,
        currency: "USD",
        turns: 4,
        totalLocal: 1000,
      },
    });
    const [refreshUrl, refreshInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(refreshUrl).toBe("/api/corporations/c1/sectors/s1");
    expect(refreshInit.cache).toBe("no-store");
    expect(outcome.ok).toBe(false);
    expect(outcome.refreshed).toEqual({
      sector: refreshedSector,
      forSaleInfo: refreshedForSale,
    });
    expect(outcome.errorText).toBe(
      "The total changed. The quote has been refreshed. Check the new total and confirm again."
    );
  });

  it("sends the refreshed total after the panel updates", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response(200, { success: true }));
    const outcome = await submitSectorPurchase({
      corpId: "c1",
      sectorId: "s1",
      forSaleInfo: refreshedForSale,
      expectedPriceAnchor: 100,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(buyBody(fetchMock).expectedConversion).toMatchObject({ totalLocal: 1250 });
    expect(outcome).toEqual({ ok: true, errorText: null, refreshed: null });
  });

  it("refreshes but keeps a non-quote conflict message", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(409, {
          error: "This sector has secured construction and cannot be acquired yet",
          code: "CONFLICT",
        })
      )
      .mockResolvedValueOnce(
        response(200, {
          sector: refreshedSector,
          forSaleInfo: { ...refreshedForSale, eligible: false, blockReason: "construction" },
        })
      );

    const outcome = await submitSectorPurchase({
      corpId: "c1",
      sectorId: "s1",
      forSaleInfo,
      expectedPriceAnchor: 100,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(outcome.errorText).toBe(
      "This sector has secured construction and cannot be acquired yet"
    );
    expect(outcome.refreshed?.forSaleInfo?.eligible).toBe(false);
  });

  it("does not refetch when the refusal is not a conflict", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      response(403, {
        error: "This market is state-controlled and closed to private companies.",
        code: "FORBIDDEN",
      })
    );
    const outcome = await submitSectorPurchase({
      corpId: "c1",
      sectorId: "s1",
      forSaleInfo,
      expectedPriceAnchor: 100,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outcome.refreshed).toBeNull();
    expect(outcome.errorText).toBe(
      "This market is state-controlled and closed to private companies."
    );
  });

  it("keeps the server message when the quote refresh fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(409, { error: "The total changed. Refresh the quote.", code: "CONFLICT" })
      )
      .mockResolvedValueOnce(response(500, { error: "Server error", code: "INTERNAL_ERROR" }));
    const outcome = await submitSectorPurchase({
      corpId: "c1",
      sectorId: "s1",
      forSaleInfo,
      expectedPriceAnchor: 100,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(outcome.refreshed).toBeNull();
    expect(outcome.errorText).toBe("The total changed. Refresh the quote.");
  });
});

describe("isStaleQuoteRefusal", () => {
  it("matches the buy route quote refusals only", () => {
    expect(isStaleQuoteRefusal(409, { error: "The total changed. Refresh the quote." })).toBe(true);
    expect(
      isStaleQuoteRefusal(409, { error: "The sites changed. Refresh the purchase quote." })
    ).toBe(true);
    expect(
      isStaleQuoteRefusal(409, {
        error: "Refresh and confirm the current strategy conversion cost.",
      })
    ).toBe(true);
    expect(isStaleQuoteRefusal(409, { error: "Site changed. Refresh the quote." })).toBe(true);
    expect(
      isStaleQuoteRefusal(409, {
        error:
          "Your existing site in this state has an active secured construction loan. Repay or finish it before merging another site here.",
      })
    ).toBe(false);
    expect(isStaleQuoteRefusal(400, { error: "The total changed. Refresh the quote." })).toBe(
      false
    );
  });
});
