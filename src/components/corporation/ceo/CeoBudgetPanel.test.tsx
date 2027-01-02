/** @vitest-environment happy-dom */
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CeoBudgetPanel, { parseDisplayDigits } from "./CeoBudgetPanel";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n)}`,
    toInternalFrom: (n: number) => n,
  }),
}));

const baseCorporation = {
  _id: "c1",
  countryId: "US",
  liquidCurrencyCode: "USD",
  marketingBudget: 0,
  logisticsBudget: 0,
  rdBudget: 0,
  ceoSalary: 0,
  marketingStrength: 0,
  logisticsStrength: 0,
  rdScore: 0,
  secondaryType: null,
  type: "retail",
  isPrivate: true,
  dividendRate: 0,
  countryOwnerId: null,
} as Record<string, unknown>;

const baseFinancials = {
  totalRevenue: 0,
  maintenanceCosts: 0,
  laborCosts: 0,
  growthCosts: 0,
  marketingCosts: 0,
  logisticsCosts: 0,
  rdCosts: 0,
  ceoSalaryCost: 0,
  pensionContributionCost: 0,
  pensionTopUpCost: 0,
  pensionSchemesInDeficit: 0,
  regulatoryBurden: 0,
  operatingCosts: 0,
  operatingIncome: 0,
  federalTax: 0,
  stateTax: 0,
  federalTaxByCountry: {},
  bondInterestCost: 0,
  bondCouponIncome: 0,
  governmentBondSubsidy: 0,
  imfFacilityInterestPaidDaily: 0,
  imfFacilityInterestReceivedDaily: 0,
  dividendIncomeReceived: 0,
  income: 0,
} as Record<string, unknown>;

function renderBudget(
  overrides: {
    corporation?: Record<string, unknown>;
    financials?: Record<string, unknown>;
    corpId?: string;
    myCharacterId?: string | null;
    onOpenBoard?: (sub: "seats" | "director") => void;
    onRefresh?: () => void;
  } = {}
) {
  const corporation = { ...baseCorporation, ...(overrides.corporation ?? {}) } as never;
  const financials = { ...baseFinancials, ...(overrides.financials ?? {}) } as never;
  render(
    <CeoBudgetPanel
      corporation={corporation}
      financials={financials}
      sectorCount={0}
      corpId={overrides.corpId}
      myCharacterId={overrides.myCharacterId}
      onOpenBoard={overrides.onOpenBoard}
      onRefresh={overrides.onRefresh}
    />
  );
}

describe("CeoBudgetPanel: budgets are set on the controls above", () => {
  it("shows each budget as a cost with no input of its own", () => {
    renderBudget({
      corporation: { logisticsBudget: 2_400 },
      financials: { totalRevenue: 100_000 },
    });
    expect(screen.queryByLabelText("Logistics budget /turn")).toBeNull();
    expect(screen.queryByText("Save budgets")).toBeNull();
    expect(screen.getAllByText("($100)").length).toBeGreaterThan(0);
  });
});

describe("CeoBudgetPanel: board-set CEO salary", () => {
  it("shows CEO salary as read-only and does not offer a salary input", () => {
    renderBudget({ corporation: { ceoSalary: 500 }, financials: { totalRevenue: 10_000 } });
    expect(screen.queryByLabelText(/CEO salary budget/)).toBeNull();
    expect(screen.getByText(/Set by the board/)).toBeTruthy();
  });
});

describe("CeoBudgetPanel: CEO pay route hint (ticket #2023)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubBoard(data: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => data }))
    );
  }

  it("keeps a generic route hint without board data", () => {
    renderBudget();
    expect(screen.getByText(/Only the board chair can change it/)).toBeTruthy();
  });

  it("points a board-chair CEO to the Director desk and opens it", async () => {
    stubBoard({
      boardChairSeat: 0,
      board: [
        { seat: 0, directorCharacterId: "me", directorName: "Chris Hansen" },
        { seat: 1, directorCharacterId: null, directorName: null },
      ],
    });
    const onOpenBoard = vi.fn();
    renderBudget({ corpId: "108", myCharacterId: "me", onOpenBoard });
    expect(await screen.findByText(/You are the board chair/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Director desk" }));
    expect(onOpenBoard).toHaveBeenCalledWith("director");
  });

  it("names the sitting chair and how a director CEO can vote for a chair", async () => {
    stubBoard({
      boardChairSeat: 1,
      board: [
        { seat: 0, directorCharacterId: "me", directorName: "Chris Hansen" },
        { seat: 1, directorCharacterId: "other", directorName: "Dana Reed" },
      ],
    });
    const onOpenBoard = vi.fn();
    renderBudget({ corpId: "108", myCharacterId: "me", onOpenBoard });
    expect(await screen.findByText(/The board chair, Dana Reed, sets the pay/)).toBeTruthy();
    expect(screen.getByText(/You hold a board seat and can vote in the chair vote/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Seats & elections" }));
    expect(onOpenBoard).toHaveBeenCalledWith("seats");
  });

  it("tells a CEO with no board seat how to reach the chair vote when there is no chair", async () => {
    stubBoard({
      boardChairSeat: null,
      boardChairVoteResolvesTurn: 700,
      board: [
        { seat: 0, directorCharacterId: "other", directorName: "Dana Reed" },
        { seat: 1, directorCharacterId: null, directorName: null },
      ],
    });
    renderBudget({ corpId: "108", myCharacterId: "me", onOpenBoard: vi.fn() });
    expect(await screen.findByText(/No one is board chair yet/)).toBeTruthy();
    expect(screen.getByText(/To vote, run for a seat there first/)).toBeTruthy();
    expect(screen.getByText(/closes at turn 700/)).toBeTruthy();
  });
});

describe("CeoBudgetPanel: owner-CEO sets own salary (ticket #2063)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubBoard(
    data: Record<string, unknown>,
    onPost?: (url: string, body: Record<string, unknown>) => void
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          onPost?.(String(url), JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return { ok: true, json: async () => data };
      })
    );
  }

  const ownerBoard = {
    boardChairSeat: null,
    board: [{ seat: 0, directorCharacterId: "me", directorName: "Tex Muskington" }],
    maySetOwnSalary: true,
  };

  it("offers a salary input on a 100%-private single-owner corporation and saves it", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    stubBoard(ownerBoard, (url, body) => posts.push({ url, body }));
    const onRefresh = vi.fn();
    renderBudget({
      corpId: "1922",
      myCharacterId: "me",
      corporation: { ceoSalary: 240 },
      financials: { totalRevenue: 10_000 },
      onRefresh,
    });
    const input = (await screen.findByLabelText(/CEO salary budget/)) as HTMLInputElement;
    // 400/turn = 9,600/day, matching the stored daily salary basis.
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "400" } });
    fireEvent.click(screen.getByRole("button", { name: "Save salary" }));
    expect(await screen.findByText("CEO salary saved.")).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe("/api/corporations/1922/board");
    expect(posts[0]!.body).toEqual({ action: "approve_ceo_compensation", salary: 9_600 });
    expect(onRefresh).toHaveBeenCalled();
  });

  it("counts an unsaved salary in the projected operating income", async () => {
    stubBoard(ownerBoard);
    renderBudget({
      corpId: "1922",
      myCharacterId: "me",
      corporation: { ceoSalary: 240 },
      financials: { totalRevenue: 100_000, operatingIncome: 24_000 },
    });
    const input = (await screen.findByLabelText("CEO salary budget", {
      exact: false,
    })) as HTMLInputElement;
    const save = () => screen.getByRole("button", { name: "Save salary" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "400" } });
    expect(save().disabled).toBe(false);
    expect(screen.getByText("Projected with your unsaved salary")).toBeTruthy();
    // 1000/turn saved, less the 390/turn the edit adds.
    expect(screen.getByText("+$610")).toBeTruthy();
  });

  it("says why a refused salary was not saved", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? { ok: false, json: async () => ({ error: "Forbidden" }) }
          : { ok: true, json: async () => ownerBoard }
      )
    );
    const onRefresh = vi.fn();
    renderBudget({
      corpId: "1922",
      myCharacterId: "me",
      corporation: { ceoSalary: 240 },
      financials: { totalRevenue: 100_000 },
      onRefresh,
    });
    const input = await screen.findByLabelText("CEO salary budget", { exact: false });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "400" } });
    fireEvent.click(screen.getByRole("button", { name: "Save salary" }));
    await waitFor(() => expect(screen.getByText("Forbidden")).toBeTruthy());
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("keeps the board-chair route and no input when the corporation has a board", async () => {
    stubBoard({
      boardChairSeat: 1,
      board: [
        { seat: 0, directorCharacterId: "me", directorName: "Tex Muskington" },
        { seat: 1, directorCharacterId: "other", directorName: "Dana Reed" },
      ],
      maySetOwnSalary: false,
    });
    renderBudget({ corpId: "1922", myCharacterId: "me" });
    expect(await screen.findByText(/The board chair, Dana Reed, sets the pay/)).toBeTruthy();
    expect(screen.queryByLabelText(/CEO salary budget/)).toBeNull();
    expect(screen.getByText(/Set by the board/)).toBeTruthy();
  });
});

describe("CeoBudgetPanel: marketing growth note", () => {
  it("shows the net change after decay and the resting level (ticket 1695)", () => {
    renderBudget({
      corporation: { marketingBudget: 100, marketingStrength: 175.41, marketingDecayRate: 0.015 },
    });
    expect(screen.getByText(/^-\d+\.\d{2}\/turn \(now 175, settles near \d+\)$/)).toBeTruthy();
  });

  it("shows plain growth before decay is switched on", () => {
    renderBudget({ corporation: { marketingBudget: 100, marketingStrength: 175.41 } });
    expect(
      screen.getByText(/^\+\d+\.\d{2}\/turn \(now 175, diminishing above 100\)$/)
    ).toBeTruthy();
  });
});

describe("CeoBudgetPanel: R&D with a product in development", () => {
  it("names the project, the share it takes, and keeps research growing", () => {
    renderBudget({
      corporation: {
        rdBudget: 240_000,
        rdScore: 1,
        rdDevelopmentProjects: [
          {
            id: "p1",
            stage: "development",
            paidAnchor: 0,
            thresholdAnchor: 1_000_000,
            label: "Passenger car",
          },
        ],
      },
      financials: { totalRevenue: 1_000_000 },
    });
    expect(screen.getByText(/Passenger car development takes 50% of this budget/)).toBeTruthy();
    expect(screen.getByText(/^\+\d+\.\d{2}\/turn \(now 1\)/)).toBeTruthy();
    expect(screen.queryByText(/\+0\/turn/)).toBeNull();
  });
});

describe("parseDisplayDigits", () => {
  it("strips non-digits and clamps to the safe integer range", () => {
    expect(parseDisplayDigits("1,234")).toBe(1234);
    expect(parseDisplayDigits("")).toBe(0);
    expect(parseDisplayDigits("9".repeat(40))).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe("CeoBudgetPanel: autopilot note", () => {
  it("tells the CEO autopilot sets the budgets while it is on", () => {
    renderBudget({ corporation: { autopilot: { enabledTurn: 1, advisories: [] } } });
    expect(screen.getByTestId("budget-autopilot-note").textContent).toContain(
      "Autopilot sets these budgets every turn"
    );
  });

  it("states the rule and the last budget change autopilot made", () => {
    renderBudget({
      corporation: {
        autopilot: {
          enabledTurn: 1,
          advisories: [],
          budgetChanges: { rd: { turn: 162, from: 100, to: 800, pctOfRevenue: 0.008 } },
        },
      },
    });
    expect(screen.getByTestId("budget-autopilot-rule").textContent).toMatch(
      /From 10% to 25%: marketing 2.4%, logistics 2%, R&D 0.8%/
    );
    expect(screen.getByTestId("budget-autopilot-change-rd").textContent).toMatch(
      /Autopilot set R&D to .* \(0\.8% of revenue\) on turn 162\./
    );
    expect(screen.queryByTestId("budget-autopilot-change-marketing")).toBeNull();
  });

  it("shows no note when autopilot is off", () => {
    renderBudget();
    expect(screen.queryByTestId("budget-autopilot-note")).toBeNull();
  });
});

describe("CeoBudgetPanel: currency symbol", () => {
  it("no ₳ rendered when the payload has no currency code", () => {
    renderBudget({ corporation: { liquidCurrencyCode: undefined, countryId: "UK" } });
    expect(document.body.textContent).not.toContain("₳");
  });

  it("falls back to the game dollar, never ₳, with neither code nor country", () => {
    renderBudget({ corporation: { liquidCurrencyCode: undefined, countryId: undefined } });
    expect(document.body.textContent).not.toContain("₳");
  });
});

describe("CeoBudgetPanel: group payment disclosure (#1669)", () => {
  it("says the logistics forecast leaves out the strength paid to subsidiaries", () => {
    renderBudget({
      corporation: {
        logisticsBudget: 72_000_000,
        logisticsStrength: 153,
        groupStrengthTransfer: { subsidiaryCount: 3 },
      },
    });
    expect(document.body.textContent).toMatch(/hands strength to its\s+3 subsidiaries/);
    expect(document.body.textContent).not.toMatch(/settles near/);
  });

  it("keeps the settled-strength note when no group payment applies", () => {
    renderBudget({
      corporation: { logisticsBudget: 72_000_000, logisticsStrength: 153 },
    });
    expect(document.body.textContent).toMatch(/settles near/);
    expect(document.body.textContent).not.toMatch(/hands strength to/);
  });
});

describe("CeoBudgetPanel: logistics benefit cap notice (#2086)", () => {
  it("says benefits are maxed once strength passes the 200 cap", () => {
    renderBudget({
      corporation: { logisticsBudget: 72_000_000, logisticsStrength: 295.69 },
    });
    expect(document.body.textContent).toMatch(/All logistics benefits are maxed at strength 200/);
    expect(document.body.textContent).toMatch(/extra budget only offsets the 5% per-turn decay/);
    expect(document.body.textContent).not.toMatch(/Logistics benefits improve up to strength/);
  });

  it("notes the ceiling while strength is still below the cap", () => {
    renderBudget({
      corporation: { logisticsBudget: 72_000_000, logisticsStrength: 153 },
    });
    expect(document.body.textContent).toMatch(/Logistics benefits improve up to strength 200/);
    expect(document.body.textContent).not.toMatch(/All logistics benefits are maxed/);
  });
});

describe("CeoBudgetPanel: tax line label", () => {
  it("labels an ordinary corporation's tax as corporate tax", () => {
    renderBudget({ financials: { totalRevenue: 1000, federalTax: 80, stateTax: 20 } });
    expect(screen.getByText("Corporate tax")).toBeTruthy();
    expect(screen.queryByText(/Owner tax on pass-through profit/)).toBeNull();
  });

  it("labels a pass-through's charge as the owners' tax, not corporate tax", () => {
    renderBudget({
      financials: { totalRevenue: 1000, federalTax: 80, stateTax: 20, passThroughOwnerTax: 100 },
    });
    expect(screen.getByText("Owner tax on pass-through profit")).toBeTruthy();
    expect(screen.queryByText("Corporate tax")).toBeNull();
    expect(screen.queryByText("Other tax")).toBeNull();
  });

  it("shows the phase-in and any remaining non-owner tax separately", () => {
    renderBudget({
      corporation: { passThroughTaxPhase: 0.5 },
      financials: { totalRevenue: 1000, federalTax: 80, stateTax: 20, passThroughOwnerTax: 60 },
    });
    expect(screen.getByText("Owner tax on pass-through profit (50% phased in)")).toBeTruthy();
    expect(screen.getByText("Other tax")).toBeTruthy();
    expect(screen.queryByText("Corporate tax")).toBeNull();
  });
});

describe("CeoBudgetPanel: reconciliation with Financials and Overview", () => {
  it("renders bank loan interest, cost of goods resold, subsidies, and last-turn recorded net income", () => {
    // All daily figures divide cleanly by 24 turns/day for the default per-turn view.
    const perTurn = (n: number) => n * 24;
    renderBudget({
      financials: {
        totalRevenue: perTurn(10_300),
        maintenanceCosts: perTurn(2_000),
        laborCosts: perTurn(1_000),
        storeGoodsCost: perTurn(500),
        growthCosts: perTurn(300),
        freightCosts: perTurn(200),
        subsidyReceived: perTurn(200),
        operatingCosts: perTurn(4_000),
        operatingIncome: perTurn(6_500),
        federalTax: perTurn(150),
        stateTax: perTurn(66),
        bankLoanInterestCost: perTurn(247),
        bankLoanPrincipalCost: perTurn(100),
        bondInterestCost: perTurn(248),
        bondCouponIncome: perTurn(3_500),
        dividendIncomeReceived: perTurn(1),
        // 6500 - 216 - 247 - 248 + 3500 + 1 = 9290
        income: perTurn(9_290),
        // Recorded turn settled $0 of $3,450 owed in bond coupons: 9290 - 3490 = 5800
        realizedIncome: perTurn(5_800),
        realizedDividendPaid: 0,
        realizedIncomeTurn: 577,
        realizedBondCouponIncome: 0,
        realizedBondCouponExpected: perTurn(3_450),
        dividendDistribution: 0,
      },
    });
    expect(screen.getByText("Cost of goods resold")).toBeTruthy();
    expect(screen.getByText("Subsidy received")).toBeTruthy();
    expect(screen.getByText("Bank loan interest")).toBeTruthy();
    expect(screen.getByText("($247)")).toBeTruthy();
    expect(screen.getByText("($248)")).toBeTruthy();
    expect(screen.getByText("Net income, forecast")).toBeTruthy();
    expect(screen.getByText("+$9290")).toBeTruthy();
    expect(screen.getByText("Last turn recorded (turn 577)")).toBeTruthy();
    expect(screen.getByText("Difference from forecast")).toBeTruthy();
    expect(screen.getByText("-$3490")).toBeTruthy();
    expect(screen.getByText("Net income, last turn")).toBeTruthy();
    expect(screen.getByText("+$5800")).toBeTruthy();
    expect(screen.getByText(/Turn 577 settled \$0 of \$3450 owed \(issuer arrears\)/)).toBeTruthy();
    expect(screen.getByText(/\$3450 unpaid bond coupons last turn/)).toBeTruthy();
  });
});
