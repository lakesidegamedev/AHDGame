/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import messages from "../../../../../../../messages/en/corporations.json";
import type { ProspectingSurveyRow } from "@/components/extraction/types";
import ResourceCapacityPanel from "./ResourceCapacityPanel";

const surveyMock = vi.hoisted(() => ({
  useProspectingSurveys: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    (messages.corporations.prospecting as Record<string, string>)[key] ?? key,
}));

vi.mock("@/hooks/useProspectingSurveys", () => ({
  useProspectingSurveys: surveyMock.useProspectingSurveys,
}));
vi.mock("@/components/extraction/ProspectingSurveyList", () => ({
  ProspectingSurveyList: ({
    surveys,
    showState,
  }: {
    surveys: ProspectingSurveyRow[];
    showState?: boolean;
  }) => (
    <div data-testid={showState ? "other-surveys-list" : "state-surveys-list"}>
      {surveys.length === 0
        ? "empty"
        : surveys.map((s) => `${s._id}:${s.stateId}:${s.initiatorType}`).join(",")}
    </div>
  ),
}));
vi.mock("./ProspectModal", () => ({ default: () => <div>prospect modal</div> }));

afterEach(() => {
  cleanup();
  surveyMock.useProspectingSurveys.mockReset();
  surveyMock.useProspectingSurveys.mockReturnValue({
    surveys: [],
    mySurveys: [],
    currentTurn: 556,
    loading: false,
    refresh: vi.fn(),
  });
});

surveyMock.useProspectingSurveys.mockReturnValue({
  surveys: [],
  mySurveys: [],
  currentTurn: 556,
  loading: false,
  refresh: vi.fn(),
});

const baseProps = {
  stateResources: { oil: 24000 },
  stateId: "TX",
  countryId: "US",
  corpId: "corp1",
  isCeo: true,
  prospectingEnabled: true,
};

