/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { LivePopulationPanel } from "./LivePopulationPanel";

const payload = {
  stateId: "PA",
  population: 13000000,
  houseDistricts: 17,
  ages: { male: Array(101).fill(8), female: Array(101).fill(10) },
  populationMetrics: {
    populationGrowth: 0.4,
    medianAge: 39,
    sexRatio: 49,
    dependencyRatio: 0.6,
    realizedMigrationRate: 0.3,
    jobsLedMigration: 1234,
  },
  censusSeatChange: { year: 2020, from: 18, to: 17, delta: -1 },
};

describe("LivePopulationPanel", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => payload } as Response)
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the population stat row and median age", async () => {
    render(<LivePopulationPanel stateId="PA" countryId="US" />);
    await waitFor(() => expect(screen.getByText(/Median Age/i)).toBeTruthy());
    expect(screen.getByText("39")).toBeTruthy();
  });

  it("shows the reapportionment notice when a seat changed", async () => {
    render(<LivePopulationPanel stateId="PA" countryId="US" />);
    await waitFor(() => expect(screen.getByText(/2020 Census/i)).toBeTruthy());
    expect(screen.getByText(/lost 1 House seat/i)).toBeTruthy();
  });

  it("shows the jobs-led moves readout with its reason", async () => {
    render(<LivePopulationPanel stateId="PA" countryId="US" />);
    await waitFor(() => expect(screen.getByText(/Jobs-led moves/i)).toBeTruthy());
    expect(screen.getByText("+1,234")).toBeTruthy();
    expect(screen.getByText(/going rate/i)).toBeTruthy();
  });

  it("hides the jobs-led reason before a measured turn", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ...payload,
          populationMetrics: { ...payload.populationMetrics, jobsLedMigration: null },
        }),
      } as Response)
    );
    render(<LivePopulationPanel stateId="PA" countryId="US" />);
    await waitFor(() => expect(screen.getByText(/Median age/i)).toBeTruthy());
    expect(screen.queryByText(/going rate/i)).toBeNull();
  });
});
