import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { GET, resetStockExchangeCacheForTests } from "./route";
import { getDb } from "@/lib/mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
const findOne = vi.fn();
const request = (headers?: HeadersInit) =>
  new Request("http://localhost/api/stock-exchange?exchange=nyse", { headers });

describe("live stock quote snapshots", () => {
  beforeEach(() => {
    vi.mocked(getDb).mockResolvedValue({ collection: () => ({ findOne }) } as unknown as Db);
    findOne.mockResolvedValue({
      _id: "nyse",
      exchangeName: "NYSE",
      turn: 100,
      listings: [],
      createdAt: new Date("2026-10-01T12:00:00Z"),
    });
  });

  it("revalidates snapshots rather than serving stale shared quotes", async () => {
    const first = await GET(request());
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect(await first.json()).toMatchObject({
      exchange: "NYSE",
      turn: 100,
      asOf: "2026-10-01T12:00:00.000Z",
    });
    const etag = first.headers.get("etag")!;
    expect((await GET(request({ "if-none-match": etag }))).status).toBe(304);
    findOne.mockResolvedValue({
      _id: "nyse",
      exchangeName: "NYSE",
      turn: 100,
      listings: [],
      createdAt: new Date("2026-10-01T12:05:00Z"),
    });
    const updated = await GET(request({ "if-none-match": etag }));
    expect(updated.status).toBe(200);
    expect((await updated.json()).asOf).toBe("2026-10-01T12:05:00.000Z");
  });

  it("makes the uninitialized snapshot explicit", async () => {
    findOne.mockResolvedValue(null);
    const res = await GET(request());
    expect(await res.json()).toMatchObject({ listings: [], turn: 0, asOf: null });
  });

  it("rejects an unknown venue", async () => {
    expect(
      (await GET(new Request("http://localhost/api/stock-exchange?exchange=unknown"))).status
    ).toBe(400);
  });

  it("preserves preview=N top non-NPP listings by anchored market cap", async () => {
    findOne.mockResolvedValue({
      _id: "global",
      exchangeName: "Global",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      listings: [
        { _id: "npp1", name: "NPP Giant", isNpp: true, marketCap: 9999, marketCapAnchor: 9999 },
        { _id: "c1", name: "Small Co", isNpp: false, marketCap: 100, marketCapAnchor: 100 },
        { _id: "c2", name: "Big Co", isNpp: false, marketCap: 500, marketCapAnchor: 500 },
        { _id: "c3", name: "Mid Co", isNpp: false, marketCap: 300, marketCapAnchor: 300 },
      ],
    });
    const res = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=global&preview=2")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.listings.map((l: { _id: string }) => l._id)).toEqual(["c2", "c3"]);
  });

  it("supports summary=1 without returning full listings", async () => {
    findOne.mockResolvedValue({
      _id: "nyse",
      exchangeName: "NYSE",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      listings: [
        { _id: "c1", name: "One", marketCap: 1000, marketCapAnchor: 200 },
        { _id: "c2", name: "Two", marketCap: 3000, marketCapAnchor: 300 },
      ],
    });
    const res = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=nyse&summary=1")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.listings).toEqual([]);
    expect(body.totalCount).toBe(2);
    expect(body.totalMarketCap).toBe(500);
  });

  it("paginates, filters by includeNpp and search, and sorts by anchored metrics", async () => {
    findOne.mockResolvedValue({
      _id: "global",
      exchangeName: "Global",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      listings: [
        {
          _id: "c1",
          name: "Alpha Steel",
          tickerSymbol: "ALPH",
          typeLabel: "Manufacturing",
          exchange: "NYSE",
          isNpp: false,
          marketCap: 100,
          marketCapAnchor: 100,
          sharePrice: 10,
          sharePriceAnchor: 10,
          income: 50,
          incomeAnchor: 50,
          priceChange24h: 2,
        },
        {
          _id: "c2",
          name: "Beta Energy",
          tickerSymbol: "BETA",
          typeLabel: "Energy",
          exchange: "FTSE",
          isNpp: false,
          marketCap: 300,
          marketCapAnchor: 300,
          sharePrice: 5,
          sharePriceAnchor: 5,
          income: null,
          incomeAnchor: null,
          priceChange24h: 12,
        },
        {
          _id: "c3",
          name: "Gamma Tech",
          typeLabel: "Technology",
          exchange: "NYSE",
          isNpp: false,
          marketCap: 200,
          marketCapAnchor: 200,
          sharePrice: 40,
          sharePriceAnchor: 40,
          income: 120,
          incomeAnchor: 120,
          priceChange24h: -3,
        },
        {
          _id: "npp1",
          name: "Delta NPP",
          tickerSymbol: "DLTA",
          typeLabel: "Energy",
          exchange: "NYSE",
          isNpp: true,
          marketCap: 900,
          marketCapAnchor: 900,
          sharePrice: 90,
          sharePriceAnchor: 90,
          income: 400,
          incomeAnchor: 400,
          priceChange24h: 1,
        },
      ],
    });

    const page1 = await GET(
      new Request(
        "http://localhost/api/stock-exchange?exchange=global&page=1&pageSize=2&includeNpp=0"
      )
    );
    expect(page1.status).toBe(200);
    const page1Body = await page1.json();
    expect(page1Body.listings.map((l: { _id: string }) => l._id)).toEqual(["c2", "c3"]);
    expect(page1Body).toMatchObject({
      page: 1,
      pageSize: 2,
      totalCount: 3,
      totalPages: 2,
      nppCount: 1,
      hasMore: true,
    });

    const page2 = await GET(
      new Request(
        "http://localhost/api/stock-exchange?exchange=global&page=2&pageSize=2&includeNpp=0"
      )
    );
    const page2Body = await page2.json();
    expect(page2Body.listings.map((l: { _id: string }) => l._id)).toEqual(["c1"]);
    expect(page2Body.hasMore).toBe(false);

    // Search + includeNpp=1 + sort by sharePrice asc
    const searched = await GET(
      new Request(
        "http://localhost/api/stock-exchange?exchange=global&search=energy&includeNpp=1&sort=sharePrice&sortDir=asc"
      )
    );
    const searchBody = await searched.json();
    expect(searchBody.listings.map((l: { _id: string }) => l._id)).toEqual(["c2", "npp1"]);
    expect(searchBody.nppCount).toBe(1);

    // Income asc keeps null income last
    const incomeAsc = await GET(
      new Request(
        "http://localhost/api/stock-exchange?exchange=global&includeNpp=0&sort=income&sortDir=asc"
      )
    );
    expect((await incomeAsc.json()).listings.map((l: { _id: string }) => l._id)).toEqual([
      "c1",
      "c3",
      "c2",
    ]);
  });

  it("clamps pageSize to 200 and rejects invalid paging/sort parameters", async () => {
    const clamped = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=nyse&page=1&limit=999")
    );
    expect(clamped.status).toBe(200);
    expect((await clamped.json()).pageSize).toBe(200);

    expect(
      (await GET(new Request("http://localhost/api/stock-exchange?exchange=nyse&page=0"))).status
    ).toBe(400);
    expect(
      (await GET(new Request("http://localhost/api/stock-exchange?exchange=nyse&sort=bogus")))
        .status
    ).toBe(400);
    expect(
      (await GET(new Request("http://localhost/api/stock-exchange?exchange=nyse&sortDir=sideways")))
        .status
    ).toBe(400);
    expect(
      (await GET(new Request("http://localhost/api/stock-exchange?exchange=nyse&includeNpp=maybe")))
        .status
    ).toBe(400);
  });

  it("projects summary=1 reads and reuses memoized body/ETag until createdAt advances", async () => {
    const namedFindOne = vi.fn();
    const namedDb = {
      databaseName: "stock_cache_test_db",
      collection: () => ({ findOne: namedFindOne }),
    };
    vi.mocked(getDb).mockResolvedValue(namedDb as never);
    resetStockExchangeCacheForTests(namedDb as never);

    namedFindOne.mockResolvedValue({
      _id: "nyse",
      exchangeName: "NYSE",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      unlistedPrivateCount: 2,
      listings: [{ marketCap: 1000, marketCapAnchor: 500 }],
    });

    const summaryRes = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=nyse&summary=1")
    );
    expect(summaryRes.status).toBe(200);
    expect(namedFindOne).toHaveBeenCalledWith(
      { _id: "nyse" },
      {
        projection: {
          _id: 1,
          exchangeName: 1,
          turn: 1,
          createdAt: 1,
          unlistedPrivateCount: 1,
          "listings.marketCap": 1,
          "listings.marketCapAnchor": 1,
        },
      }
    );
    const summaryEtag = summaryRes.headers.get("etag")!;
    expect(
      (
        await GET(
          new Request("http://localhost/api/stock-exchange?exchange=nyse&summary=1", {
            headers: { "if-none-match": summaryEtag },
          })
        )
      ).status
    ).toBe(304);

    // Full mode caches by versionKey and performs only a meta projection check on warm hits.
    namedFindOne.mockClear();
    namedFindOne.mockResolvedValueOnce({
      _id: "nyse",
      exchangeName: "NYSE",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      listings: [{ _id: "c1", name: "One", marketCap: 1000, marketCapAnchor: 500 }],
    });
    const full1 = await GET(new Request("http://localhost/api/stock-exchange?exchange=nyse"));
    expect(full1.status).toBe(200);
    const fullEtag = full1.headers.get("etag")!;

    namedFindOne.mockResolvedValueOnce({
      _id: "nyse",
      turn: 100,
      createdAt: new Date("2026-10-01T12:00:00Z"),
    });
    const full2 = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=nyse", {
        headers: { "if-none-match": fullEtag },
      })
    );
    expect(full2.status).toBe(304);
    expect(namedFindOne).toHaveBeenLastCalledWith(
      { _id: "nyse" },
      { projection: { _id: 1, turn: 1, createdAt: 1 } }
    );

    // Advancing createdAt invalidates the cached versionKey.
    namedFindOne
      .mockResolvedValueOnce({
        _id: "nyse",
        turn: 100,
        createdAt: new Date("2026-10-01T12:05:00Z"),
      })
      .mockResolvedValueOnce({
        _id: "nyse",
        exchangeName: "NYSE",
        turn: 100,
        createdAt: new Date("2026-10-01T12:05:00Z"),
        listings: [{ _id: "c1", name: "One", marketCap: 1200, marketCapAnchor: 600 }],
      });
    const full3 = await GET(
      new Request("http://localhost/api/stock-exchange?exchange=nyse", {
        headers: { "if-none-match": fullEtag },
      })
    );
    expect(full3.status).toBe(200);
    expect((await full3.json()).asOf).toBe("2026-10-01T12:05:00.000Z");
  });
});
