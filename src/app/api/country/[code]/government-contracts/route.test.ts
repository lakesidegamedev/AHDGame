import { beforeEach, describe, it, expect, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { ObjectId, type Db } from "mongodb";
const ctx = vi.hoisted(() => ({
  context: vi.fn(),
  publish: vi.fn(),
  auth: vi.fn(),
  viewerAuth: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: ctx.viewerAuth }));
vi.mock("@/lib/governmentContracts/api", async () => {
  const { NextResponse } = await import("next/server");
  return {
    contractContext: ctx.context,
    privateJson: (body: unknown) => NextResponse.json(body),
    contractRouteError: (e: Error) => NextResponse.json({ error: e.message }, { status: 500 }),
  };
});
vi.mock("@/lib/governmentContracts/commands", () => ({ publishTender: ctx.publish }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: ctx.auth }));
import { GET, POST } from "./route";
describe("country government contracts API", () => {
  let db: ReturnType<typeof createMockDb>;
  const context = { params: Promise.resolve({ code: "jp" }) };
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    ctx.context.mockResolvedValue({ db: db as unknown as Db, countryId: "JP", turn: 5 });
    ctx.auth.mockResolvedValue({ ok: true, user: { userId: "a".repeat(24) } });
    ctx.viewerAuth.mockResolvedValue(null);
  });
  it("uses the URL country, a fixed ten-row page and a type-specific server filter", async () => {
    db.collection("governmentTenders");
    db.collection("defenceBoardOffers");
    const c = db.collectionMocks.governmentTenders;
    const cursor = c.find();
    c.countDocuments.mockResolvedValue(23);
    const response = await GET(
      new Request(
        "http://localhost/api/country/jp/government-contracts?tab=closed&type=defence&page=2&pageSize=100"
      ),
      context
    );
    expect(response.status).toBe(200);
    expect(ctx.context).toHaveBeenCalledWith("jp");
    expect(c.find.mock.calls.at(-1)![0]).toMatchObject({
      countryId: "JP",
      "terms.type": "defence",
    });
    expect(cursor.skip).toHaveBeenCalledWith(10);
    expect(cursor.limit).toHaveBeenCalledWith(10);
    expect(await response.json()).toMatchObject({
      page: 2,
      pageSize: 10,
      totalPages: 3,
      requirements: [],
    });
  });

  // The public board is the same list the minister sees, read from the offers the turn wrote.
  // Dropping it here leaves the section silently empty on every page view.
  it("carries the ministry's open requirements with the clock on each", async () => {
    db.collection("governmentTenders");
    db.collection("defenceBoardOffers");
    db.collectionMocks.governmentTenders.countDocuments.mockResolvedValue(0);
    db.collectionMocks.defenceBoardOffers.find.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            _id: new ObjectId(),
            countryId: "JP",
            programmeId: "type-10",
            name: "Type 10",
            component: "ground",
            grade: 1,
            lots: 4,
            pricePerLot: 100,
            windowTurns: 8,
            minStanding: 0,
            basis: "deficit",
            note: "Tank battalion",
            postedTurn: 3,
            expiresTurn: 9,
            status: "open",
          },
        ]),
      }),
    } as never);

    const response = await GET(
      new Request("http://localhost/api/country/jp/government-contracts?tab=active&type=defence"),
      context
    );
    const json = (await response.json()) as { requirements?: Array<Record<string, unknown>> };
    expect(json.requirements).toEqual([
      expect.objectContaining({
        name: "Type 10",
        lots: 4,
        value: 400,
        basisText: "Arsenal shortfall",
        // The route's fixture is turn 5; the posting expires on turn 9.
        turnsLeft: 4,
      }),
    ]);
  });
  it("rejects unsupported filters instead of broadening a country query", async () => {
    expect(
      (
        await GET(
          new Request("http://localhost/api/country/jp/government-contracts?type=anything"),
          context
        )
      ).status
    ).toBe(400);
    expect(
      (
        await GET(
          new Request("http://localhost/api/country/jp/government-contracts?tab=anything"),
          context
        )
      ).status
    ).toBe(400);
  });

  it("accepts bounded bidding durations and rejects ambiguous timing requests", async () => {
    const body = {
      title: "Procurement",
      description: "Equipment for the country",
      biddingTurns: 24,
      terms: { type: "defence", component: "ground", grade: 0, lots: 1, maximumPricePerLot: 100 },
    };
    const send = (payload: unknown) =>
      POST(
        new Request("http://localhost", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        context
      );
    for (const duration of [5, 49, 24.5, "24"])
      expect((await send({ ...body, biddingTurns: duration })).status).toBe(400);
    expect((await send({ ...body, closesTurn: 29, awardDeadlineTurn: 53 })).status).toBe(400);
    const { biddingTurns: _duration, ...withoutDuration } = body;
    expect((await send({ ...withoutDuration, closesTurn: 29 })).status).toBe(400);
    expect(ctx.publish).not.toHaveBeenCalled();
    ctx.publish.mockResolvedValue("tender");
    expect((await send(body)).status).toBe(200);
    expect(ctx.publish.mock.calls[0][2]).toMatchObject({ biddingTurns: 24 });
  });

  it("requires viewer authentication for private filters and rejects malformed corporation ids", async () => {
    expect(
      (
        await GET(
          new Request("http://localhost/api/country/jp/government-contracts?supplier=mine"),
          context
        )
      ).status
    ).toBe(401);
    expect(
      (
        await GET(
          new Request("http://localhost/api/country/jp/government-contracts?supplier=invalid"),
          context
        )
      ).status
    ).toBe(400);
  });
  it("requires authentication before publishing", async () => {
    ctx.auth.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await POST(new Request("http://localhost", { method: "POST" }), context)).status).toBe(
      401
    );
    expect(ctx.publish).not.toHaveBeenCalled();
  });
  it("rejects a targeted corporation and malformed financial terms", async () => {
    const body = {
      title: "Procurement",
      description: "Equipment for the country",
      closesTurn: 7,
      awardDeadlineTurn: 9,
      corporationId: "a".repeat(24),
      terms: { type: "defence", component: "ground", grade: 1, lots: 1, maximumPricePerLot: 100 },
    };
    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      context
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(ctx.publish).not.toHaveBeenCalled();
  });
  it("passes a validated untargeted tender to the domain command in this country", async () => {
    ctx.publish.mockResolvedValue("tender");
    const body = {
      title: "Procurement",
      description: "Equipment for the country",
      closesTurn: 7,
      awardDeadlineTurn: 9,
      terms: { type: "defence", component: "ground", grade: 1, lots: 1, maximumPricePerLot: 100 },
    };
    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      context
    );
    expect(res.status).toBe(200);
    expect(ctx.publish.mock.calls[0][1]).toBe("JP");
    expect(await res.json()).toEqual({ tenderId: "tender" });
  });
});
