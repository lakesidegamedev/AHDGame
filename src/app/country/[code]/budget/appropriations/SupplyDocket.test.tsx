/** @vitest-environment happy-dom */
import type { ReactElement } from "react";
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import enAppropriations from "../../../../../../messages/en/appropriations.json";
import deAppropriations from "../../../../../../messages/de/appropriations.json";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { resolveNationalBudgetProfile } from "@/lib/appropriations/rules/countryBudgetProfile";
import { buildSupplyStatement } from "@/lib/appropriations/rules/statement";
import { SupplyForm } from "./SupplyDocket";

function render(ui: ReactElement, locale: "en" | "de" = "en") {
  const messages = locale === "de" ? deAppropriations : enAppropriations;
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale={locale} messages={messages}>
        {children}
      </NextIntlClientProvider>
    ),
  });
}

const testStatement = buildSupplyStatement({
  book: {
    basis: "national-budget",
    baselineTotal: 1100,
    lines: [
      {
        id: "grants",
        programId: "grant",
        title: "Research grants",
        category: "Research",
        kind: "annual",
        source: "program",
        baselineAnnual: 100,
        fixed: false,
      },
      {
        id: "pensions",
        programId: "benefit",
        title: "Pensions",
        category: "Benefits",
        kind: "standing",
        source: "program",
        baselineAnnual: 1000,
        fixed: true,
      },
    ],
  },
  state: {
    revision: 1,
    grants: [
      {
        billId: "prior",
        kind: "annual",
        periodStart: 48,
        effectiveTurn: 48,
        through: 95,
        lines: [{ programId: "grant", percent: 80 }],
      },
    ],
  },
  currencyCode: "USD",
  fiscalYear: 2027,
  turn: 50,
  startTurn: 1,
  fiscalStart: 48,
});

