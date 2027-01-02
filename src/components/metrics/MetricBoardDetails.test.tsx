/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { primaryMetricById } from "@/lib/resetMetrics/catalog";
import {
  MetricDetail,
  type ResetMetricBoardResponse,
  type ResetMetricRow,
} from "./MetricBoardDetails";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function buildMetricRow(): ResetMetricRow {
  const def = primaryMetricById("01")!;
  return {
    ...def,
    observation: {
      metricId: def.id,
      path: def.path,
      value: 5.2,
      status: "observed",
      source: "national rollup",
      owner: def.owner,
      note: "Current labor reading",
      lastUpdatedTurn: 24,
    },
    conditionScore: 71.5,
    policyPressure: {
      grossLaw: 0.45,
      openingLaw: 0.1,
      netLaw: 0.35,
      cabinet: 0.2,
      combined: 0.55,
    },
    temporaryActionEffect: {
      favorableNormalizedPoints: 0.2,
      contributingActions: ["Job Placement Surge"],
    },
    legislativeEffect: {
      favorableNormalizedPoints: 0.35,
      contributingPrograms: ["National Apprenticeship Act"],
    },
    standingLaws: [
      {
        familyId: "L10",
        familyTitle: "Workforce training",
        currentLawTitle: "National Apprenticeship Act",
        policyLevelTitle: "Expanded Training",
        state: "pushing_favorable",
        favorableNormalizedPoints: 0.45,
      },
    ],
  };
}

describe("MetricBoardDetails", () => {
  it("renders WhyThisMoved policy drivers and plain-English world impact summary", async () => {
    const metric = buildMetricRow();
    const board: ResetMetricBoardResponse = {
      version: "v2",
      countryId: "US",
      scope: "national",
      regionId: null,
      asOfTurn: 24,
      governanceStyle: null,
      metrics: [metric],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          history: [
            { turn: 20, value: 5.6 },
            { turn: 24, value: 5.2 },
          ],
          nationalValue: 5.2,
          regions: [{ regionId: "TX", name: "Texas", value: 4.8 }],
        }),
      }))
    );

    render(
      <MetricDetail
        board={board}
        metric={metric}
        displayName="United States"
        onBack={() => {}}
        onOpenMetric={() => {}}
      />
    );

    expect(await screen.findByText("Why this moved")).toBeTruthy();
    expect(screen.getByText("+0.55 pts")).toBeTruthy();
    expect(screen.getAllByText("National Apprenticeship Act").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Cabinet actions")).toBeTruthy();
    expect(screen.getAllByText("Job Placement Surge").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(/Tax revenue, retail spending, inflation, approval/i).length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/What this affects:\s*Affects/i)).toBeNull();
    expect(screen.queryByText(/Opening statutes without a booked spending obligation/i)).toBeNull();
  });
});
