/** @vitest-environment happy-dom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ElectionResultsResponse, NationalResults } from "@/lib/elections/liveResults/types";
import { ParliamentaryResultsView } from "./ParliamentaryResultsView";

afterEach(cleanup);

const data: ElectionResultsResponse = {
  election: {
    id: "r1",
    countryId: "JP",
    electionType: "sangiin",
    state: "R1",
    status: "resolved",
    cycle: 3,
    electionYear: 2000,
    currentTurn: 10,
    startTurn: 1,
    endTurn: 9,
    totalSeats: 10,
  },
  candidates: [],
  units: [],
  national: null,
  summary: {
    totalVotes: 0,
    unitsReporting: 0,
    unitsCalled: 0,
    totalUnits: 0,
    projectedWinner: null,
  },
  isAdmin: false,
  lastUpdated: "2026-07-07T12:00:00Z",
};

const national: NationalResults = {
  style: "westminster",
  chamberLabel: "House of Councillors",
  totalSeats: 20,
  majorityThreshold: 11,
  totalRegions: 2,
  regionsDeclared: 1,
  parties: [
    {
      party: "A",
      name: "Party A",
      abbreviation: "A",
      color: "#f00",
      declaredSeats: 9,
      projectedSeats: 13,
    },
    {
      party: "B",
      name: "Party B",
      abbreviation: "B",
      color: "#00f",
      declaredSeats: 1,
      projectedSeats: 1,
    },
  ],
  regions: [],
  projection: { kind: "tooEarly" },
};

describe("ParliamentaryResultsView", () => {
  it("shows a pending chamber alongside its vacant seats and signed overage", () => {
    render(
      <ParliamentaryResultsView
        data={{
          ...data,
          national: {
            ...national,
            seatBalance: { vacantSeats: 4, unallocatedSeats: 3, discrepancy: -1 },
          },
        }}
      />
    );
    expect(screen.getByText("20 seats · 11 for a majority")).toBeTruthy();
    expect(screen.getByText("1 of 2 declared")).toBeTruthy();
    const row = (label: string) => screen.getByText(label).parentElement!;
    expect(within(row("Party A")).getByText("9 / 13 proj.")).toBeTruthy();
    expect(within(row("Party B")).getByText("1 / 1 proj.")).toBeTruthy();
    const balance = ["Vacant holdover seats", "Unallocated seats", "Seat discrepancy"].reduce(
      (sum, label) => sum + Number(row(label).lastElementChild?.textContent),
      0
    );
    expect(balance + 13 + 1).toBe(20);
    expect(within(row("Seat discrepancy")).getByText("-1")).toBeTruthy();
  });

  it("shows the unallocated remainder of legacy snapshots", () => {
    render(<ParliamentaryResultsView data={{ ...data, national }} />);
    const row = screen.getByText("Unallocated seats").parentElement!;
    expect(within(row).getByText("6")).toBeTruthy();
    expect(screen.queryByText("Vacant holdover seats")).toBeNull();
  });
});