describe("ResourceCapacityPanel", () => {
  it("offers Prospect to a CEO of a company that is allowed to prospect", () => {
    render(<ResourceCapacityPanel {...baseProps} corpCanProspect />);
    expect(screen.getAllByRole("button", { name: "Prospect" }).length).toBe(1);
  });

  it("hides Prospect from a CEO whose company type is not extraction while still showing state geological surveys when prospecting is enabled", () => {
    render(<ResourceCapacityPanel {...baseProps} corpCanProspect={false} />);
    expect(screen.queryByRole("button", { name: "Prospect" })).toBeNull();
    expect(screen.getByTestId("state-surveys-list")).toBeTruthy();
  });

  it("hides geological surveys section when prospecting is disabled", () => {
    render(<ResourceCapacityPanel {...baseProps} prospectingEnabled={false} corpCanProspect />);
    expect(screen.queryByRole("button", { name: "Prospect" })).toBeNull();
    expect(screen.queryByTestId("state-surveys-list")).toBeNull();
  });

  it("shows only local state surveys and does not render surveys from other states inside the sector panel", () => {
    const localCorpSurvey: ProspectingSurveyRow = {
      _id: "s-local",
      initiatorType: "corporation",
      corporationId: "corp1",
      countryId: "US",
      stateId: "TX",
      resource: "oil",
      startedTurn: 554,
      completesTurn: 560,
      costAnchor: 500_000,
      status: "active",
    };
    const otherCountrySurvey: ProspectingSurveyRow = {
      _id: "s-huabei",
      initiatorType: "corporation",
      corporationId: "corp1",
      countryId: "CN",
      stateId: "HB",
      resource: "coal",
      startedTurn: 555,
      completesTurn: 561,
      costAnchor: 500_000,
      status: "active",
    };
    surveyMock.useProspectingSurveys.mockReturnValue({
      surveys: [localCorpSurvey],
      mySurveys: [localCorpSurvey, otherCountrySurvey],
      currentTurn: 556,
      loading: false,
      refresh: vi.fn(),
    });

    render(<ResourceCapacityPanel {...baseProps} corpCanProspect />);

    expect(surveyMock.useProspectingSurveys).toHaveBeenCalledWith({
      stateId: "TX",
      countryId: "US",
      includeMine: true,
      enabled: true,
    });
    expect(screen.getByText("Survey active")).toBeTruthy();
    expect(screen.getByTestId("state-surveys-list").textContent).toBe("s-local:TX:corporation");
    expect(screen.queryByTestId("other-surveys-list")).toBeNull();
    expect(screen.queryByText(/s-huabei/)).toBeNull();
  });

  it("hides Prospect from a non-CEO even when the company is allowed", () => {
    render(<ResourceCapacityPanel {...baseProps} isCeo={false} corpCanProspect />);
    expect(screen.queryByRole("button", { name: "Prospect" })).toBeNull();
  });

  it("hides resources with no deposits and avoids empty No deposits rows", () => {
    render(
      <ResourceCapacityPanel
        {...baseProps}
        stateResources={{ iron: 240000, timber: 48000, oil: 0, coal: 0 }}
        capacityRows={[
          { resource: "iron", capacity: 240000, desired: 120000, headroom: 120000 },
          { resource: "timber", capacity: 48000, desired: 2400, headroom: 45600 },
        ]}
      />
    );
    expect(screen.getByText("Iron Ore")).toBeTruthy();
    expect(screen.getByText("Timber & Lumber")).toBeTruthy();
    expect(screen.queryByText("Crude Oil")).toBeNull();
    expect(screen.queryByText("Coal")).toBeNull();
    expect(screen.queryByText("No deposits")).toBeNull();
    expect(screen.getByText("2 deposits in this state")).toBeTruthy();
  });

  it("scales deposit capacity, demand, and headroom across Per turn, Daily, and Annual", () => {
    render(
      <ResourceCapacityPanel
        {...baseProps}
        stateResources={{ oil: 24000 }}
        capacityRows={[{ resource: "oil", capacity: 24000, desired: 12000, headroom: 12000 }]}
      />
    );
    // Default is Per turn (24000 / 24 = 1K, 12000 / 24 = 500)
    expect(screen.getByText("Capacity (turn)")).toBeTruthy();
    expect(screen.getByText("State demand (turn)")).toBeTruthy();
    expect(screen.getByText("Free headroom (turn)")).toBeTruthy();
    expect(screen.getByText("1K bbl/turn")).toBeTruthy();
    expect(screen.getAllByText("500 bbl/turn").length).toBe(2);

    fireEvent.click(screen.getByRole("tab", { name: "Daily" }));
    expect(screen.getByText("Capacity (day)")).toBeTruthy();
    expect(screen.getByText("24K bbl/day")).toBeTruthy();
    expect(screen.getAllByText("12K bbl/day").length).toBe(2);

    fireEvent.click(screen.getByRole("tab", { name: "Annual" }));
    expect(screen.getByText("Capacity (yr)")).toBeTruthy();
    expect(screen.getByText("48K bbl/yr")).toBeTruthy();
  });

  it("shows room-elsewhere links inline for present tight deposits and hides absent resource links until expanded", () => {
    render(
      <ResourceCapacityPanel
        {...baseProps}
        stateResources={{ iron: 2400000 }}
        capacityRows={[{ resource: "iron", capacity: 2400000, desired: 2160000, headroom: 240000 }]}
        opportunities={[
          {
            resource: "iron",
            states: [
              {
                stateId: "MI",
                countryId: "US",
                capacity: 5000000,
                desired: 200000,
                headroom: 4800000,
              },
            ],
          },
          {
            resource: "oil",
            states: [
              { stateId: "TX", countryId: "US", capacity: 9600000, desired: 0, headroom: 9600000 },
            ],
          },
        ]}
      />
    );
    expect(screen.getByText("Tight")).toBeTruthy();
    expect(screen.getByText("90% used")).toBeTruthy();
    expect(screen.getByText("MI (US)")).toBeTruthy();
    // Absent oil opportunity is collapsed by default
    expect(screen.queryByText("Crude Oil:")).toBeNull();
    expect(screen.queryByText(/nearly tapped out/i)).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Other resources not found in this state \(1\)/ })
    );
    expect(screen.getByText("Crude Oil:")).toBeTruthy();
    expect(screen.getByText("TX (US)")).toBeTruthy();
  });
});
