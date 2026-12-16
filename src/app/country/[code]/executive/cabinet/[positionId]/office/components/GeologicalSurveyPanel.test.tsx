/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import messages from "../../../../../../../../../messages/en/corporations.json";
import type { ProspectingSurveyRow } from "@/components/extraction/types";
import { GeologicalSurveyPanel } from "./GeologicalSurveyPanel";

const surveyMock = vi.hoisted(() => ({
  useProspectingSurveys: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string | number>) => {
    const template = (messages.corporations.prospecting as Record<string, string>)[key] ?? key;
    if (!values) return template;
    return template.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? `{${k}}`));
  },
}));

vi.mock("@/hooks/useProspectingSurveys", () => ({
  useProspectingSurveys: surveyMock.useProspectingSurveys,
}));

vi.mock("@/hooks/useGameEvents", () => ({
  useGameTurnStatus: () => ({ currentTurn: 564 }),
}));

vi.mock("@/components/extraction/CommissionSurveyModal", () => ({
  CommissionSurveyModal: () => <div>commission modal</div>,
}));

vi.mock("@/components/extraction/ProspectingSurveyList", () => ({
  ProspectingSurveyList: ({ surveys }: { surveys: ProspectingSurveyRow[] }) => (
    <div data-testid="survey-list">
      {surveys.length === 0 ? "empty" : surveys.map((s) => `${s._id}:${s.initiatorType}`).join(",")}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  surveyMock.useProspectingSurveys.mockReset();
});

function survey(
  over: Partial<ProspectingSurveyRow> & Pick<ProspectingSurveyRow, "_id" | "initiatorType">
): ProspectingSurveyRow {
  return {
    countryId: "US",
    stateId: "MN",
    resource: "iron",
    startedTurn: 564,
    completesTurn: 570,
    costAnchor: 500_000,
    status: "active",
    ...over,
  };
}

describe("GeologicalSurveyPanel", () => {
  it("defaults to Federal surveys only and lets the secretary toggle to All", () => {
    const fed = survey({ _id: "fed-1", initiatorType: "national_government" });
    const corpA = survey({ _id: "corp-1", initiatorType: "corporation", corporationName: "Acme" });
    const corpB = survey({ _id: "corp-2", initiatorType: "corporation", corporationName: "Beta" });

    surveyMock.useProspectingSurveys.mockReturnValue({
      surveys: [fed, corpA, corpB],
      mySurveys: [fed],
      currentTurn: 564,
      loading: false,
      refresh: vi.fn(),
    });

    render(
      <GeologicalSurveyPanel
        countryId="US"
        canAct
        stateOptions={[{ id: "MN", name: "Minnesota" }]}
      />
    );

    const federalTab = screen.getByRole("tab", { name: "Federal (1 active)" });
    const allTab = screen.getByRole("tab", { name: "All (3 active)" });
    expect(federalTab.getAttribute("aria-selected")).toBe("true");
    expect(allTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByTestId("survey-list").textContent).toBe("fed-1:national_government");

    fireEvent.click(allTab);
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("survey-list").textContent).toBe(
      "fed-1:national_government,corp-1:corporation,corp-2:corporation"
    );
  });

  it("offers a one-click Show all surveys shortcut when no federal surveys exist", () => {
    const corpA = survey({ _id: "corp-1", initiatorType: "corporation", corporationName: "Acme" });
    surveyMock.useProspectingSurveys.mockReturnValue({
      surveys: [corpA],
      mySurveys: [],
      currentTurn: 564,
      loading: false,
      refresh: vi.fn(),
    });

    render(
      <GeologicalSurveyPanel
        countryId="US"
        canAct={false}
        stateOptions={[{ id: "MN", name: "Minnesota" }]}
      />
    );

    expect(screen.getByText("No federal geological surveys yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all surveys (1 active)" }));
    expect(screen.getByTestId("survey-list").textContent).toBe("corp-1:corporation");
  });
});
