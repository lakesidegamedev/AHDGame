/** @vitest-environment happy-dom */
import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { EstatesFlagship } from "./EstatesFlagship";
import type { EstateView, EstateSummaryView } from "../../useCabinetOffice";

afterEach(cleanup);

function estate(p: Partial<EstateView>): EstateView {
  return {
    _id: "e1",
    countryId: "US",
    portfolioKey: "education",
    positionId: "secretary_of_education",
    archetypeId: "public_school",
    name: "Lincoln High",
    icon: "school",
    fundingLevel: "standard",
    tier: 0,
    condition: 100,
    outputBase: 5000,
    upkeepBase: 60,
    siteScope: "region",
    siteId: "US-CA",
    createdTurn: 1,
    effectiveOutput: 5000,
    effectiveUpkeep: 60,
    ...p,
  };
}

const summary: EstateSummaryView = {
  count: 2,
  totalUpkeep: 200,
  envelope: 150_000_000_000,
  portfolioKey: "education",
  bySite: { "US-CA": { "education.highSchoolGradRate": 0.02 } },
};

const regions = [
  { id: "US-CA", name: "California" },
  { id: "US-NY", name: "New York" },
];

function renderFlagship(
  estates: EstateView[],
  canAct = true,
  onUpdate = vi.fn(),
  ministerialActions?: number,
  cabinetVersion?: "v1" | "v2"
) {
  return render(
    <EstatesFlagship
      countryCode="us"
      positionId="secretary_of_education"
      portfolioKey="education"
      estates={estates}
      estateSummary={summary}
      ministerialActions={ministerialActions}
      cabinetVersion={cabinetVersion}
      canAct={canAct}
      currencySymbol="$"
      regions={regions}
      targetCountries={[]}
      onUpdate={onUpdate}
    />
  );
}

describe("EstatesFlagship", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  });

  it("renders the roster with an estate name and the Open button", () => {
    renderFlagship([estate({}), estate({ _id: "e2", name: "Roosevelt High" })]);
    expect(screen.getByText("Lincoln High")).toBeTruthy();
    expect(screen.getByText("Open estate")).toBeTruthy();
  });

  it("opens the panel and posts an open request", async () => {
    renderFlagship([estate({})]);
    fireEvent.click(screen.getByText("Open estate"));
    expect(screen.getByText("Open a new facility")).toBeTruthy();
    fireEvent.click(screen.getByText("Authorize · 1 action"));
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledWith(
      "/api/country/us/executive/cabinet/secretary_of_education/estates/open",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("disables Open when canAct is false", () => {
    renderFlagship([estate({})], false);
    expect((screen.getByText("Open estate") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the budget tab envelope when switched", () => {
    renderFlagship([estate({})]);
    fireEvent.click(screen.getByText("Budget"));
    expect(screen.getByText("Portfolio discretionary budget")).toBeTruthy();
  });

  it("shows the ministerial actions the estate routes spend", () => {
    renderFlagship([estate({})], true, vi.fn(), 0);
    const line = screen.getByTestId("estate-ministerial-actions");
    expect(line.textContent).toContain("0/4 left.");
    expect(line.textContent).toContain("Refills to 4 actions at midnight Eastern Time.");
  });

  it("shows the 24-turn recharge copy for a cabinet v2 country", () => {
    renderFlagship([estate({})], true, vi.fn(), 0, "v2");
    const line = screen.getByTestId("estate-ministerial-actions");
    expect(line.textContent).toContain("0/4 left.");
    expect(line.textContent).toContain("Recharges 1 action every 24 turns, up to 4.");
    expect(line.textContent).not.toContain("midnight Eastern Time");
  });

  it("omits the ministerial action line when the balance is unknown", () => {
    renderFlagship([estate({})]);
    expect(screen.queryByTestId("estate-ministerial-actions")).toBeNull();
  });
});
