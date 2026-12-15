import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { RETENTION_POLICIES, RetentionMode } from "@/lib/retention/policy";
import {
  collectSeedIndexPlan,
  findMissingSeedIndexes,
  isAutoReconciledSeedIndex,
  isTextIndex,
  isTtlIndex,
  LIVE_WORLD_MANUAL_SEED_INDEXES,
  seedIndexLabel,
} from "./plan";

describe("collectSeedIndexPlan (#2699)", () => {
  it("keeps the existing achievement slug guard and allows rival union lookups", async () => {
    const plan = await collectSeedIndexPlan();
    expect(
      plan.find((entry) => entry.collection === "achievements" && entry.key.slug === 1)
    ).toMatchObject({ options: { name: "slug_1", unique: true } });
    const unionLookup = plan.find((entry) => entry.options.name === "unions_country_sector_id");
    expect(unionLookup).toMatchObject({
      collection: "unions",
      key: { countryId: 1, sectorType: 1, _id: 1 },
    });
    expect(unionLookup?.options.unique).toBeUndefined();
    expect(unionLookup?.options.partialFilterExpression).toBeUndefined();
  });

  it("includes the turn hot path indexes for new and existing worlds", async () => {
    const plan = await collectSeedIndexPlan();
    for (const collection of ["bills", "stateBills"]) {
      const index = plan.find(
        (entry) =>
          entry.collection === collection &&
          entry.options.name === `${collection}_appropriations_period`
      );
      expect(index).toMatchObject({
        key: { "supplyPlan.periodStart": 1 },
        options: { partialFilterExpression: { category: "appropriations" } },
      });
      expect(isAutoReconciledSeedIndex(index!)).toBe(true);
    }
    const expected = [
      ["sourcingNetworkLoad", { turn: -1 }],
      ["bills", { status: 1, "provisions.type": 1, enactedAt: 1, updatedAt: 1, _id: 1 }],
      ["bankLoans", { borrowerType: 1, status: 1 }],
      ["extractionContracts", { status: 1, revokedTurn: 1 }],
      ["resetMetricSnapshots", { worldId: 1, countryId: 1 }],
      ["manufacturingProductProjectsV2", { activeCorporationId: 1 }],
      ["mediaProductProjectsV1", { stage: 1 }],
      ["productAdvertisingPayables", { family: 1, _id: 1 }],
      ["financialTxLog", { subjectType: 1, subjectId: 1, turn: -1 }],
    ] as const;
    for (const [collection, key] of expected) {
      const entry = plan.find(
        (candidate) =>
          candidate.collection === collection &&
          JSON.stringify(candidate.key) === JSON.stringify(key)
      );
      expect(entry, collection).toBeDefined();
      expect(isAutoReconciledSeedIndex(entry!)).toBe(true);
    }
    expect(
      plan.find(
        (entry) =>
          entry.collection === "bills" && entry.options.name === "bills_signed_provision_enactment"
      )?.options.partialFilterExpression
    ).toEqual({ status: "signed" });
    expect(
      plan.find(
        (entry) =>
          entry.collection === "manufacturingProductProjectsV2" &&
          entry.options.name === "manufacturingProductProjectsV2_activeCorporationId"
      )?.options.partialFilterExpression
    ).toEqual({ activeCorporationId: { $exists: true } });
  });
  it("registers the existing wire TTL and skips automatic live activation", async () => {
    const plan = await collectSeedIndexPlan();
    const wire = plan.find((entry) => seedIndexLabel(entry) === "wireEvents.timestamp_1");
    expect(wire).toMatchObject({ key: { timestamp: 1 }, options: { expireAfterSeconds: 172800 } });
    expect(isAutoReconciledSeedIndex(wire!)).toBe(false);
    expect(plan).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          collection: "corporationPortfolioHistory",
          key: { corporationId: 1, turn: -1 },
        }),
        expect.objectContaining({ collection: "analyticsRecords", key: { value: 1 } }),
        expect.objectContaining({ collection: "turnLogs", key: { createdAt: 1, turn: 1 } }),
      ])
    );
  });

  it("indexes bounded downsample scans after a world reset", async () => {
    const plan = await collectSeedIndexPlan();
    for (const { collection, timeKey } of RETENTION_POLICIES.filter(
      (policy) => policy.mode === RetentionMode.DOWNSAMPLE
    )) {
      expect(plan).toContainEqual({
        collection,
        key: { retentionArchiveKey: 1, [timeKey]: 1, _id: 1 },
        options: { name: `${collection}_retention_candidates` },
      });
    }
  });

  it("captures the seed indexes without a database", async () => {
    const plan = await collectSeedIndexPlan();
    expect(plan.length).toBeGreaterThan(300);
    const names = new Set(plan.map((entry) => entry.options.name));
    expect(names.has("macroTelemetry_world_country_region_metric_turn_unique")).toBe(true);
    expect(names.has("financialTxLog_counterpartyId_id")).toBe(true);
    expect(
      plan.filter(
        (entry) => entry.options.name === "corporateSectors_corporation_state_type_site_unique"
      )
    ).toHaveLength(1);
    expect(plan.some(isTextIndex)).toBe(true);
    expect(plan.some(isTtlIndex)).toBe(true);
    expect(
      plan.find(
        (entry) => entry.options.name === "corporateSectors_corporation_state_type_site_unique"
      )
    ).toMatchObject({
      collection: "corporateSectors",
      key: {
        corporationId: 1,
        stateId: 1,
        sectorType: 1,
      },
      options: { unique: true },
    });
  });

  it("reports only indexes whose key is absent on the live collection", async () => {
    const plan = [
      { collection: "a", key: { x: 1 }, options: { name: "a_x" } },
      { collection: "a", key: { y: 1 }, options: { name: "a_y" } },
      { collection: "b", key: { z: 1 }, options: { name: "b_z" } },
    ];
    const db = {
      collection: (name: string) => ({
        indexes: async () =>
          name === "a" ? [{ key: { _id: 1 } }, { key: { x: 1 }, name: "renamed" }] : [],
      }),
    } as unknown as Db;
    const missing = await findMissingSeedIndexes(db, plan);
    expect(missing.map((entry) => entry.options.name)).toEqual(["a_y", "b_z"]);
  });
});

describe("seed index live-world path guard (#2699)", () => {
  it("names every seed index uniquely, so drift reports and reconciliation can address it", async () => {
    const plan = await collectSeedIndexPlan();
    const unnamed = plan.filter((entry) => !entry.options.name).map(seedIndexLabel);
    expect(unnamed).toEqual([]);
    const labels = plan.map(seedIndexLabel);
    const repeated = labels.filter((label, i) => labels.indexOf(label) !== i);
    // A seed module may re-assert an identical index; a name reused for a
    // different key would make the drift report ambiguous.
    for (const label of new Set(repeated)) {
      const keys = new Set(
        plan
          .filter((entry) => seedIndexLabel(entry) === label)
          .map((entry) => JSON.stringify(entry.key))
      );
      expect({ label, keys: keys.size }).toEqual({ label, keys: 1 });
    }
  });

  it("gives every seed index a live-world path: reconcile migration or a reviewed manual entry", async () => {
    const plan = await collectSeedIndexPlan();
    const manual = new Set(
      plan.filter((entry) => !isAutoReconciledSeedIndex(entry)).map(seedIndexLabel)
    );
    // A new text or TTL seed index must be reviewed and listed; a listed index
    // that no seed module creates any more must be removed from the list.
    expect([...manual].sort()).toEqual(Object.keys(LIVE_WORLD_MANUAL_SEED_INDEXES).sort());
  });
});
