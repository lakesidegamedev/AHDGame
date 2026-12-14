// @vitest-environment happy-dom
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enAppropriations from "../../../messages/en/appropriations.json";
import { buildSupplyStatement, projectSupplyStatement } from "@/lib/appropriations/rules/statement";
import { resolveNationalBudgetProfile } from "@/lib/appropriations/rules/countryBudgetProfile";
import { OmnibusAmendmentPanel } from "./OmnibusAmendmentPanel";
import { SupplyExpirationBanner } from "./SupplyExpirationBanner";

function render(ui: ReactElement) {
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale="en" messages={enAppropriations}>
        {children}
      </NextIntlClientProvider>
    ),
  });
}

vi.mock("@/contexts/useGameClock", () => ({
  useGameClock: () => ({
    currentTurn: 10,
    formatRemainingTurns: (targetTurn: number) => ({
      text: `${Math.max(0, targetTurn - 10)}h`,
    }),
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const baseStatement = buildSupplyStatement({
  book: {
    basis: "national-budget",
    baselineTotal: 1000,
    lines: [
      {
        id: "edu",
        programId: "education",
        title: "Education",
        category: "Education",
        kind: "annual",
        source: "program",
        baselineAnnual: 400,
        fixed: false,
      },
      {
        id: "ss",
        programId: "social_security",
        title: "Social Security",
        category: "Benefits",
        kind: "standing",
        source: "program",
        baselineAnnual: 600,
        fixed: true,
      },
    ],
  },
  currencyCode: "USD",
  fiscalYear: 2028,
  turn: 10,
  startTurn: 1,
  fiscalStart: 40,
  economicEscalationRate: 4.5,
});

describe("SupplyExpirationBanner and OmnibusAmendmentPanel", () => {
  it("explains the renewal date and continued funding alongside the voting route", () => {
    render(
      <SupplyExpirationBanner
        expiration={{
          status: "opening",
          currentTurn: 10,
          fundedThrough: 39,
          expiresOnTurn: 40,
          turnsRemaining: 30,
          expired: false,
          carryForwardOnLapse: true,
          activeOmnibusBillId: null,
          activeOmnibusTitle: null,
          activeOmnibusChamber: null,
          activeOmnibusRevision: 0,
          activeOmnibusPingPongRound: 0,
        }}
      />
    );
    expect(screen.getByText("Renewal turn 40 · 30h")).toBeTruthy();
    expect(screen.getByText((text) => text.includes("current funding continues"))).toBeTruthy();
  });
  it("renders the live budget expiration countdown and urgent shutdown state", () => {
    const { rerender } = render(
      <SupplyExpirationBanner
        expiration={{
          status: "opening",
          currentTurn: 10,
          fundedThrough: 39,
          expiresOnTurn: 40,
          turnsRemaining: 30,
          expired: false,
          activeOmnibusBillId: "bill-1",
          activeOmnibusTitle: "FY 2028 Omnibus",
          activeOmnibusChamber: "senate",
          activeOmnibusRevision: 1,
          activeOmnibusPingPongRound: 1,
        }}
      />
    );
    expect(screen.getByText(/Expires turn 40 · 30h/)).toBeTruthy();
    expect(
      screen.getByText(/Previously approved spending levels remain in effect through turn 39/)
    ).toBeTruthy();
    expect(screen.getByText(/View active omnibus: FY 2028 Omnibus/)).toBeTruthy();

    rerender(
      <SupplyExpirationBanner
        expiration={{
          status: "shutdown",
          currentTurn: 40,
          fundedThrough: null,
          expiresOnTurn: null,
          turnsRemaining: 0,
          expired: true,
          activeOmnibusBillId: null,
          activeOmnibusTitle: null,
          activeOmnibusChamber: null,
          activeOmnibusRevision: 0,
          activeOmnibusPingPongRound: 0,
        }}
      />
    );
    expect(screen.getByText(/Expired \(shutdown active\)/)).toBeTruthy();
  });

  it("lets the sitting Majority Leader amend spending via quick-set sliders and submit a binding FOR whip", async () => {
    const plan = {
      kind: "omnibus" as const,
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "none" as const },
      lines: [{ programId: "education", percent: 50 }],
    };
    const statement = projectSupplyStatement(baseStatement, plan);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        revision: 1,
        message: "Omnibus amended (Revision 1). Party whipped FOR (10 NPPs fell in line).",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const onAmended = vi.fn();

    render(
      <OmnibusAmendmentPanel
        billId="bill-1"
        currentChamber="house"
        status="active"
        plan={plan}
        statement={statement}
        amendmentRevision={0}
        chamberApprovedRevision={undefined}
        pingPongRound={0}
        amendments={[]}
        canAmend={true}
        onAmended={onAmended}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Amend spending & whip party FOR/ }));
    fireEvent.click(screen.getByRole("button", { name: "150%" }));

    // Reconciled Year 1 = 400*1.5 + 600 = $1,200.00; Four-year total = $4,800.00.
    expect(screen.getByText("$1,200.00")).toBeTruthy();
    expect(screen.getByText("$4,800.00")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Apply amendment & whip party FOR/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/congress/bills/bill-1",
        expect.objectContaining({ method: "POST" })
      );
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      action: "amend_omnibus",
      lines: [{ programId: "education", percent: 150 }],
      escalation: { mode: "none" },
    });
    expect(onAmended).toHaveBeenCalledTimes(1);
  });

  it("displays bicameral reconciliation status and amendment history with binding whip summaries to viewers", () => {
    const plan = {
      kind: "omnibus" as const,
      durationYears: 4,
      periodStart: 40,
      escalation: { mode: "none" as const },
      lines: [{ programId: "education", percent: 125 }],
    };
    render(
      <OmnibusAmendmentPanel
        billId="bill-1"
        currentChamber="house"
        status="active"
        plan={plan}
        statement={projectSupplyStatement(baseStatement, plan)}
        amendmentRevision={1}
        chamberApprovedRevision={{ house: 0, senate: 1 }}
        pingPongRound={1}
        amendments={[
          {
            revision: 1,
            chamber: "senate",
            round: 0,
            amendedByCharacterId: "c1",
            amendedByName: "Sen. Leader",
            amendedByParty: "1",
            amendedAt: "2026-12-09T15:00:00.000Z",
            amendedOnTurn: 35,
            note: "Raised education spending.",
            changedLines: [
              { programId: "education", title: "Education", fromPercent: 50, toPercent: 125 },
            ],
            previousEscalation: { mode: "none" },
            newEscalation: { mode: "none" },
            whipSummary: {
              partyId: "1",
              partyName: "Democratic Party",
              fellInLine: 48,
              ignored: 2,
              notifiedPlayers: 5,
              nppWhipAttemptNumber: 3,
            },
          },
        ]}
        canAmend={false}
        onAmended={() => {}}
      />
    );

    expect(screen.getByText(/Bicameral round-trip 1/)).toBeTruthy();
    expect(screen.getByText(/Education: 50% to 125%/)).toBeTruthy();
    expect(
      screen.getByText(/Binding FOR whip issued \(Democratic Party\): 48 NPPs fell in line/)
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Amend spending/ })).toBeNull();
  });

  it("skins unicameral countries (UK) with their own chamber, 5-year Finance Bill copy, and country docket link", () => {
    const ukProfile = resolveNationalBudgetProfile("UK");
    const ukPlan = {
      kind: "omnibus" as const,
      durationYears: 5,
      periodStart: 40,
      escalation: { mode: "none" as const },
      lines: [{ programId: "education", percent: 110 }],
    };
    const ukStatement = projectSupplyStatement({ ...baseStatement, currencyCode: "GBP" }, ukPlan);

    render(
      <>
        <SupplyExpirationBanner
          expiration={{
            countryId: "UK",
            docketUrl: "/country/uk/budget/appropriations",
            scopeAdjective: "national",
            measureLabel: "5-year Finance Bill",
            legislatureName: "Parliament",
            executiveTitle: "Prime Minister",
            status: "funded",
            currentTurn: 10,
            fundedThrough: 279,
            expiresOnTurn: 280,
            turnsRemaining: 270,
            expired: false,
            activeOmnibusBillId: null,
            activeOmnibusTitle: null,
            activeOmnibusChamber: null,
            activeOmnibusRevision: 0,
            activeOmnibusPingPongRound: 0,
          }}
        />
        <OmnibusAmendmentPanel
          billId="uk-bill-1"
          currentChamber="commons"
          status="active"
          plan={ukPlan}
          statement={ukStatement}
          budgetProfile={ukProfile}
          amendmentRevision={0}
          chamberApprovedRevision={undefined}
          pingPongRound={0}
          amendments={[]}
          canAmend={true}
          onAmended={() => {}}
        />
      </>
    );

    expect(screen.getByText(/National budget expiration timer/i)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Open national budget docket/i }).getAttribute("href")
    ).toBe("/country/uk/budget/appropriations");
    expect(screen.getByText("House of Commons")).toBeTruthy();
    expect(screen.queryByText("United States Senate")).toBeNull();
    expect(screen.getByText(/Floor spending amendments & chamber status/)).toBeTruthy();
  });
});
