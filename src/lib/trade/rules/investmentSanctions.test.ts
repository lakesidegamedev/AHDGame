import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { evaluateInvestmentSanctions } from "./investmentSanctions";
import { checkInvestmentSanctions } from "../queries/investmentSanctions";

describe("evaluateInvestmentSanctions", () => {
  it("never blocks domestic corporations", () => {
    expect(
      evaluateInvestmentSanctions({
        originCountryId: "RU",
        targetCountryId: "RU",
        currentTurn: 10,
        currentYear: 2027,
        preset: "2027-default",
        pairEmbargoes: [
          { sourceCountry: "US", targetCountry: "RU", commodity: "all", mode: "block" },
        ],
      })
    ).toEqual({ blocked: false, reason: null, message: null });
  });

  it("blocks bilateral investment in both directions under an active comprehensive embargo", () => {
    const embargo = {
      sourceCountry: "US",
      targetCountry: "CN",
      commodity: "all",
      mode: "block",
      expiresTurn: 100,
    };
    expect(
      evaluateInvestmentSanctions({
        originCountryId: "US",
        targetCountryId: "CN",
        currentTurn: 50,
        pairEmbargoes: [embargo],
      })
    ).toMatchObject({ blocked: true, reason: "bilateral_embargo" });

    expect(
      evaluateInvestmentSanctions({
        originCountryId: "CN",
        targetCountryId: "US",
        currentTurn: 50,
        pairEmbargoes: [embargo],
      })
    ).toMatchObject({ blocked: true, reason: "bilateral_embargo" });

    expect(
      evaluateInvestmentSanctions({
        originCountryId: "US",
        targetCountryId: "CN",
        currentTurn: 101,
        pairEmbargoes: [embargo],
      })
    ).toEqual({ blocked: false, reason: null, message: null });
  });

  it("enforces the 2027 Western -> RU sanctions lockout until explicitly lifted", () => {
    const blocked = evaluateInvestmentSanctions({
      originCountryId: "DE",
      targetCountryId: "RU",
      currentTurn: 1,
      currentYear: 2027,
      preset: "2027-default",
      pairEmbargoes: [],
    });
    expect(blocked.blocked).toBe(true);
    if (blocked.blocked) {
      expect(blocked.reason).toBe("ru_2027_sanctions_lockout");
      expect(blocked.message).toMatch(/sanctions/i);
    }

    // Non-sanctioning lane remains open.
    expect(
      evaluateInvestmentSanctions({
        originCountryId: "CN",
        targetCountryId: "RU",
        currentTurn: 1,
        currentYear: 2027,
        preset: "2027-default",
        pairEmbargoes: [],
      })
    ).toEqual({ blocked: false, reason: null, message: null });

    // Once lifted (expiresTurn: -1 tombstone), investment resumes.
    expect(
      evaluateInvestmentSanctions({
        originCountryId: "DE",
        targetCountryId: "RU",
        currentTurn: 20,
        currentYear: 2027,
        preset: "2027-default",
        pairEmbargoes: [
          {
            sourceCountry: "DE",
            targetCountry: "RU",
            commodity: "all",
            mode: "block",
            expiresTurn: -1,
          },
        ],
      })
    ).toEqual({ blocked: false, reason: null, message: null });
  });
});

describe("checkInvestmentSanctions", () => {
  it("performs zero DB reads for domestic pairs and one indexed read for foreign pairs", async () => {
    const db = createMockDb();
    const domestic = await checkInvestmentSanctions(db as unknown as Db, {
      originCountryId: "RU",
      targetCountryId: "RU",
      currentTurn: 1,
      currentYear: 2027,
      preset: "2027-default",
    });
    expect(domestic.blocked).toBe(false);
    expect(db.collection("tradeEmbargoes").find).not.toHaveBeenCalled();

    const mockFind = db.collection("tradeEmbargoes").find();
    mockFind.limit = () => mockFind;
    mockFind.toArray.mockResolvedValue([]);
    db.collection("tradeEmbargoes").find.mockClear();

    const westernToRu = await checkInvestmentSanctions(db as unknown as Db, {
      originCountryId: "US",
      targetCountryId: "RU",
      currentTurn: 1,
      currentYear: 2027,
      preset: "2027-default",
    });
    expect(westernToRu).toMatchObject({ blocked: true, reason: "ru_2027_sanctions_lockout" });
    expect(db.collection("tradeEmbargoes").find).toHaveBeenCalledTimes(1);
  });
});