const regionalView: SupplyDocketView = {
  scopeName: "Texas",
  turn: 50,
  sponsors: [{ chamber: "stateSenate", label: "My regional seat", viaParty: false }],
  docket: {
    status: "funded",
    statement: testStatement,
    fundedThrough: 95,
    periodStart: 48,
    nextPeriodStart: 96,
    programs: [
      {
        programId: "grant",
        title: "Research grants",
        protected: false,
        percent: 80,
        currentPeriodPercent: 80,
        nextPeriodPercent: 80,
      },
      {
        programId: "benefit",
        title: "Pensions",
        protected: true,
        percent: 100,
        currentPeriodPercent: 100,
        nextPeriodPercent: 100,
      },
    ],
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("legislative funding docket (regional / non-US annual)", () => {
  it("files only changed funding lines and links to the chamber vote", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "new-bill" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="UK"
        view={{
          ...regionalView,
          scopeName: "United Kingdom",
          sponsors: [{ chamber: "commons", label: "House of Commons", viaParty: false }],
        }}
      />
    );
    expect(screen.queryByRole("spinbutton", { name: /pensions/i })).toBeNull();
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByLabelText("Find a program or category"), {
      target: { value: "Pensions" },
    });
    expect(
      fireEvent.keyDown(screen.getByLabelText("Find a program or category"), { key: "Enter" })
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Proposed rate for Research grants")).toBeNull();
    expect(screen.getByText("$1,000", { selector: "dd" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toBe("/api/country/uk/legislature/bills");
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      chamber: "commons",
      supplyPlan: { kind: "annual", periodStart: 96, lines: [{ programId: "grant", percent: 0 }] },
    });
    expect(
      (await screen.findByRole("link", { name: "View the bill and vote" })).getAttribute("href")
    ).toBe("/congress/bills/new-bill");
  });

  it("drops annual edits when filing a regional continuation through a party member", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "regional" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="US"
        stateId="TX"
        view={{
          ...regionalView,
          sponsors: [
            {
              chamber: "stateSenate",
              label: "Party legislator",
              viaParty: true,
              usesStateStrength: true,
            },
          ],
        }}
      />
    );
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "120" },
    });
    fireEvent.change(screen.getByLabelText("Measure"), { target: { value: "continuation" } });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    const link = await screen.findByRole("link", { name: "View the bill and vote" });
    expect(link.getAttribute("href")).toBe("/country/us/region/TX/legislature/bills/regional");
    expect(send.mock.calls[0][0]).toBe("/api/country/us/region/TX/legislature/bills");
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      proposeViaPartyNpp: true,
      expectStatePartyStrength: true,
      supplyPlan: { kind: "continuation", periodStart: 96, lines: [] },
    });
  });

  it("shows the last enacted rate as the renewal baseline during a shutdown", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "reopened" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="UK"
        view={{
          ...regionalView,
          scopeName: "United Kingdom",
          sponsors: [{ chamber: "commons", label: "House of Commons", viaParty: false }],
          docket: {
            ...regionalView.docket,
            status: "shutdown",
            fundedThrough: null,
            programs: [{ ...regionalView.docket.programs[0], percent: 0 }],
            statement: {
              ...testStatement,
              currentTotal: 1000,
              lines: testStatement.lines.map((line) =>
                line.programId === "grant" ? { ...line, currentAnnual: 0, currentPercent: 0 } : line
              ),
            },
          },
        }}
      />
    );
    const amount = screen.getByLabelText("Proposed rate for Research grants") as HTMLInputElement;
    expect(amount.value).toBe("80");
    expect(screen.getByText("0% active")).toBeTruthy();
    expect(screen.getByText("+$80", { selector: "dd" })).toBeTruthy();
    expect(
      screen.getByText("Change from renewing existing rates").nextElementSibling?.textContent
    ).toBe("$0");
    fireEvent.change(amount, { target: { value: "125" } });
    expect(screen.getByText("Change from in force").nextElementSibling?.textContent).toBe("+$125");
    expect(
      screen.getByText("Change from renewing existing rates").nextElementSibling?.textContent
    ).toBe("+$45");
    expect(screen.getByText("+$45 vs renewal")).toBeTruthy();
    fireEvent.change(amount, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await screen.findByRole("link", { name: "View the bill and vote" });
    expect(JSON.parse(send.mock.calls[0][1].body).supplyPlan).toEqual({
      kind: "annual",
      periodStart: 48,
      lines: [{ programId: "grant", percent: 0 }],
    });
  });

  it("rejects an out-of-range edit even after the program is hidden by search", () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="UK"
        view={{
          ...regionalView,
          sponsors: [{ chamber: "commons", label: "Commons", viaParty: false }],
        }}
      />
    );
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "201" },
    });
    fireEvent.change(screen.getByLabelText("Find a program or category"), {
      target: { value: "Pensions" },
    });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    expect(screen.getByRole("alert").textContent).toContain("Research grants");
    expect(send).not.toHaveBeenCalled();
  });

  it("requires a distinct confirmation click when filing would risk an election", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: "Election before vote", requiresElectionRiskConfirmation: true },
          { status: 409 }
        )
      )
      .mockResolvedValueOnce(Response.json({ billId: "confirmed" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="UK"
        view={{
          ...regionalView,
          sponsors: [{ chamber: "commons", label: "Commons", viaParty: false }],
        }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm election risk and file bill" })
    );
    await screen.findByRole("link", { name: "View the bill and vote" });
    expect(JSON.parse(send.mock.calls[0][1].body).confirmElectionRisk).toBeUndefined();
    expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({
      confirmElectionRisk: true,
      supplyPlan: { lines: [] },
    });
  });
});

