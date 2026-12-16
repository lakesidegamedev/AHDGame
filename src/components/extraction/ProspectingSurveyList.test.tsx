/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import messages from "../../../messages/en/corporations.json";
import { ProspectingSurveyList } from "./ProspectingSurveyList";
import type { ProspectingSurveyRow } from "./types";

function formatPlural(template: string, values: Record<string, string | number>): string {
  const pluralResolved = template.replace(
    /\{(\w+),\s*plural,\s*one\s*\{([^}]+)\}\s*other\s*\{([^}]+)\}\}/g,
    (_, key: string, one: string, other: string) => {
      const n = Number(values[key]);
      const chosen = n === 1 ? one : other;
      return chosen.replaceAll("#", String(n));
    }
  );
  return pluralResolved.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

vi.mock("next-intl", () => ({
  useTranslations:
    () =>
    (key: string, values: Record<string, string | number> = {}) => {
      const entry = (messages.corporations.prospecting as Record<string, string>)[key];
      return formatPlural(entry ?? key, values);
    },
}));

afterEach(() => {
  cleanup();
});

const corpSurvey: ProspectingSurveyRow = {
  _id: "s-corp",
  initiatorType: "corporation",
  corporationId: "corp-1",
  corporationName: "Keystone Mining",
  countryId: "US",
  stateId: "PA",
  resource: "iron",
  startedTurn: 554,
  completesTurn: 560,
  costAnchor: 500_000,
  status: "active",
};

const treasurySurvey: ProspectingSurveyRow = {
  _id: "s-gov",
  initiatorType: "national_government",
  countryId: "US",
  stateId: "TX",
  resource: "oil",
  startedTurn: 554,
  completesTurn: 560,
  costAnchor: 500_000,
  status: "active",
};

describe("ProspectingSurveyList", () => {
  it("renders progress bars, turn progress, sponsor badges, and clickable state links", () => {
    render(
      <ProspectingSurveyList
        surveys={[corpSurvey, treasurySurvey]}
        currentTurn={556}
        showState
        highlightCorporationId="corp-1"
        mySurveyIds={new Set(["s-corp", "s-gov"])}
      />
    );

    expect(screen.getByText("Iron Ore")).toBeTruthy();
    expect(screen.getByText("Crude Oil")).toBeTruthy();
    expect(screen.getByText("Your company")).toBeTruthy();
    expect(screen.getByText("Federal government (Yours)")).toBeTruthy();
    expect(screen.getByRole("link", { name: "PA (US)" }).getAttribute("href")).toBe(
      "/country/us/region/PA?tab=resources"
    );
    expect(screen.getByRole("link", { name: "TX (US)" }).getAttribute("href")).toBe(
      "/country/us/region/TX?tab=resources"
    );
    expect(screen.getAllByText("Turn 2 of 6 · 4 turns left (T560)")).toHaveLength(2);
    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(2);
    expect(bars[0].getAttribute("aria-valuenow")).toBe("33");
  });

  it("shows resolving-next-turn at completion and falls back cleanly when currentTurn is unknown", () => {
    const { rerender } = render(<ProspectingSurveyList surveys={[corpSurvey]} currentTurn={560} />);
    expect(screen.getByText("Resolving next turn (T560)")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");

    rerender(<ProspectingSurveyList surveys={[corpSurvey]} currentTurn={0} />);
    expect(screen.getByText("Completes T560")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("renders recent outcomes with sponsor and resolved turn", () => {
    const resolved: ProspectingSurveyRow = {
      ...treasurySurvey,
      _id: "s-done",
      status: "succeeded",
      capacityGained: 12500,
      resolvedTurn: 555,
    };

    render(<ProspectingSurveyList surveys={[resolved]} currentTurn={556} />);
    expect(screen.getByText("Recent outcomes")).toBeTruthy();
    expect(screen.getByText("Federal government")).toBeTruthy();
    expect(screen.getByText("Struck deposits (+12,500)")).toBeTruthy();
    expect(screen.getByText("T555")).toBeTruthy();
  });
});
