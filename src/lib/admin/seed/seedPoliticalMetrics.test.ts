import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { bulkOps, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { NATIONAL_BASELINES_1953 } from "@/lib/politicalMetrics/seeds/nationalBaselines1953";
import { REGIONAL_MODIFIERS_1953 } from "@/lib/politicalMetrics/seeds/regionalModifiers1953";
import { getRegionalTexture1953 } from "@/lib/politicalMetrics/seeds/regionalTexture1953";
import { NATIONAL_BASELINES_1979 } from "@/lib/politicalMetrics/seeds/nationalBaselines1979";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import type { PoliticalMetricId, PoliticalMetricsCountryId } from "@/lib/politicalMetrics/types";
import { seedPoliticalMetrics } from "./seedPoliticalMetrics";
import modeledOpening2027 from "@/lib/politicalMetrics/seeds/modeledOpening2027.json";

/**
 * Issue #704 contract: seeded value = clamp(baseline + modifier ?? texture).
 * A present hand-authored modifier wins outright over texture; texture applies
 * only on the 1953-default preset it was derived for.
 */
function expectedPlayable(
  countryId: PoliticalMetricsCountryId,
  regionId: string,
  metricId: PoliticalMetricId,
  preset = "1953-default"
): number {
  const base = NATIONAL_BASELINES_1953[countryId][metricId].value;
  const modifier = REGIONAL_MODIFIERS_1953[countryId][regionId]?.[metricId];
  if (modifier !== undefined) return Math.max(0, Math.min(100, base + modifier));
  const texture =
    preset === "1953-default"
      ? (getRegionalTexture1953()[countryId]?.[regionId]?.[metricId] ?? 0)
      : 0;
  return Math.max(0, Math.min(100, base + texture));
}

const STATES = [
  { _id: "MI", countryId: "US", name: "Michigan", population: 6_500_000 },
  { _id: "AL", countryId: "US", name: "Alabama", population: 3_000_000 },
  { _id: "LON", countryId: "UK", name: "London", population: 8_000_000 },
  { _id: "CEN", countryId: "RU", name: "Central Russia", population: 22_500_000 },
];

describe("seedPoliticalMetrics", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
    db.collection("states").find().toArray.mockResolvedValue(STATES);
  });

  it("restores complete modeled country boards on a 2027 reset", async () => {
    const regions = Object.entries(modeledOpening2027.boards).flatMap(([countryId, boards]) =>
      Object.keys(boards).map((_id) => ({ _id, countryId }))
    );
    db.collection("states").find().toArray.mockResolvedValue(regions);
    const result = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      2027,
      "2027-default"
    );
    expect(result.regionsSeeded).toBe(regions.length);
    const ops = bulkOps(db.collectionMocks.politicalMetrics!.bulkWrite);
    for (const [, update] of ops) {
      const doc = (update as { $set: PoliticalMetricsDoc }).$set;
      expect(Object.keys(doc.values)).toHaveLength(63);
      const boards = modeledOpening2027.boards[
        doc.countryId as keyof typeof modeledOpening2027.boards
      ] as Record<string, unknown>;
      expect(doc.values).toEqual(boards[String(doc._id)]);
    }
  });

  it("aggregates a 2027 board onto a consolidated RP macro-region", async () => {
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "IN_ALL", countryId: "IN", name: "India", population: 1_450_000_000 },
      ]);
    const result = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      2027,
      "2027-default"
    );
    expect(result.regionsSeeded).toBe(1);
    const ops = bulkOps(db.collectionMocks.politicalMetrics!.bulkWrite);
    const doc = (ops[0]![1] as { $set: PoliticalMetricsDoc }).$set;
    expect(Object.keys(doc.values)).toHaveLength(63);
    expect(doc.values["defense.armedForces"]).toBeGreaterThan(0);
  });

  it("upserts one doc per US/UK/RU/DD region with base+modifier values", async () => {
    const { regionsSeeded } = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      1953,
      "1953-default"
    );
    expect(regionsSeeded).toBe(4);

    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    expect(calls).toHaveLength(4);
    const byId = new Map(
      calls.map((c) => [
        (c[0] as { _id: string })._id,
        (c[1] as { $set: PoliticalMetricsDoc }).$set,
      ])
    );

    const mi = byId.get("MI")!;
    const al = byId.get("AL")!;
    const base = NATIONAL_BASELINES_1953.US["economy.workerSecurity"].value;
    // MI carries a positive workerSecurity modifier, which wins outright over
    // texture; AL has no modifier there, so it lands on baseline + texture.
    expect(mi.values["economy.workerSecurity"]).toBe(
      expectedPlayable("US", "MI", "economy.workerSecurity")
    );
    expect(mi.values["economy.workerSecurity"]).toBeGreaterThan(base);
    expect(al.values["economy.workerSecurity"]).toBe(
      expectedPlayable("US", "AL", "economy.workerSecurity")
    );
    expect(mi.countryId).toBe("US");
    expect(Object.keys(mi.values)).toHaveLength(63);
    for (const v of Object.values(mi.values)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
    // Deep-South integration penalty lands.
    expect(al.values["society.integration"]).toBeLessThan(
      NATIONAL_BASELINES_1953.US["society.integration"].value
    );
    // Upsert semantics — re-running cannot duplicate docs. Read off the bulk
    // ops themselves: `upsert` is a property of the op, not a third argument.
    const ops = db.collectionMocks["politicalMetrics"]!.bulkWrite.mock.calls[0][0] as Array<{
      updateOne: { upsert?: boolean };
    }>;
    expect(ops).toHaveLength(4);
    for (const op of ops) expect(op.updateOne.upsert).toBe(true);
    // And in one round trip, not four.
    expect(db.collectionMocks["politicalMetrics"]!.bulkWrite).toHaveBeenCalledTimes(1);
  });

  it("seeds the 1953 authored values when given year 1953", async () => {
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1953, "1953-default");
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    const al = calls.find((c) => (c[0] as { _id: string })._id === "AL")!;
    const values = (al[1] as { $set: PoliticalMetricsDoc }).$set.values;
    // AL carries no workerSecurity modifier, so it lands on baseline + texture.
    expect(values["economy.workerSecurity"]).toBe(
      expectedPlayable("US", "AL", "economy.workerSecurity")
    );
  });

  it("applies no 1953 modifiers or texture outside the 1953-default preset", async () => {
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1979, "1979-default");
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    const get = (id: string) =>
      (calls.find((c) => (c[0] as { _id: string })._id === id)![1] as { $set: PoliticalMetricsDoc })
        .$set.values;
    expect(get("AL")["economy.workerSecurity"]).toBe(
      NATIONAL_BASELINES_1979.US["economy.workerSecurity"]
    );
    expect(get("MI")["economy.workerSecurity"]).toBe(
      NATIONAL_BASELINES_1979.US["economy.workerSecurity"]
    );
  });

  it("seeds a different playable board in 1979 than in 1953", async () => {
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1953, "1953-default");
    const values1953 = (
      bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite).find(
        (call) => (call[0] as { _id: string })._id === "MI"
      )![1] as { $set: PoliticalMetricsDoc }
    ).$set.values;

    db.collectionMocks["politicalMetrics"]!.bulkWrite.mockClear();
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1979, "1979-default");
    const values1979 = (
      bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite).find(
        (call) => (call[0] as { _id: string })._id === "MI"
      )![1] as { $set: PoliticalMetricsDoc }
    ).$set.values;

    expect(values1979).not.toEqual(values1953);
  });

  it("seeds non-playable regions from the committed board file", async () => {
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        ...STATES,
        { _id: "FR_IDF", countryId: "FR", name: "Ile-de-France", population: 7_000_000 },
      ]);
    const { regionsSeeded } = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      1953,
      "1953-default"
    );
    expect(regionsSeeded).toBe(5);
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    const by = calls.find((c) => (c[0] as { _id: string })._id === "FR_IDF")!;
    const doc = (by[1] as { $set: PoliticalMetricsDoc }).$set;
    expect(doc.countryId).toBe("FR");
    // A full board, including the hand-authored defense block.
    expect(Object.keys(doc.values)).toHaveLength(63);
    expect(doc.values["defense.armedForces"]).toBeGreaterThanOrEqual(0);
    for (const v of Object.values(doc.values)) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  it("gives each non-playable region its own board, not a national copy", async () => {
    // The Phase 0 property. The legacy seeds vary per region across most of the
    // political half (FR differs on 15 of 63 families), and replicating one
    // national board would flatten regional approval, corp margins, crises and
    // demographics for every non-playable country.
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "FR_IDF", countryId: "FR", name: "Ile-de-France", population: 7_000_000 },
        { _id: "FR_MED", countryId: "FR", name: "Mediterranean", population: 4_000_000 },
      ]);
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1953, "1953-default");
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    const get = (id: string) =>
      (calls.find((c) => (c[0] as { _id: string })._id === id)![1] as { $set: PoliticalMetricsDoc })
        .$set.values;
    const by = get("FR_IDF");
    const nw = get("FR_MED");
    expect(by).not.toEqual(nw);
    // But the defense block is national by nature, so it must NOT vary.
    expect(by["defense.armedForces"]).toBe(nw["defense.armedForces"]);
    expect(by["defense.projection"]).toBe(nw["defense.projection"]);
  });

  it("skips a non-playable region absent from the board rather than falling back", async () => {
    // A region with no board entry must be skipped exactly like an unknown
    // country — never handed its country's board, which would look authored
    // while meaning nothing for that region.
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "FR_IDF", countryId: "FR", name: "Ile-de-France", population: 7_000_000 },
        { _id: "NOWHERE", countryId: "FR", name: "Nowhere", population: 1 },
      ]);
    const { regionsSeeded } = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      1953,
      "1953-default"
    );
    expect(regionsSeeded).toBe(1);
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    expect(calls.find((c) => (c[0] as { _id: string })._id === "NOWHERE")).toBeUndefined();
  });

  it("still seeds playable regions from the anchors, not the board file", async () => {
    await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1953, "1953-default");
    const calls = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
    const al = calls.find((c) => (c[0] as { _id: string })._id === "AL")!;
    const values = (al[1] as { $set: PoliticalMetricsDoc }).$set.values;
    expect(values["economy.workerSecurity"]).toBe(
      expectedPlayable("US", "AL", "economy.workerSecurity")
    );
  });

  it("never writes a region whose country has neither anchors nor a board", async () => {
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        ...STATES,
        { _id: "ZZZ", countryId: "ZZ" as never, name: "Nowhere", population: 1 },
      ]);
    const { regionsSeeded } = await seedPoliticalMetrics(
      db as unknown as Db,
      false,
      () => {},
      1953,
      "1953-default"
    );
    // The 4 playables only — an unknown country must be skipped, not seeded
    // with a neutral board, which would look authored but mean nothing.
    expect(regionsSeeded).toBe(4);
    const written = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite).map(
      (c) => (c[0] as { _id: string })._id
    );
    expect(written).not.toContain("ZZZ");
  });
});

it("clears old-world channels while seeding a versioned 1991 opening", async () => {
  const db = createMockDb();
  db.collection("states").find().toArray.mockResolvedValue(STATES);
  await seedPoliticalMetrics(db as unknown as Db, false, () => {}, 1991, "1991-default");
  const updates = bulkOps(db.collectionMocks["politicalMetrics"]!.bulkWrite);
  for (const [, update] of updates) {
    expect(update).toMatchObject({
      $set: { politicalOpeningVersion: "1991-v1-2026-10-05" },
      $unset: {
        cabinetResiduals: "",
        cabinetResidualsBySource: "",
        labourResiduals: "",
        livingConflictResiduals: "",
        appliedEventEffects: "",
        residuals: "",
      },
    });
  }
});
