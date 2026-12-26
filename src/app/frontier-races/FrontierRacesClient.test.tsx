/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrontierRacesClient } from "./FrontierRacesClient";

vi.mock("@/components/CountryFlag", () => ({
  CountryFlag: ({ country }: { country: string }) => <span data-testid={`flag-${country}`} />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SAMPLE_PAYLOAD = {
  races: [
    {
      id: "orbital-launch",
      label: "Orbital Launch",
      method: "Heavy Lift Rocketry",
      opensYear: 1953,
      threshold: 1000,
      status: "open",
      winner: null,
      licenceTurn: null,
      leaderboard: [
        {
          rank: 1,
          kind: "country",
          id: "US",
          name: "United States",
          points: 400,
          progress: 0.4,
        },
        {
          rank: 2,
          kind: "corporation",
          id: "corp-1",
          name: "Aero Dynamics",
          points: 200,
          progress: 0.2,
        },
      ],
    },
    {
      id: "fusion-power",
      label: "Fusion Power",
      method: "Tokamak Reactor",
      opensYear: 1985,
      threshold: 2000,
      status: "pending",
      winner: null,
      licenceTurn: null,
      leaderboard: [],
    },
    {
      id: "jet-engine",
      label: "Jet Engine",
      method: "Axial Turbojet",
      opensYear: 1950,
      threshold: 500,
      status: "won",
      winner: { name: "United Kingdom", points: 500, turn: 12 },
      licenceTurn: 36,
      leaderboard: [
        {
          rank: 1,
          kind: "country",
          id: "UK",
          name: "United Kingdom",
          points: 500,
          progress: 1,
        },
      ],
    },
  ],
  options: {
    country: {
      id: "US",
      name: "United States",
      costPerPointLocal: 100,
      currency: "USD",
    },
    corporations: [],
  },
};

describe("FrontierRacesClient", () => {
  it("renders KPI summary strip, status filter tabs, country flags, and links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(SAMPLE_PAYLOAD))
    );

    render(<FrontierRacesClient />);

    expect(await screen.findByText("Orbital Launch")).toBeTruthy();

    // KPI tiles
    expect(screen.getByText("Total programmes").parentElement?.textContent).toContain("3");
    expect(screen.getByText("Open now").parentElement?.textContent).toContain("1");
    expect(screen.getAllByText("Upcoming")[0]?.parentElement?.textContent).toContain("1");
    expect(screen.getAllByText("Completed")[0]?.parentElement?.textContent).toContain("1");

    // Advisory strip shown because open race + funding options exist
    expect(screen.getByText("Actionable programmes (1)")).toBeTruthy();

    // Country flag + link and corporation link
    expect(screen.getByTestId("flag-US")).toBeTruthy();
    const usLink = screen.getByRole("link", { name: "United States" });
    expect(usLink.getAttribute("href")).toBe("/country/us");
    const corpLink = screen.getByRole("link", { name: "Aero Dynamics" });
    expect(corpLink.getAttribute("href")).toBe("/corporation/corp-1");

    // Filter tabs switch visible programmes
    const tablist = screen.getByRole("tablist", { name: "Filter programmes by status" });
    fireEvent.click(within(tablist).getByRole("tab", { name: (name) => name.startsWith("Open") }));
    expect(screen.getByText("Orbital Launch")).toBeTruthy();
    expect(screen.queryByText("Fusion Power")).toBeNull();
    expect(screen.queryByText("Jet Engine")).toBeNull();

    fireEvent.click(
      within(tablist).getByRole("tab", { name: (name) => name.startsWith("Upcoming") })
    );
    expect(screen.getByText("Fusion Power")).toBeTruthy();
    expect(screen.queryByText("Orbital Launch")).toBeNull();

    fireEvent.click(
      within(tablist).getByRole("tab", { name: (name) => name.startsWith("Completed") })
    );
    expect(screen.getByText("Jet Engine")).toBeTruthy();
    expect(screen.queryByText("Fusion Power")).toBeNull();
  });

  it("renders a retryable error state when loading fails", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) return new Response("err", { status: 500 });
        return Response.json(SAMPLE_PAYLOAD);
      })
    );

    render(<FrontierRacesClient />);

    expect(await screen.findByText("Could not load the races.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Orbital Launch")).toBeTruthy();
    expect(calls).toBe(2);
  });
});
