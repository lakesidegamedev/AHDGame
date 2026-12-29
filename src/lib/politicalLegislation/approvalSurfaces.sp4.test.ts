/**
 * SP4 surface-conversion tests (spec §3/§6): the snapshot writer scores
 * playable countries from the hybrid political model, non-playables stay on
 * the byte-identical legacy path, and the country-page global reference
 * excludes playable regions.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fixture dbs carry no census rows; strict tiers are covered in governmentApproval.censusTier.test.ts.
vi.mock("@/lib/country/countryTier", () => ({
  loadCountryTiers: async () => ({ fullSimulationIds: [] }),
}));
// Formula fixtures use a mock database; transaction rollback is covered by the atomic snapshot suite.
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: async (db: unknown, work: (tx: unknown) => Promise<unknown>) => work(db),
}));
import type { Db } from "mongodb";
import { createMockDb, getAccessedCollections, type MockDb } from "@/lib/test-utils/mockDb";
import { POLITICAL_METRIC_FAMILIES } from "@/lib/politicalMetrics/families";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import {
  APPROVAL_NEUTRAL_SCORE,
  approvalNeutralFor,
} from "@/lib/politicalLegislation/rules/approval";

/** The era these JP fixtures score against. */
const PRESET = "1953-default";
import { snapshotApprovalHistory } from "@/lib/utils/governmentApproval";

function uniformValues(v: number): Record<PoliticalMetricId, number> {
  const out = {} as Record<PoliticalMetricId, number>;
  for (const f of POLITICAL_METRIC_FAMILIES) out[f.id] = v;
  return out;
}

describe("snapshotApprovalHistory (SP4 conversion)", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
  });

  function seedUk(boardValue: number) {
    db.collection("states").distinct.mockResolvedValue(["LON", "MAN"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "LON", countryId: "UK", population: 8_000_000 },
        { _id: "MAN", countryId: "UK", population: 2_000_000 },
      ]);
    db.collection("macroMetrics")
      .find()
      .toArray.mockResolvedValue([
        { _id: "LON", countryId: "UK" },
        { _id: "MAN", countryId: "UK" },
      ]);
    db.collection("politicalMetrics")
      .find()
      .toArray.mockResolvedValue([
        { _id: "LON", countryId: "UK", values: uniformValues(boardValue) },
        { _id: "MAN", countryId: "UK", values: uniformValues(boardValue) },
      ]);
  }

  it("scores UK regions from the hybrid political base (board moves the snapshot)", async () => {
    seedUk(APPROVAL_NEUTRAL_SCORE.UK + 10);
    await snapshotApprovalHistory(db as unknown as Db, "UK", 100);
    // Fiscal metrics stay neutral in regional performance; national penalties apply once.
    const call = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)!;
    const set = (call[1] as { $set: { approvalRating: number } }).$set;
    expect(set.approvalRating).toBeCloseTo(42.4, 5);

    // A degraded board must move the snapshot the other way.
    db = createMockDb();
    seedUk(APPROVAL_NEUTRAL_SCORE.UK - 10);
    await snapshotApprovalHistory(db as unknown as Db, "UK", 100);
    const call2 = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)!;
    const set2 = (call2[1] as { $set: { approvalRating: number } }).$set;
    expect(set2.approvalRating).toBeCloseTo(32.6, 5);
  });

  it("includes crackdown drag in the stored approval used by elections, then removes it on repeal", async () => {
    seedUk(APPROVAL_NEUTRAL_SCORE.UK + 10);
    db.collection("federalBudget").findOne.mockResolvedValue({
      unionsBanned: true,
      unionEnforcementPosture: "crackdown",
    });
    await snapshotApprovalHistory(db as unknown as Db, "UK", 100);
    const first = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)![1].$set;
    expect(first.approvalRating).toBeCloseTo(40.4, 5);
    expect(first.activeNationalModifiers).toContainEqual({
      id: "union_crackdown",
      label: "Union crackdown",
      effect: -2,
    });

    db.collection("federalBudget").findOne.mockResolvedValue({
      unionsBanned: false,
      unionEnforcementPosture: "crackdown",
    });
    await snapshotApprovalHistory(db as unknown as Db, "UK", 101);
    const second = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)![1].$set;
    expect(second.approvalRating).toBeCloseTo(42.4, 5);
    expect(second.activeNationalModifiers).not.toContainEqual(
      expect.objectContaining({ id: "union_crackdown" })
    );
  });

  it("scores JP from the board too, now that routing covers non-playables", async () => {
    // This asserted the OPPOSITE before the step-6 cutover — JP was pinned to
    // the legacy scorer. Every board country now shares one approval path;
    // per-country divergence was a real bug (fix/region-approval), so the
    // non-playables joining the pipeline is the point, not a side effect.
    db.collection("states").distinct.mockResolvedValue(["TOK"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([{ _id: "TOK", countryId: "JP", population: 13_000_000 }]);
    db.collection("macroMetrics")
      .find()
      .toArray.mockResolvedValue([{ _id: "TOK", countryId: "JP" }]);
    // The world's preset picks which era's intercept JP scores against, so the
    // fixture has to declare one — an unset preset now fails loudly instead of
    // silently scoring against the wrong era.
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", preset: PRESET });
    db.collection("politicalMetrics")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: "TOK",
          countryId: "JP",
          values: uniformValues(approvalNeutralFor("JP", PRESET) + 10),
        },
      ]);
    await snapshotApprovalHistory(db as unknown as Db, "JP", 100);
    expect(getAccessedCollections(db)).toContain("politicalMetrics");
    // The regional base excludes fiscal performance; national cabinet penalties still apply.
    const call = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)!;
    const set = (call[1] as { $set: { approvalRating: number } }).$set;
    expect(set.approvalRating).toBeCloseTo(42.4, 5);
  });

  it("falls back to BASE_APPROVAL, never the legacy scorer, when a board country is unseeded", async () => {
    // The seam that matters for a mid-migration world: a board country whose
    // politicalMetrics docs do not exist yet. Silently reverting to the legacy
    // metric scorer here is what would reintroduce per-surface divergence.
    //
    // The macro doc is deliberately EMPTY. Named modifiers still stack on top
    // of the base by design (see the baseOverride seam test), so leaving metrics
    // on it would measure those rather than which BASE was chosen — which is
    // the only thing this test is about.
    db.collection("states").distinct.mockResolvedValue(["TOK"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([{ _id: "TOK", countryId: "JP", population: 13_000_000 }]);
    db.collection("macroMetrics")
      .find()
      .toArray.mockResolvedValue([{ _id: "TOK", countryId: "JP" }]);
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", preset: PRESET });
    db.collection("politicalMetrics").find().toArray.mockResolvedValue([]);
    await snapshotApprovalHistory(db as unknown as Db, "JP", 100);
    // BASE_APPROVAL 50 minus the 7.5 cabinet penalty.
    const call = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls.at(-1)!;
    const set = (call[1] as { $set: { approvalRating: number } }).$set;
    expect(set.approvalRating).toBeCloseTo(37.5, 5);
  });
});
