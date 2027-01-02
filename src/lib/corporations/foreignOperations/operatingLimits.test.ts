import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { activeCapacityFraction } from "@/lib/corporations/investment/rules";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import {
  applyCorporateOperatingLimits,
  isOperatingCapacityRestricted,
  loadCorporateOperatingLimits,
  stampCorporateOperatingLimitStart,
} from "./operatingLimits";
import { validateCorporateOperatingLimit } from "./validateOperatingLimit";

const company = new ObjectId();
const buyer = new ObjectId();
const billId = new ObjectId();
const billProvision = {
  type: "corporate_operating_limit" as const,
  targetCorporationId: company,
  targetCorporationName: "Example Industries",
  sectorType: "energy" as const,
};

function site(fields: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: company,
    countryId: "UK",
    stateId: "ca",
    sectorType: "energy",
    activeCapacityPercent: 100,
    capitalStock: 400,
    ...fields,
  } as CorporateSector;
}

describe("legislated corporate operating limits", () => {
  it("only starts a signed bill, retains the first enactment turn, and expires after 24 turns", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("bills", [
      { _id: billId, countryId: "US", status: "enrolled", provisions: [billProvision] },
    ]);
    await stampCorporateOperatingLimitStart(db, billId, 20);
    expect(await loadCorporateOperatingLimits(db, 21)).toEqual([]);
    await memory.collection("bills").updateOne({ _id: billId }, { $set: { status: "signed" } });
    await stampCorporateOperatingLimitStart(db, billId, 20);
    await stampCorporateOperatingLimitStart(db, billId, 30);
    expect(await loadCorporateOperatingLimits(db, 20)).toEqual([]);
    expect(await loadCorporateOperatingLimits(db, 21, "UK")).toEqual([]);
    expect(await loadCorporateOperatingLimits(db, 21, "US")).toEqual([
      {
        billId: billId.toHexString(),
        corporationId: company.toHexString(),
        hostCountryId: "US",
        sectorType: "energy",
        capacityPercent: 75,
        startsTurn: 21,
        expiresTurn: 45,
      },
    ]);
    expect(await loadCorporateOperatingLimits(db, 44)).toHaveLength(1);
    expect(await loadCorporateOperatingLimits(db, 45)).toEqual([]);
  });

  it("uses the current owner and host region, consumes the same active fraction as production, and preserves capacity", async () => {
    const target = site();
    const alreadyReduced = site({ activeCapacityPercent: 50 });
    const foreign = site({ stateId: "london" });
    const transferred = site({ corporationId: buyer });
    const differentIndustry = site({ sectorType: "retail" });
    const firms = [
      { _id: company, countryId: "UK" },
      { _id: buyer, countryId: "JP" },
    ] as Corporation[];
    const hosts = new Map([
      ["ca", "US"],
      ["london", "UK"],
    ]);
    const limit = {
      billId: billId.toHexString(),
      corporationId: company.toHexString(),
      hostCountryId: "US",
      sectorType: "energy" as const,
      capacityPercent: 75,
      startsTurn: 21,
      expiresTurn: 45,
    };
    applyCorporateOperatingLimits(
      [target, alreadyReduced, foreign, transferred, differentIndustry],
      firms,
      hosts,
      [limit],
      21
    );
    expect(activeCapacityFraction(target)).toBe(0.75);
    expect(activeCapacityFraction(alreadyReduced)).toBe(0.5);
    expect(target.capitalStock).toBe(400);
    expect(isOperatingCapacityRestricted(target)).toBe(true);
    expect([foreign, transferred, differentIndustry].map(activeCapacityFraction)).toEqual([
      1, 1, 1,
    ]);
    const freshSnapshot = site();
    applyCorporateOperatingLimits([freshSnapshot], firms, hosts, [limit], 45);
    expect(activeCapacityFraction(freshSnapshot)).toBe(1);
    expect(isOperatingCapacityRestricted(freshSnapshot)).toBe(false);
  });

  it("halves plants on both sides of full sanctions after one game day, and never home plants", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("tradeEmbargoes", [
      {
        _id: new ObjectId(),
        sourceCountry: "US",
        targetCountry: "UK",
        commodity: "all",
        direction: "both",
        mode: "block",
        createdTurn: 10,
      },
    ]);
    expect(await loadCorporateOperatingLimits(db, 33)).toEqual([]);
    const limits = await loadCorporateOperatingLimits(db, 34);
    expect(limits).toHaveLength(2);

    const abroad = site();
    const home = site({ stateId: "london" });
    const neutral = site({ corporationId: buyer });
    applyCorporateOperatingLimits(
      [abroad, home, neutral],
      [
        { _id: company, countryId: "UK" },
        { _id: buyer, countryId: "JP" },
      ] as Corporation[],
      new Map([
        ["ca", "US"],
        ["london", "UK"],
      ]),
      limits,
      34
    );
    expect([abroad, home, neutral].map(activeCapacityFraction)).toEqual([0.5, 1, 1]);
  });

  it("requires a foreign company with an existing site in the jurisdiction and industry", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("corporations", [{ _id: company, name: "Example Industries", countryId: "UK" }]);
    memory.seed("corporateSectors", [{ ...site() }]);
    memory.seed("states", [{ _id: "ca", countryId: "US" }]);
    const targetCorporationId = company.toHexString();
    expect(
      await validateCorporateOperatingLimit(db, "US", { targetCorporationId, sectorType: "energy" })
    ).toEqual({ ok: true, provision: billProvision });
    expect(
      await validateCorporateOperatingLimit(db, "US", { targetCorporationId, sectorType: "retail" })
    ).toMatchObject({ ok: false, status: 400 });
    expect(await validateCorporateOperatingLimit(db, "UK", { targetCorporationId })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await validateCorporateOperatingLimit(db, "JP", { targetCorporationId })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("halves a revoked licence's sites during notice, then idles them", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("foreignOperationsRestrictions", [
      {
        _id: `US:energy:${company.toHexString()}`,
        hostCountryId: "US",
        corporationId: company,
        sectorType: "energy",
        createdTurn: 10,
        expiresTurn: 59,
        action: "revoke",
      },
    ]);
    const capacityAt = async (turn: number) => {
      const running = site();
      const limits = await loadCorporateOperatingLimits(db, turn, "US");
      applyCorporateOperatingLimits(
        [running],
        [{ _id: company, countryId: "UK" } as Corporation],
        new Map([["ca", "US"]]),
        limits,
        turn
      );
      return activeCapacityFraction(running);
    };
    expect(await Promise.all([10, 11, 22, 23, 58, 59].map(capacityAt))).toEqual([
      1, 0.5, 0.5, 0, 0, 1,
    ]);
  });
});
