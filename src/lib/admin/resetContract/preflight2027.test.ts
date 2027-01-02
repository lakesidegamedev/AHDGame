import { SeedContractError } from "@/lib/seeds/contract/seedContractError";
import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  fullSimulationCountries,
  PREFLIGHT_PRESET,
  residueScanContractProblems,
  runPreflight2027,
  SEAT_FIELD_REQUIREMENTS,
} from "./preflight2027";
import { LEGACY_APPROVAL_FIELD, REMOVED_ALWAYS_ON_FLAGS } from "./rules/preflight2027";

async function seedWorld(db: Db, countries: string[]) {
  await db.collection("gameState").insertOne({
    _id: "current",
    ...Object.fromEntries(REMOVED_ALWAYS_ON_FLAGS.map((f) => [f, true])),
    nppAutonomyLevel: "v6",
  } as never);
  for (const countryId of countries) {
    await db.collection("states").insertOne({
      _id: `${countryId}-1`,
      countryId,
      gdp: 5,
      population: 50,
      houseDistricts: 3,
      stateSenateSeats: 4,
    } as never);
  }
}

describe("2027 preflight shell", () => {
  it("covers all 32 full-simulation countries including the 8 promoted EU nations and AR", () => {
    expect(new Set(fullSimulationCountries(PREFLIGHT_PRESET))).toEqual(
      new Set([
        "US",
        "CA",
        "UK",
        "DE",
        "JP",
        "CN",
        "RU",
        "FR",
        "BR",
        "UKR",
        "PL",
        "TR",
        "IT",
        "SE",
        "NG",
        "IN",
        "AU",
        "KR",
        "TW",
        "SA",
        "IR",
        "MX",
        "ZA",
        "IE",
        "HU",
        "RO",
        "BG",
        "ES",
        "AT",
        "FI",
        "GR",
        "AR",
      ])
    );
    expect(
      SEAT_FIELD_REQUIREMENTS.some((r) => r.countryId === "DE" && r.level === "positive")
    ).toBe(true);
  });

  it("keeps the residue scan contract self-consistent", () => {
    expect(residueScanContractProblems()).toEqual([]);
  });

  it("passes a populated world and reports only seed or residue gaps if any", async () => {
    const db = createInMemoryDb();
    await seedWorld(db as unknown as Db, fullSimulationCountries(PREFLIGHT_PRESET));
    const report = await runPreflight2027(db as unknown as Db, { mode: "fresh" });
    expect(report.findings).toEqual([]);
  });

  it("fails when snapshot, backup or one-off collections of an old world are present", async () => {
    const db = createInMemoryDb();
    await seedWorld(db as unknown as Db, fullSimulationCountries(PREFLIGHT_PRESET));
    const listed = ["gameState", "states", "recovery_snap_t272_s0to1_prices", "ariane_x_20261002"];
    const withList = {
      collection: (name: string) => db.collection(name),
      listCollections: () => ({ toArray: async () => listed.map((name) => ({ name })) }),
    } as unknown as Db;
    const report = await runPreflight2027(withList, { mode: "fresh" });
    const copies = report.findings.filter((f) => f.check === "world-copy-collections");
    expect(copies).toHaveLength(2);
    expect(copies.every((f) => f.severity === "fail")).toBe(true);
    expect(copies.map((f) => f.detail).join("\n")).toContain("recovery_snap_t272_s0to1_prices");
  });

  it("fails on a damaged world and writes nothing", async () => {
    const db = createInMemoryDb();
    const all = fullSimulationCountries(PREFLIGHT_PRESET);
    await seedWorld(db as unknown as Db, all);
    await db
      .collection("states")
      .updateOne({ _id: "DE-1" } as never, { $set: { stateSenateSeats: 0 } });
    await db.collection("states").updateOne({ _id: "JP-1" } as never, { $set: { gdp: 0 } });
    await db
      .collection("npps")
      .insertOne({ _id: "n1", [LEGACY_APPROVAL_FIELD]: { "a:b": 1 } } as never);
    await db
      .collection("federalBudget")
      .insertOne({ _id: "US", countryId: "US", priceIndex: 1.1 } as never);
    const before = JSON.stringify(await db.collection("states").find({}).toArray());
    const report = await runPreflight2027(db as unknown as Db, { mode: "fresh" });
    const checks = report.findings.filter((f) => f.severity === "fail").map((f) => f.check);
    expect(checks).toEqual(
      expect.arrayContaining([
        "state-gdp-population",
        "chamber-seat-fields",
        "legacy-fields",
        "price-index",
      ])
    );
    expect(JSON.stringify(await db.collection("states").find({}).toArray())).toBe(before);
  });

  it("passes a fresh RP world with only the 20 active countries", async () => {
    const db = createInMemoryDb();
    const rpActive = [
      "US",
      "CN",
      "RU",
      "UK",
      "DE",
      "JP",
      "FR",
      "BR",
      "IN",
      "AU",
      "UKR",
      "KR",
      "TW",
      "SA",
      "IR",
      "TR",
      "IT",
      "NG",
      "MX",
      "ZA",
    ];
    await seedWorld(db as unknown as Db, rpActive);
    await db
      .collection("gameState")
      .updateOne({ _id: "current" } as never, { $set: { regionMode: "rp" } });
    const report = await runPreflight2027(db as unknown as Db, { mode: "fresh" });
    expect(report.countries).toHaveLength(20);
    expect(report.countries).not.toContain("CA");
    expect(report.findings).toEqual([]);
  });

  it.each(["", "1850-default"])("refuses preset %j before reading anything", async (preset) => {
    const db = createInMemoryDb();
    await expect(
      runPreflight2027(db as unknown as Db, { mode: "fresh", preset })
    ).rejects.toBeInstanceOf(SeedContractError);
  });
});
