/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import OverviewTab from "./OverviewTab";
import { siteStatement } from "@/lib/corporations/rules/siteStatement";
import { redactPrivateCorporation } from "@/lib/corporations/redaction";
import corpMessages from "../../../messages/en/corporations.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => (key: string, values?: Record<string, string | number>) => {
    const parts = ns ? [...ns.split("."), key] : [key];
    let node: unknown = corpMessages;
    for (const part of parts) {
      if (node && typeof node === "object" && part in node) {
        node = (node as Record<string, unknown>)[part];
      } else {
        return key;
      }
    }
    let text = typeof node === "string" ? node : key;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  },
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n)}`,
    formatFull: (n: number) => `$${Math.round(n)}.00`,
    formatListingPrice: (n: number) => `$${n.toFixed(2)}`,
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/components/economy/CorpEconomicModelBadge", () => ({
  CorpEconomicModelBadge: () => null,
}));
vi.mock("@/components/time/LocalTime", () => ({ LocalTime: () => <span>date</span> }));

function sector(i: number, revenue: number) {
  return {
    _id: `s${i}`,
    stateId: `S${i}`,
    stateName: `Region ${i}`,
    sectorType: "energy",
    sectorLabel: "Energy",
    revenue,
    financialRevenue: revenue,
    profit: revenue / 10,
    effectiveProfitMargin: 10,
    marketSharePercent: 20,
    workers: 5,
    currentGrowthRate: 2,
  };
}

const corporation = {
  _id: "c1",
  sequentialId: 7,
  name: "Keystone Industries",
  countryId: "US",
  type: "energy",
  isPrivate: false,
  liquidCapital: 1_000_000,
  liquidCurrencyCode: "USD",
  sharePrice: 10,
  marketCapitalization: 100_000_000,
  totalShares: 10_000_000,
  publicFloat: 4_000_000,
  dividendRate: 5,
  marketingStrength: 10,
  marketingStrengthGrowth: 1,
  logisticsStrength: 1,
  logisticsStrengthNetChange: 0,
  rdScore: 2,
  rdScoreNetChange: 0.5,
  headquartersStateName: "Pennsylvania",
  legalStructureLabel: "C-Corp",
  createdAt: "2026-10-01T00:00:00Z",
  shareholders: [
    { characterId: "me", name: "Avery Lane", shares: 1_000_000, sequentialId: 1 },
    { characterId: "x", name: "Dana Ross", shares: 5_000_000, sequentialId: 2 },
  ],
};

const financials = {
  totalRevenue: 48_000,
  bondCouponIncome: 0,
  imfFacilityInterestReceivedDaily: 0,
  operatingIncome: 9_600,
  income: 7_200,
  totalCosts: 38_400,
  dividendDistribution: 360,
  effectiveDividendRate: 5,
  currentGrowthRate: 2,
  growthRateIsRealized: false,
};

function renderOverview(props: Record<string, unknown> = {}) {
  const handlers = { onTabChange: vi.fn(), onPeriodViewChange: vi.fn(), onTrade: vi.fn() };
  render(
    <OverviewTab
      corporation={corporation as never}
      financials={financials as never}
      balanceSheet={null}
      bondInfo={null}
      sectors={Array.from({ length: 12 }, (_, i) => sector(i + 1, (i + 1) * 2_400)) as never}
      corpId="7"
      periodView="turn"
      financialFogOfWar={null}
      isCeo={false}
      myCharacterId="me"
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

describe("OverviewTab", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) })
    );
  });

  it("renders the votes the page already fetched, without asking for them again", () => {
    renderOverview({
      openVotes: [{ _id: "v1", type: "dissolution", deadlineAtTurn: 40 }],
    });
    expect(screen.getByText("Dissolution")).toBeTruthy();
    const urls = vi.mocked(globalThis.fetch).mock.calls.map(([input]) => String(input as unknown));
    expect(urls.some((url) => url.includes("/votes?status=open"))).toBe(false);
  });

  it("marks logistics benefits maxed past the strength 200 cap (#2086)", () => {
    renderOverview({ corporation: { ...corporation, logisticsStrength: 295.69 } });
    expect(screen.getByText(/Benefits maxed at 200/)).toBeTruthy();
    expect(screen.queryByText(/Benefits improve to 200/)).toBeNull();
  });

  it("notes the logistics benefit ceiling below the strength 200 cap (#2086)", () => {
    renderOverview();
    expect(screen.getByText(/Benefits improve to 200/)).toBeTruthy();
    expect(screen.queryByText(/Benefits maxed at 200/)).toBeNull();
  });

  it("lists sectors largest first and expands past the first ten", () => {
    renderOverview();
    const rows = () =>
      screen.getAllByRole("row").filter((r) => within(r).queryByText(/^Region \d+$/));
    expect(rows()).toHaveLength(10);
    expect(within(rows()[0]).getByText("Region 12")).toBeTruthy();
    fireEvent.click(screen.getByText("Show all 12"));
    expect(rows()).toHaveLength(12);
  });

  it("re-sorts when a column header is clicked", () => {
    renderOverview();
    fireEvent.click(screen.getByRole("button", { name: /Revenue\/turn/ }));
    const first = screen.getAllByRole("row").find((r) => within(r).queryByText(/^Region \d+$/))!;
    expect(within(first).getByText("Region 1")).toBeTruthy();
  });

  it("shows the Share column when sorting by share", () => {
    renderOverview();
    const shareButton = screen.getByRole("button", { name: /^Share/ });
    const shareHeader = shareButton.closest("th")!;
    expect(shareHeader.className).toContain("hidden");
    fireEvent.click(shareButton);
    expect(shareHeader.className).not.toContain("hidden");
    const shareCell = screen
      .getAllByText("20.0%")
      .map((node) => node.closest("td"))
      .find(Boolean);
    expect(shareCell?.className).not.toContain("hidden");
  });

  it("shows the viewer's position with a trade action", () => {
    const { onTrade } = renderOverview();
    const ticket = screen.getByRole("heading", { name: "Your position" }).closest("section")!;
    expect(within(ticket).getByText("Shares held")).toBeTruthy();
    expect(within(ticket).getByText("1,000,000")).toBeTruthy();
    fireEvent.click(screen.getByText("Buy / sell"));
    expect(onTrade).toHaveBeenCalled();
  });

  it("shows subsidiary valuation to a parent CEO without exposing trade actions", () => {
    renderOverview({
      corporation: { ...corporation, isPrivate: true, viewerIsControllingParentCeo: true },
    });
    expect(screen.queryByText("Share price")).toBeNull();
    expect(screen.getByText("Valuation")).toBeTruthy();
    expect(screen.queryByText("Market cap")).toBeNull();
    expect(screen.queryByText("Trade")).toBeNull();
    expect(screen.queryByText("Buy / sell")).toBeNull();
  });

  it("calls a majority shareholder the parent only when the subsidiary is formalized", () => {
    const parentCorporation = {
      _id: "p1",
      sequentialId: 3,
      name: "Holdco",
      ownershipPct: 64.25,
    };

    renderOverview({
      corporation: { ...corporation, parentCorporation, isFormalizedSubsidiary: false },
    });
    expect(screen.getByText("Controlling shareholder")).toBeTruthy();
    expect(screen.getByText("64.3% of votes, no management control")).toBeTruthy();
    expect(screen.queryByText("Parent")).toBeNull();
  });

  it("still calls a formalized subsidiary's owner the parent", () => {
    renderOverview({
      corporation: {
        ...corporation,
        parentCorporation: { _id: "p1", sequentialId: 3, name: "Holdco", ownershipPct: 64.25 },
        isFormalizedSubsidiary: true,
      },
    });
    expect(screen.getByText("Parent")).toBeTruthy();
    expect(screen.getByText("64.3%")).toBeTruthy();
    expect(screen.queryByText("Controlling shareholder")).toBeNull();
  });

  it("switches the money period from the statistics header", () => {
    const { onPeriodViewChange } = renderOverview();
    fireEvent.click(screen.getByRole("radio", { name: "Daily" }));
    expect(onPeriodViewChange).toHaveBeenCalledWith("daily");
  });

  it("says plainly when a private corporation's books are not disclosed", () => {
    renderOverview({ financials: null, corporation: { ...corporation, isPrivate: true } });
    expect(screen.getByText(/disclosed to the CEO only/)).toBeTruthy();
    expect(screen.queryByText("Key statistics")).toBeNull();
  });

  it("renders a redacted private corporation without per-turn strength changes", () => {
    const redacted = redactPrivateCorporation({ ...corporation, isPrivate: true });
    expect(redacted).not.toHaveProperty("marketingStrengthGrowth");
    expect(redacted).not.toHaveProperty("logisticsStrengthNetChange");
    expect(redacted).not.toHaveProperty("rdScoreNetChange");
    renderOverview({ financials: null, corporation: redacted });
    expect(screen.getByText("Marketing strength")).toBeTruthy();
    expect(screen.getByText("Logistics")).toBeTruthy();
    expect(screen.getByText("R&D score")).toBeTruthy();
    expect(screen.queryByText(/^[+-]?\d+\.\d{2}$/)).toBeNull();
  });

  it("omits Simple/Pro toggle and growth levers panel", () => {
    renderOverview({ corporation: { ...corporation, plantsMode: true }, isCeo: true });
    expect(screen.queryByRole("radio", { name: "Simple" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Pro" })).toBeNull();
    expect(screen.queryByText("What grows this corporation")).toBeNull();
    expect(screen.getByText("Key statistics")).toBeTruthy();
  });

  it("shows compact per-turn strength deltas inline and puts forecast/last-turn detail in tooltip", () => {
    const { container } = render(
      <OverviewTab
        corporation={
          {
            ...corporation,
            lastTurnStrengthChange: { turn: 5, marketing: 0.05, logistics: 3.22, rd: -1.5 },
          } as never
        }
        financials={financials as never}
        balanceSheet={null}
        bondInfo={null}
        sectors={[] as never}
        corpId="7"
        periodView="turn"
        financialFogOfWar={null}
        isCeo={false}
        myCharacterId={null}
        onTabChange={vi.fn()}
        onPeriodViewChange={vi.fn()}
        onTrade={vi.fn()}
      />
    );
    expect(screen.getByText("+1.00")).toBeTruthy();
    expect(screen.getByText("+0.00")).toBeTruthy();
    expect(screen.getByText("+0.50")).toBeTruthy();
    expect(container.textContent).not.toContain("forecast next turn");
    expect(
      screen.getByTitle(/Marketing strength: \+1\.00 forecast next turn · last turn \+0\.05/)
    ).toBeTruthy();
  });

  it("keeps quality pillars collapsed by default and reveals them on click", () => {
    renderOverview({
      corporation: {
        ...corporation,
        averageQuality: 68,
        averageQualityPillars: {
          turn: 165,
          previousTurn: 164,
          pillars: { tech: 63.3, inputs: 56.3, wages: 54.8, operations: 100 },
          mover: { key: "inputs", delta: -4.2 },
        },
        averageQualityChange: {
          from: 72,
          fromTurn: 164,
          delta: -4,
          biggestPillar: { key: "inputs", delta: -4.2 },
        },
      },
    });
    expect(screen.getByRole("link", { name: "Average quality" }).getAttribute("href")).toBe(
      "/wiki/output-quality"
    );
    expect(screen.queryByText(/Input quality \(30%\)/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "pillars" }));
    expect(screen.getByText("63.3")).toBeTruthy();
    expect(screen.getByText("-4.2")).toBeTruthy();
    expect(screen.getByText(/Down 4 from 72/)).toBeTruthy();
  });

  it("renders compact plant counts, single-line build queue badges, and run/sold readings", () => {
    const plantsSector = {
      ...sector(1, 50_000),
      sectorType: "agriculture",
      sectorLabel: "Agriculture",
      plantCount: 14,
      capacityUnits: 899,
      producedUnits: 494,
      soldUnits: 222,
      fillRate: 0.45,
      fillRateBand: "low",
    };
    const plantless = {
      ...sector(2, 0),
      stateName: "Connecticut",
      sectorType: "logistics",
      sectorLabel: "Logistics",
      workers: 0,
      plantCount: 0,
      capacityUnits: 0,
      producedUnits: 0,
      soldUnits: 0,
      fillRate: null,
      fillRateBand: null,
      buildQueueSummary: {
        orders: 1,
        unitsOrdered: 15,
        unitsRemaining: 15,
        unitsPerTurn: 0.5,
        turnsRemaining: 15,
        lastOnlineTurn: 563,
      },
    };
    renderOverview({
      corporation: { ...corporation, plantsMode: true },
      sectors: [plantsSector, plantless],
    });
    const table = screen.getByRole("table");
    expect(within(table).getByText("Plants")).toBeTruthy();
    expect(within(table).getByText("Run / placed")).toBeTruthy();
    const row1 = within(table)
      .getAllByRole("row")
      .find((r) => within(r).queryByText("Region 1"))!;
    const count = within(row1).getByText("14");
    expect(count.getAttribute("title")).toMatch(/14 farms\. At full run they make about 899 units/);
    expect(within(row1).getByText("55%")).toBeTruthy();
    expect(within(row1).getByText("45%")).toBeTruthy();

    const row2 = within(table)
      .getAllByRole("row")
      .find((r) => within(r).queryByText("Connecticut"))!;
    expect(within(row2).getByText("Idle")).toBeTruthy();
    const bldg = within(row2).getByText("+1 bldg");
    expect(bldg.getAttribute("title")).toMatch(/1 still under construction/);
  });

  it("uses site accounts in overview rows and removes internal income from its total", () => {
    renderOverview({
      corporation: { ...corporation, plantsMode: true },
      sectors: [
        {
          ...sector(1, 0),
          profit: -2400,
          effectiveProfitMargin: 0,
          siteStatement: siteStatement({ revenue: 0, totalCost: 2400, income: 4800 }),
        },
      ],
    });
    const row = screen.getAllByRole("row").find((r) => within(r).queryByText("Region 1"))!;
    expect(within(row).getByText("$200")).toBeTruthy();
    expect(within(row).getByText("+$100")).toBeTruthy();
    expect(within(row).getByText("50.0%")).toBeTruthy();
  });

  it("renders a 2-column grid without a blank financial void for private corps viewed by outsiders", () => {
    renderOverview({
      corporation: { ...corporation, isPrivate: true, plantsMode: true },
      financials: null,
      balanceSheet: null,
      isCeo: false,
      sectors: [
        {
          ...sector(1, 0),
          plantCount: 1000,
          capacityUnits: 100_000,
          producedUnits: 100_000,
          fillRate: 0,
          fillRateBand: "low",
          ownSiteShare: 1,
        },
      ],
    });
    expect(screen.getByText(/Privately held/)).toBeTruthy();
    expect(screen.getByTestId("private-overview-grid")).toBeTruthy();
    expect(screen.getByText("100% int")).toBeTruthy();
  });

  it("places Ownership and Structure side by side below Key statistics instead of extending the right sidebar", () => {
    renderOverview({
      corporation: {
        ...corporation,
        shareholders: [{ characterId: "char-1", name: "Ben Harrison", shares: 1_000_000_000 }],
        totalShares: 1_000_000_000,
        subsidiaries: [
          { _id: "sub1", name: "Subsidiary One", ownershipPct: 100 },
          { _id: "sub2", name: "Subsidiary Two", ownershipPct: 100 },
        ],
      } as never,
    });
    const secondary = screen.getByTestId("overview-secondary-grid");
    expect(within(secondary).getByRole("heading", { name: "Ownership" })).toBeTruthy();
    expect(within(secondary).getByRole("heading", { name: "Structure" })).toBeTruthy();
    expect(within(secondary).getByText("Subsidiary One")).toBeTruthy();
    expect(within(secondary).queryByRole("heading", { name: "Operations" })).toBeNull();
  });

  it("lets mobile users sort sectors by profit lowest first", () => {
    renderOverview({
      sectors: [
        { ...sector(1, 5000), stateName: "Profit State", profit: 1000 },
        { ...sector(2, 5000), stateName: "Loss State", profit: -2500 },
      ],
    });
    const sortSelect = screen.getByRole("combobox", { name: "Sort sectors" });
    fireEvent.change(sortSelect, { target: { value: "profit" } });
    fireEvent.click(screen.getByRole("button", { name: /Sort direction/ }));
    const mobileList = document.querySelector(".md\\:hidden ul");
    expect(mobileList).toBeTruthy();
    const firstLink = mobileList!.querySelector("li a");
    expect(firstLink?.textContent).toContain("Loss State");
  });

  it("surfaces low-sales and losing sectors on Overview for hand-run CEOs without inbox spam", () => {
    renderOverview({
      isCeo: true,
      sectors: [
        {
          ...sector(1, 2400),
          stateName: "California",
          sectorLabel: "Telecommunications",
          profit: -24_000,
          producedUnits: 100,
          fillRate: 0.06,
          ownSiteShare: 0,
          deliveryLimitedFraction: 0,
        },
        {
          ...sector(2, 4800),
          stateName: "Kyushu",
          sectorLabel: "Telecommunications",
          profit: 12_000,
          producedUnits: 100,
          fillRate: 0.9,
          ownSiteShare: 0,
        },
      ],
    });
    const alert = screen.getByTestId("corp-sector-health-alert");
    expect(alert.textContent).toContain("1 of 2 active sectors sold under half of output");
    expect(alert.textContent).toContain("California Telecommunications at 6% placed");
    expect(alert.textContent).toContain("1 sector is losing money");
    expect(alert.textContent).toContain("-$1000/turn");
    const links = within(alert).getAllByRole("link", { name: "California Telecommunications" });
    expect(links.length).toBeGreaterThanOrEqual(1);
    expect(links[0].getAttribute("href")).toBe("/corporation/7/sector/s1");
  });

  it("hides the operations attention banner when sectors are healthy or viewer is not CEO", () => {
    renderOverview({
      isCeo: false,
      sectors: [
        {
          ...sector(1, 2400),
          profit: -24_000,
          producedUnits: 100,
          fillRate: 0.06,
        },
      ],
    });
    expect(screen.queryByTestId("corp-sector-health-alert")).toBeNull();
  });
});
