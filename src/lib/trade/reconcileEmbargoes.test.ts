import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { reconcileSignedEmbargoBills, resolveLegislatedEmbargoes } from "./reconcileEmbargoes";
import type { Bill } from "@/lib/db/types/legislation";

type P = Bill["provisions"];
const bill = (
  countryId: string,
  provisions: P
): Pick<Bill, "_id" | "countryId" | "sponsorId" | "provisions"> => ({
  _id: new ObjectId(),
  countryId: countryId as Bill["countryId"],
  sponsorId: new ObjectId(),
  provisions,
});

describe("resolveLegislatedEmbargoes", () => {
  it("keeps steady-state embargo documents without rewriting them", async () => {
    const db = createMockDb();
    db.collection("bills");
    db.collection("tradeEmbargoes");
    const signed = {
      ...bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "steel",
          direction: "export",
          mode: "block",
        },
      ]),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    db.collectionMocks.bills.find.mockReturnValue({
      sort: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([signed]) }),
    });
    db.collectionMocks.tradeEmbargoes.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    await reconcileSignedEmbargoBills(db as never, 10);
    await reconcileSignedEmbargoBills(db as never, 11);
    expect(db.collectionMocks.tradeEmbargoes.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.tradeEmbargoes.insertMany).toHaveBeenCalledTimes(1);
  });
  it("creates a legislation-origin embargo from an embargo provision", () => {
    const bills = [
      bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "ordnance",
          direction: "export",
          mode: "block",
        },
      ]),
    ];
    const out = resolveLegislatedEmbargoes(bills, 100);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      sourceCountry: "US",
      targetCountry: "CN",
      commodity: "ordnance",
      direction: "export",
      mode: "block",
      origin: "legislation",
      createdTurn: 100,
      expiresTurn: 292,
    });
  });

  const restrict = (
    type: "embargo" | "end_embargo",
    direction: "import" | "export" | "both",
    commodity = "all"
  ) =>
    ({
      type,
      targetCountry: "US",
      commodity,
      direction,
      ...(type === "embargo" ? { mode: "block" } : {}),
    }) as NonNullable<P>[number];

  it.each([
    ["both", "all", "import", "all", []],
    ["both", "all", "export", "steel", []],
    ["import", "all", "export", "all", ["export all"]],
    ["import", "all", "both", "all", ["export all"]],
    ["both", "steel", "both", "all", ["both all"]],
  ] as const)(
    "a repeal of %s %s against an embargo on %s %s leaves %j",
    (liftDirection, liftCommodity, direction, commodity, left) => {
      const out = resolveLegislatedEmbargoes(
        [
          bill("CA", [restrict("embargo", direction, commodity)]),
          bill("CA", [restrict("end_embargo", liftDirection, liftCommodity)]),
        ],
        100
      );
      expect(out.map((row) => `${row.direction} ${row.commodity}`)).toEqual(left);
    }
  );

  it("keeps a repeal from touching another country's embargo", () => {
    const out = resolveLegislatedEmbargoes(
      [bill("UK", [restrict("embargo", "both")]), bill("CA", [restrict("end_embargo", "both")])],
      100
    );
    expect(out).toHaveLength(1);
  });

  it("keeps the original expiry after one direction is lifted", () => {
    const law = bill("CA", [restrict("embargo", "both")]);
    const stored = new Map([[`${String(law._id)}|CA|US|all|export`, 250]]);
    const out = resolveLegislatedEmbargoes(
      [law, bill("CA", [restrict("end_embargo", "import")])],
      200,
      stored
    );
    expect(out).toMatchObject([{ direction: "export", expiresTurn: 250 }]);
  });

  it("preserves existing expiry and drops expired legislative embargoes", () => {
    const bills = [
      bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "ordnance",
          direction: "export",
          mode: "block",
        },
      ]),
    ];
    const preserved = new Map([["US|CN|ordnance|export", 250]]);
    expect(resolveLegislatedEmbargoes(bills, 150, preserved)[0]?.expiresTurn).toBe(250);
    expect(resolveLegislatedEmbargoes(bills, 250, preserved)).toHaveLength(0);
  });

  it("does not resurrect an expired bill across watermark changes but allows a renewal bill", async () => {
    const db = createMockDb();
    db.collection("bills");
    db.collection("tradeEmbargoes");
    const original = {
      ...bill("CA", [
        {
          type: "embargo",
          targetCountry: "US",
          commodity: "all",
          direction: "import",
          mode: "block",
        },
      ]),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const expiredRow = {
      sourceCountry: "CA",
      targetCountry: "US",
      commodity: "all",
      direction: "import",
      sourceBillId: original._id,
      expiresTurn: 202,
    };
    db.collectionMocks.bills.find.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        toArray: vi
          .fn()
          .mockResolvedValue([{ ...original, updatedAt: new Date("2026-02-01T00:00:00Z") }]),
      }),
    });
    db.collectionMocks.tradeEmbargoes.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([expiredRow]),
    });

    await reconcileSignedEmbargoBills(db as never, 205);
    expect(db.collectionMocks.tradeEmbargoes.deleteMany).toHaveBeenCalledWith({
      origin: "legislation",
      $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: 205 } }],
    });
    expect(db.collectionMocks.tradeEmbargoes.insertMany).not.toHaveBeenCalled();

    const renewal = {
      ...bill("CA", [
        {
          type: "embargo",
          targetCountry: "US",
          commodity: "all",
          direction: "import",
          mode: "block",
        },
      ]),
      updatedAt: new Date("2026-03-01T00:00:00Z"),
    };
    db.collectionMocks.bills.find.mockReturnValue({
      sort: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([original, renewal]),
      }),
    });
    await reconcileSignedEmbargoBills(db as never, 206);
    expect(db.collectionMocks.tradeEmbargoes.insertMany).toHaveBeenCalledTimes(1);
    const inserted = db.collectionMocks.tradeEmbargoes.insertMany.mock.calls[0]?.[0];
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ sourceBillId: renewal._id, expiresTurn: 398 });
  });

  it("repeals a matching embargo via end_embargo (later bill wins)", () => {
    const bills = [
      bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "ordnance",
          direction: "export",
          mode: "block",
        },
      ]),
      bill("US", [
        { type: "end_embargo", targetCountry: "CN", commodity: "ordnance", direction: "export" },
      ]),
    ];
    expect(resolveLegislatedEmbargoes(bills, 100)).toHaveLength(0);
  });

  it("keeps embargoes from different countries separate", () => {
    const bills = [
      bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "all",
          direction: "both",
          mode: "block",
        },
      ]),
      bill("DE", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "all",
          direction: "both",
          mode: "block",
        },
      ]),
    ];
    expect(resolveLegislatedEmbargoes(bills, 100)).toHaveLength(2);
  });

  it("carries the cap for a cap-mode embargo", () => {
    const bills = [
      bill("US", [
        {
          type: "embargo",
          targetCountry: "CN",
          commodity: "steel",
          direction: "export",
          mode: "cap",
          cap: 1000,
        },
      ]),
    ];
    const out = resolveLegislatedEmbargoes(bills, 100);
    expect(out[0].mode).toBe("cap");
    expect(out[0].cap).toBe(1000);
  });
});
