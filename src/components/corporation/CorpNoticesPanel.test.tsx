/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CorpNoticesPanel, type CorpNoticesPanelProps } from "./CorpNoticesPanel";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatFull: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatListingPrice: (n: number) => `$${n.toFixed(2)}`,
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));
vi.mock("@/hooks/useGameEvents", () => ({
  useGameTurnStatus: () => ({ currentTurn: 505 }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function baseProps(overrides: Partial<CorpNoticesPanelProps> = {}): CorpNoticesPanelProps {
  return {
    corpId: "126",
    corporation: {
      _id: "corp-126",
      sequentialId: 126,
      name: "Ben Harrison Inc",
      countryId: "US",
      type: "manufacturing",
      isPrivate: false,
      liquidCapital: 739_000_000,
      liquidCurrencyCode: "USD",
      currentTurn: 505,
      shareholders: [],
    } as never,
    ceo: null,
    financials: {
      arrears: { turn: 505, paidLastTurn: 0, remaining: 0 },
    } as never,
    bondInfo: null,
    nationalizationStatus: null,
    financialFogOfWar: null,
    activeTab: "overview",
    isCeo: true,
    isPendingCeo: false,
    ceoIsInactive: false,
    isDefenceCorp: false,
    isModerator: false,
    isAdmin: false,
    modViewEnabled: false,
    modViewLoading: false,
    bondDefaultModalOpen: false,
    ceoOfficeBlocked: false,
    myCharacterId: "char-1",
    myCorporationId: null,
    onTabChange: vi.fn(),
    onOpenBondDefault: vi.fn(),
    onAcceptCeo: vi.fn(),
    onDeclineCeo: vi.fn(),
    onEnableModView: vi.fn(),
    ...overrides,
  };
}

describe("CorpNoticesPanel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ antitrustCase: null, orders: null }),
      })
    );
  });

  afterEach(() => {
    cleanup();
  });

  it("renders nothing when no alerts are active and arrears are zero", async () => {
    const { container } = render(<CorpNoticesPanel {...baseProps()} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("consolidates antitrust orders, cash arrears, bond maturity, and contracts into one panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            antitrustCase: null,
            orders: {
              forcedSales: [],
              industryOrder: {
                sectorType: "chemical_industries",
                countryId: "US",
                thresholdPercent: 50,
                dueTurn: 507,
              },
            },
            currentTurn: 507,
          }),
      })
    );

    const onTabChange = vi.fn();
    render(
      <CorpNoticesPanel
        {...baseProps({
          isDefenceCorp: true,
          onTabChange,
          financials: {
            arrears: { turn: 505, paidLastTurn: 1_100_000, remaining: 4_200_000 },
          } as never,
          bondInfo: {
            isCeo: true,
            currentTurn: 505,
            totalDebt: 77_000_000,
            bonds: [
              {
                _id: "b1",
                totalIssued: 77_000_000,
                totalIssuedAnchor: 77_000_000,
                maturityTurn: 568,
                matured: false,
                defaulted: false,
              },
            ],
          } as never,
        })}
      />
    );

    expect(await screen.findByText("Notices (4)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all (4)" }));
    expect(screen.getByText(/Bring this group under 50%/)).toBeTruthy();
    expect(screen.getByText(/\$4,200,000 unpaid arrears remaining/)).toBeTruthy();
    expect(screen.getByText(/\$77,000,000 bond principal due turn 568/)).toBeTruthy();
    expect(screen.getByText(/Government contract opportunities available/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Financials/ }));
    expect(onTabChange).toHaveBeenCalledWith("financials");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss bond repayment notice" }));
    expect(screen.queryByText(/bond principal due/)).toBeNull();
    expect(screen.getByText("Notices (3)")).toBeTruthy();
    expect(window.localStorage.getItem("ahd-bond-maturity-dismissed-v1:corp-126:568")).toBe("1");
  });

  it("hides the dismiss button and overrides stored dismissal for a shortfall within 48 turns", async () => {
    window.localStorage.setItem("ahd-bond-maturity-dismissed-v1:corp-126:520", "1");
    render(
      <CorpNoticesPanel
        {...baseProps({
          corporation: {
            _id: "corp-126",
            sequentialId: 126,
            name: "Ben Harrison Inc",
            countryId: "US",
            type: "manufacturing",
            isPrivate: false,
            liquidCapital: 1_000_000,
            liquidCurrencyCode: "USD",
            currentTurn: 505,
            shareholders: [],
          } as never,
          bondInfo: {
            isCeo: true,
            currentTurn: 505,
            totalDebt: 50_000_000,
            bonds: [
              {
                _id: "b-urgent",
                totalIssued: 50_000_000,
                totalIssuedAnchor: 50_000_000,
                maturityTurn: 520,
                matured: false,
                defaulted: false,
              },
            ],
          } as never,
        })}
      />
    );

    expect(
      await screen.findByText(/Action needed: current cash short by \$49,000,000\./)
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dismiss bond repayment notice" })).toBeNull();
  });

  it("scopes bond dismissals by corporation id and maturity turn so newer bonds still appear", async () => {
    window.localStorage.setItem("ahd-bond-maturity-dismissed-v1:corp-126:568", "1");
    render(
      <CorpNoticesPanel
        {...baseProps({
          bondInfo: {
            isCeo: true,
            currentTurn: 505,
            totalDebt: 25_000_000,
            bonds: [
              {
                _id: "b-newer",
                totalIssued: 25_000_000,
                totalIssuedAnchor: 25_000_000,
                maturityTurn: 590,
                matured: false,
                defaulted: false,
              },
            ],
          } as never,
        })}
      />
    );

    expect(await screen.findByText(/\$25,000,000 bond principal due turn 590/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss bond repayment notice" })).toBeTruthy();
  });

  it("surfaces open union disputes and offers for the CEO and routes to CEO Office", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/bargaining")) {
          return {
            ok: true,
            json: async () => ({
              campaigns: [
                {
                  campaignId: "c-dispute",
                  unionId: "union-acftu",
                  unionName: "All-China Federation of Trade Unions",
                  status: "dispute",
                  escalationLevel: "none",
                  sectorCount: 1,
                  deadlineTurn: 838,
                  currentOffer: {
                    revision: 2,
                    proposedBy: "union",
                    wageLevel: 1.25,
                    agreementDurationTurns: 48,
                  },
                  mediation: null,
                },
                {
                  campaignId: "c-offer",
                  unionId: "union-ua",
                  unionName: "UA Zemson",
                  status: "negotiating",
                  escalationLevel: "none",
                  sectorCount: 1,
                  deadlineTurn: 838,
                  currentOffer: {
                    revision: 1,
                    proposedBy: "union",
                    wageLevel: 1.1,
                    agreementDurationTurns: 48,
                  },
                  mediation: null,
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({ antitrustCase: null, orders: null }),
        };
      })
    );

    const onTabChange = vi.fn();
    render(<CorpNoticesPanel {...baseProps({ onTabChange })} />);

    expect(await screen.findByText("All-China Federation of Trade Unions")).toBeTruthy();
    expect(screen.getByText("UA Zemson")).toBeTruthy();
    expect(screen.getByText("Notices (2)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Review offer/ }));
    expect(onTabChange).toHaveBeenCalledWith("ceo-policies");
  });

  it("caps non-error notices to 2 by default and expands with Show all", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/bargaining")) {
          return {
            ok: true,
            json: async () => ({
              enabled: true,
              campaigns: [
                {
                  campaignId: "c-1",
                  unionId: "u1",
                  unionName: "Union Alpha",
                  status: "negotiating",
                  escalationLevel: "none",
                  sectorCount: 1,
                  deadlineTurn: 800,
                  currentOffer: {
                    revision: 1,
                    proposedBy: "union",
                    wageLevel: 1.1,
                    agreementDurationTurns: 48,
                  },
                  mediation: null,
                },
                {
                  campaignId: "c-2",
                  unionId: "u2",
                  unionName: "Union Beta",
                  status: "negotiating",
                  escalationLevel: "none",
                  sectorCount: 1,
                  deadlineTurn: 801,
                  currentOffer: {
                    revision: 1,
                    proposedBy: "union",
                    wageLevel: 1.1,
                    agreementDurationTurns: 48,
                  },
                  mediation: null,
                },
                {
                  campaignId: "c-3",
                  unionId: "u3",
                  unionName: "Union Gamma",
                  status: "negotiating",
                  escalationLevel: "none",
                  sectorCount: 1,
                  deadlineTurn: 802,
                  currentOffer: {
                    revision: 1,
                    proposedBy: "union",
                    wageLevel: 1.1,
                    agreementDurationTurns: 48,
                  },
                  mediation: null,
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ antitrustCase: null, orders: null }) };
      })
    );

    render(<CorpNoticesPanel {...baseProps({ onTabChange: vi.fn() })} />);
    expect(await screen.findByText("Notices (3)")).toBeTruthy();
    expect(screen.getByText("Union Alpha")).toBeTruthy();
    expect(screen.getByText("Union Beta")).toBeTruthy();
    expect(screen.queryByText("Union Gamma")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all (3)" }));
    expect(screen.getByText("Union Gamma")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeTruthy();
  });

  it("displays antitrust compliance progress, share vs target, and escalating fine tier", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            antitrustCase: null,
            orders: {
              forcedSales: [],
              industryOrder: {
                sectorType: "steel",
                countryId: "US",
                thresholdPercent: 50,
                dueTurn: 500,
                progress: {
                  currentSharePercent: 63.4,
                  thresholdPercent: 50,
                  groupSectorCount: 4,
                  dueTurn: 500,
                  turnsRemaining: 0,
                  turnsOverdue: 14,
                  isOverdue: true,
                  currentFineRate: 0.1,
                  nextFineRate: 0.2,
                  nextEscalationInTurns: 11,
                  satisfied: false,
                },
              },
            },
            currentTurn: 514,
          }),
      })
    );

    render(<CorpNoticesPanel {...baseProps({ onTabChange: vi.fn() })} />);
    expect(await screen.findByText("Antitrust overdue")).toBeTruthy();
    expect(screen.getByText("63.4%")).toBeTruthy();
    expect(screen.getByText("Overdue 14t · Fine tier 10%/turn (20% in 11t)")).toBeTruthy();
    expect(screen.getByLabelText("Antitrust compliance share progress")).toBeTruthy();
  });
});
