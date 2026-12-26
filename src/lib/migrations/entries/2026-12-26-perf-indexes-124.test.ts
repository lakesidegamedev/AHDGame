import { describe, expect, it, vi } from "vitest";
import { migration, PERF_INDEXES_124_PLANS } from "./2026-12-26-perf-indexes-124";

function makeDb() {
  const createIndex = vi
    .fn<(keys: Record<string, unknown>, options: Record<string, unknown>) => Promise<string>>()
    .mockResolvedValue("ok");
  const collection = vi.fn<(name: string) => { createIndex: typeof createIndex }>(() => ({
    createIndex,
  }));
  return {
    db: { collection } as never,
    collection,
    createIndex,
  };
}

const EXPECTED_INDEX_NAMES = [
  "corporateSectors.corporateSectors_country_sectorType",
  "corporateSectors.corporateSectors_sectorType",
  "corporateSectors.corporateSectors_forSale_partial",
  "corporateSectors.corporateSectors_state_sectorType_queued",
  "corporations.corporations_shareholders_corporationId",
  "corporations.corporations_country_createdAt",
  "electedOfficials.electedOfficials_country_officeType_state",
  "electedOfficials.electedOfficials_state_country_officeType",
  "elections.elections_country_status_state_type",
  "elections.elections_status_endTime",
  "elections.elections_status_startTime",
  "stateBills.stateBills_stateId_status",
  "crises.crises_status_regionIds",
  "crises.crises_status_startTurn",
  "corporationPrivatizationVotes.corporationPrivatizationVotes_corp_status",
];

describe("2026-12-26-perf-indexes-124", () => {
  it("plans all 15 hot-read indexes during dry run without creating them", async () => {
    const { db, collection, createIndex } = makeDb();
    const result = await migration.execute(db, { dryRun: true });

    expect(migration.id).toBe("2026-12-26-perf-indexes-124");
    expect(migration.idempotent).toBe(true);
    expect(PERF_INDEXES_124_PLANS).toHaveLength(15);
    expect(collection).not.toHaveBeenCalled();
    expect(createIndex).not.toHaveBeenCalled();
    expect(result.documentsScanned).toBe(15);
    expect(result.documentsUpdated).toBe(0);
    expect(result.notes).toEqual(EXPECTED_INDEX_NAMES.map((name) => `would create ${name}`));
  });

  it("creates all 15 hot-read indexes with exact names and options on apply", async () => {
    const { db, collection, createIndex } = makeDb();
    const result = await migration.execute(db, { dryRun: false });

    expect(result.documentsScanned).toBe(15);
    expect(result.documentsUpdated).toBe(15);
    expect(result.notes).toEqual(EXPECTED_INDEX_NAMES.map((name) => `created/verified ${name}`));
    expect(createIndex).toHaveBeenCalledTimes(15);

    const created = PERF_INDEXES_124_PLANS.map((plan, index) => ({
      collection: collection.mock.calls[index]?.[0],
      keys: createIndex.mock.calls[index]?.[0],
      options: createIndex.mock.calls[index]?.[1],
      expected: `${plan.collection}.${plan.options.name}`,
    }));
    expect(created.map((entry) => `${entry.collection}.${entry.options.name}`)).toEqual(
      EXPECTED_INDEX_NAMES
    );
    expect(created[2]?.options).toEqual({
      name: "corporateSectors_forSale_partial",
      partialFilterExpression: { forSale: { $type: "object" } },
    });
    expect(created[3]?.options).toEqual({
      name: "corporateSectors_state_sectorType_queued",
      partialFilterExpression: { "buildQueue.0": { $exists: true } },
    });
    expect(created[4]?.options).toEqual({
      name: "corporations_shareholders_corporationId",
      sparse: true,
    });
  });
});