describe("US four-year presidential omnibus appropriations docket", () => {
  const programs = [
    {
      programId: "us.sec.agriculturalParity",
      title: "Agricultural support",
      annual: 100,
      protected: false,
    },
    {
      programId: "us.health.outcomes.primary",
      title: "Hospital research",
      annual: 200,
      protected: false,
    },
    { programId: "benefit", title: "Protected pension", annual: 1000, protected: true },
  ];

  function buildOmnibusView(overrides?: Partial<SupplyDocketView>): SupplyDocketView {
    return {
      scopeName: "United States",
      turn: 97,
      sponsors: [{ chamber: "house", label: "President (starts in the House)", viaParty: false }],
      omnibusAuthority: {
        presidentCharacterId: "pres-1",
        presidentName: "President Alpha",
        isPresident: true,
        isDelegate: false,
        canDraft: true,
        activeDelegation: null,
      },
      docket: {
        status: "transition",
        fundedThrough: 183,
        periodStart: 88,
        nextPeriodStart: 136,
        omnibus: {
          enabled: true,
          presidentialAnchorTurn: 96,
          nextPresidentialElectionTurn: 288,
          staggeredCycleDeadlineTurn: 184,
          economicFactors: {
            gdpGrowth: 2.5,
            inflationRate: 2.5,
            combinedAnnualRate: 5,
          },
          activeGrant: null,
        },
        programs: programs.map(({ programId, title, protected: standing }) => ({
          programId,
          title,
          protected: standing,
          percent: 100,
          currentPeriodPercent: 100,
          nextPeriodPercent: 100,
        })),
        statement: buildSupplyStatement({
          book: {
            basis: "national-budget",
            baselineTotal: 1300,
            lines: programs.map((program) => ({
              id: program.programId,
              programId: program.programId,
              title: program.title,
              category: "Programs",
              kind: program.protected ? "standing" : "annual",
              source: "program",
              baselineAnnual: program.annual,
              fixed: program.protected,
            })),
          },
          currencyCode: "USD",
          fiscalYear: 2029,
          turn: 97,
          startTurn: 1,
          fiscalStart: 40,
          presidentialAnchorTurn: 96,
          economicEscalationRate: 5,
        }),
      },
      ...overrides,
    };
  }

  it("renders sliders, all seven quick-set buttons (25% to 200%), auto-increase toggle, and files a single House omnibus", async () => {
    const send = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith("/delegate")) {
        return Promise.resolve(
          Response.json({
            candidates: [{ id: "char-sec", name: "Secretary Beta", currentOffice: "Treasury" }],
          })
        );
      }
      return Promise.resolve(Response.json({ billId: "omnibus-bill-1" }));
    });
    vi.stubGlobal("fetch", send);

    render(<SupplyForm countryId="US" view={buildOmnibusView()} />);

    expect(
      screen.getByRole("heading", { name: "Post-election transition funding in force" })
    ).toBeTruthy();

    // All 7 automatic quick-set buttons are present at the top.
    for (const pct of ["25%", "50%", "100%", "125%", "150%", "175%", "200%"]) {
      expect(screen.getByRole("button", { name: pct })).toBeTruthy();
    }

    // Clicking 150% moves every adjustable slider immediately and updates Year 1 spending.
    fireEvent.click(screen.getByRole("button", { name: "150%" }));
    expect(
      (screen.getByLabelText("Funding slider for Agricultural support") as HTMLInputElement).value
    ).toBe("150");
    expect(
      (screen.getByLabelText("Funding slider for Hospital research") as HTMLInputElement).value
    ).toBe("150");
    // Year 1 total = 100*1.5 + 200*1.5 + 1000 protected = 1,450
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$1,450");

    // Dragging an individual slider overrides just that program.
    fireEvent.change(screen.getByLabelText("Funding slider for Agricultural support"), {
      target: { value: "50" },
    });
    // Year 1 total = 50 + 300 + 1000 = 1,350
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$1,350");

    // Explicit auto-increase toggle: enable GDP/inflation first, then switch to preset +5%/yr.
    fireEvent.click(screen.getByLabelText(/Auto-increase spending every year/));
    expect(screen.getByText(/Grow with GDP and inflation/)).toBeTruthy();
    expect(screen.getByText(/Auto-increase with GDP and inflation \(5\.0%\/yr/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Grow at a preset annual rate"));
    fireEvent.click(screen.getByRole("button", { name: "+5%/yr" }));
    expect(screen.getByText(/Auto-increase at \+5% per year/)).toBeTruthy();

    // Introduce omnibus into the House.
    fireEvent.click(
      screen.getByRole("button", { name: "Introduce four-year omnibus in the House" })
    );
    await screen.findByRole("link", { name: "View the bill and vote" });
    const postCall = send.mock.calls.find(
      ([url, init]) => url === "/api/country/us/legislature/bills" && init?.method === "POST"
    );
    expect(postCall).toBeTruthy();
    const posted = JSON.parse(postCall![1].body);
    expect(posted.chamber).toBe("house");
    expect(posted.provisions).toEqual([]);
    expect(posted.supplyPlan).toEqual({
      periodStart: 88,
      kind: "omnibus",
      durationYears: 4,
      escalation: { mode: "preset", annualPercent: 5 },
      lines: [
        { programId: "us.sec.agriculturalParity", percent: 50 },
        { programId: "us.health.outcomes.primary", percent: 150 },
      ],
    });
  });

  it("lets the President assign a delegate and shows read-only notice to non-drafters", async () => {
    const send = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith("/delegate") && init?.method === "POST") {
        return Promise.resolve(
          Response.json({
            delegation: {
              presidentCharacterId: "pres-1",
              delegateCharacterId: "char-sec",
              delegateName: "Secretary Beta",
              delegatedAtTurn: 97,
            },
          })
        );
      }
      return Promise.resolve(
        Response.json({
          candidates: [{ id: "char-sec", name: "Secretary Beta", currentOffice: "Treasury" }],
        })
      );
    });
    vi.stubGlobal("fetch", send);

    render(<SupplyForm countryId="US" view={buildOmnibusView()} />);
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Secretary Beta/ })).toBeTruthy()
    );
    fireEvent.change(screen.getByLabelText("Delegate omnibus writer"), {
      target: { value: "char-sec" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Assign delegate" }));
    expect(await screen.findByText(/Delegated omnibus drafting to Secretary Beta/)).toBeTruthy();

    cleanup();
    render(
      <SupplyForm
        countryId="US"
        view={buildOmnibusView({
          sponsors: [],
          omnibusAuthority: {
            presidentCharacterId: "pres-1",
            presidentName: "President Alpha",
            isPresident: false,
            isDelegate: false,
            canDraft: false,
            activeDelegation: {
              presidentCharacterId: "pres-1",
              delegateCharacterId: "char-sec",
              delegateName: "Secretary Beta",
              delegatedAtTurn: 97,
            },
          },
        })}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Introduce four-year omnibus in the House" })
    ).toBeNull();
    expect(screen.getByText(/Secretary Beta/)).toBeTruthy();

    // Even in sandbox mode without filing authority, sliders and quick-set presets remain playable.
    fireEvent.click(screen.getByRole("button", { name: "150%" }));
    expect(
      (screen.getByLabelText("Funding slider for Agricultural support") as HTMLInputElement).value
    ).toBe("150");
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$1,450");
  });

  it("displays live per-line metric bonuses and national impact preview as sliders move", () => {
    const viewWithBonuses = buildOmnibusView({
      sponsors: [],
      omnibusAuthority: {
        presidentCharacterId: "pres-1",
        presidentName: "President Alpha",
        isPresident: false,
        isDelegate: false,
        canDraft: false,
        activeDelegation: null,
      },
    });
    viewWithBonuses.docket.statement = {
      ...viewWithBonuses.docket.statement,
      lines: viewWithBonuses.docket.statement.lines.map((line) =>
        line.programId === "us.health.outcomes.primary"
          ? {
              ...line,
              domain: "Health & Social Protection",
              enactedLevel: 4,
              enactedLevelName: "Comprehensive Care",
              bonuses: [
                {
                  metricId: "health.outcomes",
                  metricLabel: "Population Health Outcomes",
                  domain: "Health & Social Protection",
                  kind: "politicalPoints",
                  baseValue: 50,
                  unit: "pts",
                  higherIsBetter: true,
                  note: "Primary statute (Level 4)",
                },
              ],
            }
          : line
      ),
    };

    render(<SupplyForm countryId="US" view={viewWithBonuses} />);

    // Baseline 100% shows +50.0 pts bonus on the line item and no national delta panel yet.
    expect(screen.getByText("Health Outcomes")).toBeTruthy();
    expect(screen.getByText("+50.0 pts")).toBeTruthy();
    expect(screen.queryByLabelText("Projected national metric effects")).toBeNull();

    // Sliding Hospital research to 150% scales the bonus via diminishing returns to +62.5 pts (+12.5).
    fireEvent.change(screen.getByLabelText("Funding slider for Hospital research"), {
      target: { value: "150" },
    });
    expect(screen.getByLabelText("Projected national metric effects")).toBeTruthy();
    expect(screen.getAllByText("+12.5 pts").length).toBeGreaterThan(0);
    expect(screen.getByText(/\+62\.5 pts/)).toBeTruthy();
  });

  it("formats multi-billion and trillion budgets cleanly at natural $T/$B scale and supports domain-level sliders", () => {
    const bigView = buildOmnibusView();
    bigView.docket.statement = buildSupplyStatement({
      book: {
        basis: "national-budget",
        baselineTotal: 2_500_000_000_000,
        lines: [
          {
            id: "l1",
            programId: "us.sec.agriculturalParity",
            title: "Agricultural support",
            category: "Economy",
            domain: "Economy & Labor",
            kind: "annual",
            source: "program",
            baselineAnnual: 1_000_000_000_000,
            fixed: false,
          },
          {
            id: "l2",
            programId: "us.health.outcomes.primary",
            title: "Hospital research",
            category: "Healthcare",
            domain: "Health & Social Protection",
            kind: "annual",
            source: "program",
            baselineAnnual: 500_000_000_000,
            fixed: false,
          },
          {
            id: "l3",
            programId: "benefit",
            title: "Protected pension",
            category: "Benefits",
            kind: "standing",
            source: "program",
            baselineAnnual: 1_000_000_000_000,
            fixed: true,
          },
        ],
      },
      currencyCode: "USD",
      fiscalYear: 2029,
      turn: 97,
      startTurn: 1,
      fiscalStart: 40,
      presidentialAnchorTurn: 96,
      economicEscalationRate: 5,
    });

    render(<SupplyForm countryId="US" view={bigView} />);
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$2.50T");

    // Dragging the Economy & Labor domain slider to 200% raises Year 1 by +$1.00T -> $3.50T.
    fireEvent.change(screen.getByLabelText("Set all Economy & Labor programs"), {
      target: { value: "200" },
    });
    expect(
      screen.getByText("Proposed Year 1", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$3.50T");
  });

  it("supports separate Spending and Revenue tabs, Surplus/Deficit updates, cancel vs 0%, starting programs, subsidies, and importing previous omnibus", async () => {
    const send = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith("/delegate")) {
        return Promise.resolve(Response.json({ candidates: [] }));
      }
      return Promise.resolve(Response.json({ billId: "omnibus-reconcile-1" }));
    });
    vi.stubGlobal("fetch", send);

    const fiscalView = buildOmnibusView({
      omnibusFiscal: {
        revenue: {
          gdp: 30_000_000_000_000,
          eraYear: 2029,
          countryId: "US",
          currencyCode: "USD",
          incomeTaxShares: { low: 0.1, middle: 0.4, high: 0.5 },
          taxBases: {
            taxableIncome: 10_000_000_000_000,
            domesticCorporateProfits: 2_000_000_000_000,
            foreignCorporateProfits: 500_000_000_000,
            wagesAndSalaries: 10_000_000_000_000,
            importValue: 4_000_000_000_000,
            taxableSales: 10_000_000_000_000,
          },
          currentRates: {
            incomeTaxLow: 10,
            incomeTaxMiddle: 20,
            incomeTaxHigh: 30,
            capitalGainsTaxLow: 10,
            capitalGainsTaxMiddle: 20,
            capitalGainsTaxHigh: 30,
            domesticCorporateTax: 20,
            foreignCorporateTax: 20,
            payrollTax: 15,
            salesTax: 0,
            tariffs: 0,
            exciseDuty: 0,
            carbonTax: 0,
            resourceWindfallTax: 0,
            digitalServicesTax: 0,
            stampDuty: 0,
            bankLevy: 0,
            estateTax: 0,
            wealthTax: 0,
          },
          levers: [
            {
              taxType: "incomeTaxHigh",
              label: "High-Income Tax Rate",
              group: "Personal Income & Capital",
              currentRate: 30,
              minRate: 0,
              maxRate: 70,
              step: 1,
              baseAmount: 4_000_000_000_000,
              currentRevenue: 1_200_000_000_000,
              affectsBudgetReceipts: true,
            },
            {
              taxType: "domesticCorporateTax",
              label: "Domestic Corporate Tax",
              group: "Corporate & Sectoral",
              currentRate: 20,
              minRate: 0,
              maxRate: 50,
              step: 1,
              baseAmount: 2_000_000_000_000,
              currentRevenue: 400_000_000_000,
              affectsBudgetReceipts: true,
            },
          ],
          nonTaxReceipts: {
            lawRevenue: 0,
            healthcareIncome: 0,
            other: 100_000_000_000,
          },
          currentTotalRevenue: 4_500_000_000_000,
        },
        subsidies: {
          marginBonusAt100Pp: 7.5,
          currentTotalAnnualCost: 0,
          economyWide: {
            scopeType: "economy_wide",
            label: "Blanket economy subsidy",
            currentActive: false,
            currentDomesticOnly: false,
            currentPercent: 0,
            annualCostAt100All: 200_000_000_000,
            annualCostAt100Domestic: 120_000_000_000,
            qualifyingSectorsAll: 20,
            qualifyingSectorsDomestic: 12,
          },
          sectors: [
            {
              scopeType: "sector",
              targetSectorType: "manufacturing",
              label: "Manufacturing",
              currentActive: false,
              currentDomesticOnly: false,
              currentPercent: 0,
              annualCostAt100All: 50_000_000_000,
              annualCostAt100Domestic: 30_000_000_000,
              qualifyingSectorsAll: 5,
              qualifyingSectorsDomestic: 3,
            },
          ],
        },
        availablePrograms: [
          {
            programId: "us.sec.cleanEnergyGrant",
            title: "Clean Energy Manufacturing Grant",
            domain: "Environment, Energy & Resources",
            description: "Federal grants for clean manufacturing.",
            levels: [
              {
                level: 1,
                name: "Pilot grant",
                description: "Pilot scale.",
                annualCost: 100_000_000_000,
                bonuses: [],
              },
              {
                level: 2,
                name: "National grant",
                description: "National scale.",
                annualCost: 250_000_000_000,
                bonuses: [],
              },
            ],
          },
        ],
        previousOmnibus: {
          billId: "prev-bill-1",
          title: "FY 2025 Four-Year Federal Omnibus",
          fiscalYear: 2025,
          enactedTurn: 1,
          plan: {
            kind: "omnibus",
            periodStart: 1,
            durationYears: 4,
            escalation: { mode: "preset", annualPercent: 3 },
            lines: [{ programId: "us.health.outcomes.primary", percent: 125 }],
            taxChanges: [{ taxType: "domesticCorporateTax", rate: 25 }],
          },
        },
      },
    });
    fiscalView.docket.statement = buildSupplyStatement({
      book: {
        basis: "national-budget",
        baselineTotal: 5_000_000_000_000,
        lines: [
          {
            id: "l1",
            programId: "us.sec.agriculturalParity",
            title: "Agricultural support",
            category: "Economy",
            domain: "Economy & Labor",
            kind: "annual",
            source: "program",
            baselineAnnual: 500_000_000_000,
            fixed: false,
          },
          {
            id: "l2",
            programId: "us.health.outcomes.primary",
            title: "Hospital research",
            category: "Healthcare",
            domain: "Health & Social Protection",
            kind: "annual",
            source: "program",
            baselineAnnual: 1_500_000_000_000,
            fixed: false,
          },
          {
            id: "l3",
            programId: "benefit",
            title: "Protected pension",
            category: "Benefits",
            kind: "standing",
            source: "program",
            baselineAnnual: 3_000_000_000_000,
            fixed: true,
          },
        ],
      },
      currencyCode: "USD",
      fiscalYear: 2029,
      turn: 97,
      startTurn: 1,
      fiscalStart: 40,
      presidentialAnchorTurn: 96,
      economicEscalationRate: 5,
    });

    render(<SupplyForm countryId="US" view={fiscalView} />);

    // Masthead shows Revenue ($4.50T), Spending ($5.00T), and Deficit (-$500.0B).
    expect(screen.getByText("$4.50T")).toBeTruthy();
    expect(screen.getByText("-$500.0B")).toBeTruthy();
    expect(screen.getByText("Deficit")).toBeTruthy();

    // 1. Import previous omnibus populates Hospital research to 125% and Domestic Corporate Tax to 25%.
    fireEvent.click(screen.getByRole("button", { name: "Import previous omnibus" }));
    expect(screen.getByText(/Imported: FY 2025 Four-Year Federal Omnibus/)).toBeTruthy();
    expect(
      (screen.getByLabelText("Funding slider for Hospital research") as HTMLInputElement).value
    ).toBe("125");

    // 2. Cancel Agricultural support (repealed to Level 0, distinct from 0% kept alive).
    fireEvent.click(screen.getByTitle(/Completely cancel and repeal Agricultural support/));
    expect(screen.getByText("Cancelled (Repealed)")).toBeTruthy();

    // 3. Start a new federal program.
    fireEvent.click(screen.getByRole("button", { name: /Start new federal programs/ }));
    fireEvent.click(screen.getByRole("button", { name: "+ Start" }));
    expect(screen.getByText("Clean Energy Manufacturing Grant")).toBeTruthy();

    // 4. Enable Domestic-only Blanket Economy Subsidy at 100% (+$120.0B/yr).
    fireEvent.click(screen.getByRole("button", { name: /Sector & economy subsidies/ }));
    const blanketDomesticButtons = screen.getAllByRole("button", { name: "Domestic only" });
    fireEvent.click(blanketDomesticButtons[0]);
    fireEvent.change(screen.getByLabelText("Subsidy level for Blanket economy subsidy"), {
      target: { value: "100" },
    });

    // 5. Switch to Revenue & Taxes tab and raise High-Income Tax Rate from 30% to 40% (+$500B).
    fireEvent.click(screen.getByRole("tab", { name: /Revenue & Taxes/ }));
    fireEvent.change(screen.getByLabelText("Tax rate slider for High-Income Tax Rate"), {
      target: { value: "40" },
    });
    expect(screen.getByText("Total annual federal revenue")).toBeTruthy();

    // 6. Submit omnibus and verify every reconciliation field is included in supplyPlan.
    fireEvent.click(
      screen.getByRole("button", { name: "Introduce four-year omnibus in the House" })
    );
    await screen.findByRole("link", { name: "View the bill and vote" });
    const postCall = send.mock.calls.find(
      ([url, init]) => url === "/api/country/us/legislature/bills" && init?.method === "POST"
    );
    expect(postCall).toBeTruthy();
    const posted = JSON.parse(postCall![1].body);
    expect(posted.supplyPlan.cancelledPrograms).toEqual(["us.sec.agriculturalParity"]);
    expect(posted.supplyPlan.startedPrograms).toEqual([
      {
        programId: "us.sec.cleanEnergyGrant",
        level: 1,
        percent: 100,
        title: "Clean Energy Manufacturing Grant",
      },
    ]);
    expect(posted.supplyPlan.subsidyChanges).toEqual([
      { scopeType: "economy_wide", domesticOnly: true, percent: 100 },
    ]);
    expect(posted.supplyPlan.taxChanges).toEqual(
      expect.arrayContaining([
        { taxType: "incomeTaxHigh", rate: 40 },
        { taxType: "domesticCorporateTax", rate: 25 },
      ])
    );
  });

  it("renders translated German copy and aria-labels across spending and revenue panels", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ candidates: [] })));
    const fiscalView = buildOmnibusView({
      scopeName: "Germany",
      budgetProfile: resolveNationalBudgetProfile("DE"),
      omnibusAuthority: {
        presidentCharacterId: "chancellor-1",
        presidentName: "Chancellor Alpha",
        isPresident: false,
        isDelegate: false,
        canDraft: false,
        activeDelegation: null,
      },
      omnibusFiscal: {
        revenue: {
          gdp: 30_000_000_000_000,
          eraYear: 2029,
          countryId: "DE",
          currencyCode: "EUR",
          incomeTaxShares: { low: 0.1, middle: 0.4, high: 0.5 },
          taxBases: {
            taxableIncome: 10_000_000_000_000,
            domesticCorporateProfits: 2_000_000_000_000,
            foreignCorporateProfits: 500_000_000_000,
            wagesAndSalaries: 10_000_000_000_000,
            importValue: 4_000_000_000_000,
            taxableSales: 10_000_000_000_000,
          },
          currentRates: {
            incomeTaxLow: 10,
            incomeTaxMiddle: 20,
            incomeTaxHigh: 30,
            capitalGainsTaxLow: 10,
            capitalGainsTaxMiddle: 20,
            capitalGainsTaxHigh: 30,
            domesticCorporateTax: 20,
            foreignCorporateTax: 20,
            payrollTax: 15,
            salesTax: 19,
            tariffs: 0,
            exciseDuty: 0,
            carbonTax: 5,
            resourceWindfallTax: 0,
            digitalServicesTax: 0,
            stampDuty: 0,
            bankLevy: 0,
            estateTax: 0,
            wealthTax: 0,
          },
          levers: [
            {
              taxType: "carbonTax",
              label: "CO2-Steuer",
              group: "Consumption, Carbon & Trade",
              currentRate: 5,
              minRate: 0,
              maxRate: 50,
              step: 0.5,
              baseAmount: 1_000_000_000_000,
              currentRevenue: 50_000_000_000,
              affectsBudgetReceipts: true,
            },
          ],
          nonTaxReceipts: {
            lawRevenue: 0,
            healthcareIncome: 0,
            other: 0,
          },
          currentTotalRevenue: 50_000_000_000,
        },
        subsidies: {
          marginBonusAt100Pp: 7.5,
          currentTotalAnnualCost: 0,
          economyWide: {
            scopeType: "economy_wide",
            label: "Blanket economy subsidy",
            currentActive: false,
            currentDomesticOnly: false,
            currentPercent: 0,
            annualCostAt100All: 100_000_000_000,
            annualCostAt100Domestic: 60_000_000_000,
            qualifyingSectorsAll: 10,
            qualifyingSectorsDomestic: 6,
          },
          sectors: [],
        },
        availablePrograms: [],
        previousOmnibus: null,
      },
    });

    render(<SupplyForm countryId="DE" view={fiscalView} />, "de");

    expect(screen.getByRole("tab", { name: /Einnahmen & Steuern/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Einnahmen & Steuern/ }));
    expect(screen.getByText("Ökostrom befreit")).toBeTruthy();
    const slider = screen.getByLabelText("Steuersatzregler für CO2-Steuer");
    fireEvent.change(slider, { target: { value: "10" } });
    expect(screen.getAllByRole("button", { name: "Steuern zurücksetzen" }).length).toBeGreaterThan(
      0
    );
  });
});
