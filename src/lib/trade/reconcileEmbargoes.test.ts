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
