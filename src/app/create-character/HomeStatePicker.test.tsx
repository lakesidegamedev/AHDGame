/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { HomeStatePicker } from "./HomeStatePicker";
import type { State } from "@/lib/db/types/state";

vi.mock("./HomeStateMap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./HomeStateMap")>();
  return {
    ...actual,
    HomeStateMap: ({ countryId }: { countryId: string }) => (
      <div data-testid="home-state-map" data-country={countryId} />
    ),
  };
});

function ukRegion(id: string, name: string, economic?: number, social?: number): State {
  return {
    _id: id,
    countryId: "UK",
    regionType: "constituency",
    parentRegionId: "ENG",
    name,
    population: 1_000_000,
    gdp: 100,
    houseDistricts: 10,
    stateSenateSeats: 10,
    region: name,
    votingSystem: "fptp",
    cachedEconomicLean: economic,
    cachedSocialLean: social,
  } as State;
}

const LON = ukRegion("LON", "London", -1.49, 0.61);
const SEE = ukRegion("SEE", "South East England", -0.53, 0.69);

describe("HomeStatePicker median voter lean display", () => {
  it("renders coarse Median Voter Lean without split axis coordinates or partisan lean", () => {
    render(
      <HomeStatePicker
        countryId="UK"
        states={[LON, SEE]}
        value=""
        onChange={() => {}}
        playerCounts={{}}
        position={{ economic: 0, social: 0 }}
        regionNoun="region"
      />
    );

    expect(screen.getByTestId("home-state-map").getAttribute("data-country")).toBe("UK");

    const london = within(screen.getByRole("radio", { name: /London/ }));
    expect(london.getByText("Median Voter Lean: Center Left")).toBeTruthy();

    const southEast = within(screen.getByRole("radio", { name: /South East England/ }));
    expect(southEast.getByText("Median Voter Lean: Center Right")).toBeTruthy();

    expect(screen.queryByText(/Electoral lean/i)).toBeNull();
    expect(screen.queryByText(/Economic:/i)).toBeNull();
    expect(screen.queryByText(/Social:/i)).toBeNull();
  });

  it("shows a subtle Close match pill for nearby regions and Lean not yet derived when missing", () => {
    const farRegion = ukRegion("FAR", "Faraway", 4.5, 4.5);
    const unseededRegion = ukRegion("RAW", "Unseeded");

    render(
      <HomeStatePicker
        states={[SEE, farRegion, unseededRegion]}
        value=""
        onChange={() => {}}
        playerCounts={{}}
        position={{ economic: 0, social: 0 }}
        regionNoun="region"
      />
    );

    expect(screen.queryByTestId("home-state-map")).toBeNull();

    const southEast = within(screen.getByRole("radio", { name: /South East England/ }));
    expect(southEast.getByText("Close match")).toBeTruthy();

    const far = within(screen.getByRole("radio", { name: /Faraway/ }));
    expect(far.queryByText("Close match")).toBeNull();

    const raw = within(screen.getByRole("radio", { name: /Unseeded/ }));
    expect(raw.getByText("Lean not yet derived")).toBeTruthy();
  });
});
