import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/utils/governmentApproval", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/governmentApproval")>()),
  loadElectorateGroups: vi.fn().mockResolvedValue(new Map()),
  calculateStateApproval: vi.fn().mockReturnValue(50),
}));
vi.mock("@/lib/politicalLegislation/politicalApprovalProvider", () => ({
  loadPoliticalApprovalBases: vi.fn().mockResolvedValue(null),
}));

import {
  computeIndependenceDesireDriftForRegion,
  loadIndependenceDesireSnapshots,
} from "./queries";
import { loadPoliticalApprovalBases } from "@/lib/politicalLegislation/politicalApprovalProvider";
import { getNationalStateId } from "@/lib/policy/nationalStateId";

function cursorOf<T>(docs: T[]) {
  const cursor = {
    project: vi.fn(() => cursor),
    toArray: vi.fn().mockResolvedValue(docs),
  };
  return cursor;
}

const STATES = [
  { _id: "SCO", countryId: "UK" },
  { _id: "LON", countryId: "UK" },
  { _id: "CA_QC", countryId: "CA" },
  { _id: "CA_ON", countryId: "CA" },
];

function macro(id: string, desire?: number) {
  return {
    _id: id,
    economic: {},
    population: {},
    ...(desire == null ? {} : { independenceDesire: { value: desire, trend: 0 } }),
  };
}

function seedWorld(db: MockDb, states: typeof STATES) {
  db.collection("states").find.mockImplementation((query: { countryId: { $in: string[] } }) =>
    cursorOf(states.filter((s) => query.countryId.$in.includes(s.countryId)))
  );
  db.collection("macroMetrics").find.mockImplementation((query: { _id: { $in: string[] } }) =>
    cursorOf(
      query._id.$in.map((id) => macro(id, id === "SCO" ? 45 : id === "CA_QC" ? 35 : undefined))
    )
  );
  db.collection("gameState").findOne.mockResolvedValue(null);
  db.collection("governmentApprovals").findOne.mockImplementation(
    async (query: { _id: string }) => ({ _id: query._id, approvalRating: 50 })
  );
  db.collection("federalBudget").findOne.mockResolvedValue(null);
  db.collection("governorOfficeState").find.mockImplementation((query: { countryId: string }) =>
    cursorOf(
      query.countryId === "CA" ? [{ stateId: "CA_QC", devolutionPolicy: "independence" }] : []
    )
  );
}

describe("loadIndependenceDesireSnapshots", () => {
  let db: MockDb;
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  it("previews every seeded sovereignty region across countries", async () => {
    seedWorld(db, STATES);
    const rows = await loadIndependenceDesireSnapshots(db as unknown as Db);
    expect(rows.map((row) => row.stateId)).toEqual(["SCO", "CA_QC"]);
    const quebec = rows.find((row) => row.stateId === "CA_QC");
    expect(quebec).toMatchObject({ previous: 35, policy: "independence" });
    expect(quebec?.drivers.policy).toBeGreaterThan(0);
    expect(loadPoliticalApprovalBases).toHaveBeenCalledWith(expect.anything(), "CA");
  });

  it("applies a bloc's national stance to each of its states", async () => {
    seedWorld(db, [...STATES, { _id: "ME", countryId: "US" }, { _id: "MA", countryId: "US" }]);
    db.collection("macroMetrics").find.mockImplementation((query: { _id: { $in: string[] } }) =>
      cursorOf(
        query._id.$in.map((id) => macro(id, id === "ME" ? 40 : id === "MA" ? 35 : undefined))
      )
    );
    db.collection("governorOfficeState").find.mockImplementation((query: { countryId: string }) =>
      cursorOf(
        query.countryId === "US"
          ? [
              {
                stateId: getNationalStateId("US"),
                westminsterStances: { NE_BLOC: { policy: "pro" } },
              },
            ]
          : []
      )
    );
    const rows = await loadIndependenceDesireSnapshots(db as unknown as Db, "US");
    expect(rows.map((row) => row.stateId)).toEqual(["ME", "MA"]);
    expect(rows.every((row) => row.westminsterPolicy === "pro")).toBe(true);
    expect(rows.find((row) => row.stateId === "ME")?.previous).toBe(40);
  });

  it("skips a country with no seeded states without reading its data", async () => {
    seedWorld(
      db,
      STATES.filter((s) => s.countryId === "UK")
    );
    const rows = await loadIndependenceDesireSnapshots(db as unknown as Db);
    expect(rows.map((row) => row.stateId)).toEqual(["SCO"]);
    expect(loadPoliticalApprovalBases).toHaveBeenCalledTimes(1);
    expect(loadPoliticalApprovalBases).toHaveBeenCalledWith(expect.anything(), "UK");
  });

  it("reads the stored independence desire through the query projection", async () => {
    seedWorld(db, STATES);
    // Mirror MongoDB projection semantics: unprojected fields are absent.
    db.collection("macroMetrics").find.mockImplementation(
      (query: { _id: { $in: string[] } }, options?: { projection?: Record<string, number> }) => {
        const projection = options?.projection ?? {};
        return cursorOf(
          query._id.$in.map((id) => {
            const doc = macro(id, id === "SCO" ? 45 : undefined) as Record<string, unknown>;
            return Object.fromEntries(
              Object.entries(doc).filter(([field]) => projection[field] === 1)
            );
          })
        );
      }
    );
    const rows = await loadIndependenceDesireSnapshots(db as unknown as Db);
    expect(rows.find((row) => row.stateId === "SCO")?.previous).toBe(45);
    // A region with no stored reading still takes the seeded default.
    expect(rows.find((row) => row.stateId === "CA_QC")?.previous).toBe(50);
  });

  it("reads only the region's own country for a single-region preview", async () => {
    seedWorld(db, STATES);
    const row = await computeIndependenceDesireDriftForRegion(db as unknown as Db, "ca_qc");
    expect(row?.previous).toBe(35);
    expect(loadPoliticalApprovalBases).toHaveBeenCalledTimes(1);
    expect(await computeIndependenceDesireDriftForRegion(db as unknown as Db, "CA_ON")).toBeNull();
  });
});
