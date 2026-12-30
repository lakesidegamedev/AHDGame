/**
 * @vitest-environment happy-dom
 */
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/corporations.json";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SectorsTab from "./SectorsTab";
import { siteStatement } from "@/lib/corporations/rules/siteStatement";
import type { SectorDetail } from "./CorporationPageTypes";

vi.mock("./ExpandMarketModal", () => ({
  default: ({
    initialSectorType,
    initialStateId,
  }: {
    initialSectorType?: string;
    initialStateId?: string;
  }) => (
    <div
      data-testid="expand-modal"
      data-sector-type={initialSectorType ?? ""}
      data-state-id={initialStateId ?? ""}
    >
      Expand modal open
    </div>
  ),
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (v: number) => `$${v}`,
    toInternalFrom: (v: number) => v,
  }),
}));

const baseProps = {
  sectors: [],
  corpId: "corp-1",
  corporationType: "defense" as const,
  liquidCapital: 40_000,
  logisticsStrength: 0,
  onAbandonSector: () => undefined,
  abandoningSectorId: null,
  sectorsMessage: null,
  currentTurn: 10,
  plantsMode: true,
};

function render(ui: ReactElement) {
  return renderView(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        {children}
      </NextIntlClientProvider>
    ),
  });
}

describe("SectorsTab Build-here deep link", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens the expand modal only after isCeo resolves (ticket #1004 race)", async () => {
    const onConsumed = vi.fn();
    const { rerender } = render(
      <SectorsTab
        {...baseProps}
        isCeo={false}
        expandOnMount
        expandSectorType="defense"
        expandStateId="MD"
        onExpandDeepLinkConsumed={onConsumed}
      />
    );

    expect(screen.queryByTestId("expand-modal")).toBeNull();
    expect(onConsumed).not.toHaveBeenCalled();

    rerender(
      <SectorsTab
        {...baseProps}
        isCeo
        expandOnMount
        expandSectorType="defense"
        expandStateId="MD"
        onExpandDeepLinkConsumed={onConsumed}
      />
    );

    await waitFor(() => expect(screen.getByTestId("expand-modal")).toBeTruthy());
    const modal = screen.getByTestId("expand-modal");
    expect(modal.getAttribute("data-sector-type")).toBe("defense");
    expect(modal.getAttribute("data-state-id")).toBe("MD");
    expect(onConsumed).toHaveBeenCalledTimes(1);
  });

  it("does not open the expand modal without the deep-link flag", () => {
    render(<SectorsTab {...baseProps} isCeo />);
    expect(screen.queryByTestId("expand-modal")).toBeNull();
  });
});

describe("media advertising output on corporation sector cards", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows market-factor campaign ledger units in the sector revenue detail", () => {
    const { container } = render(
      <SectorsTab
        {...baseProps}
        sectors={[
          sector({
            _id: "media-market",
            sectorType: "media",
            mediaAdvertisingCampaignUnits: 137,
            mediaAdvertisingCampaignFactor: 0.1,
          }),
        ]}
        isCeo={false}
      />
    );

    fireEvent.mouseEnter(container.querySelectorAll(".cursor-help")[0]);
    expect(screen.getByText("Advertising campaigns counted")).toBeTruthy();
    expect(screen.getByText("137/day (10% factor)")).toBeTruthy();
  });

  it("marks a modifier-stack margin as an estimate and leaves realized margins alone", () => {
    const { rerender } = render(
      <SectorsTab
        {...baseProps}
        sectors={[
          sector({ _id: "m1", sectorType: "manufacturing", effectiveMarginModelled: true }),
        ]}
        isCeo={false}
      />
    );
    expect(screen.getAllByTestId("modelled-margin-mark").length).toBeGreaterThan(0);
    rerender(
      <SectorsTab
        {...baseProps}
        sectors={[
          sector({ _id: "m1", sectorType: "manufacturing", effectiveMarginModelled: false }),
        ]}
        isCeo={false}
      />
    );
    expect(screen.queryByTestId("modelled-margin-mark")).toBeNull();
  });

  it("shows zero planned-economy campaign output and its factor", () => {
    const { container } = render(
      <SectorsTab
        {...baseProps}
        sectors={[
          sector({
            _id: "media-planned",
            sectorType: "media",
            producedUnits: 0,
            mediaAdvertisingCampaignUnits: 0,
            mediaAdvertisingCampaignFactor: 0.25,
          }),
        ]}
        isCeo={false}
      />
    );

    fireEvent.mouseEnter(container.querySelectorAll(".cursor-help")[0]);
    expect(screen.getByText("Advertising campaigns counted")).toBeTruthy();
    expect(screen.getByText("0/day (25% factor)")).toBeTruthy();
  });
});

function sector(over: Partial<SectorDetail> & Pick<SectorDetail, "_id" | "sectorType">) {
  return {
    stateId: "OH",
    stateName: "Ohio",
    sectorLabel: "Sector",
    targetGrowthRate: 0,
    currentGrowthRate: 0,
    currentGrowthCost: 0,
    revenue: 1_000_000,
    financialRevenue: 1_000_000,
    realizedRevenue: 1_000_000,
    profitMargin: 10,
    effectiveProfitMargin: 10,
    marketSharePercent: 10,
    unemploymentModifier: 0,
    gridReliabilityModifier: 0,
    corruptionModifier: 0,
    workforceSkillModifier: null,
    crimeRateModifier: null,
    broadbandModifier: null,
    roadConditionModifier: null,
    carbonEmissionsModifier: null,
    costOfLivingModifier: null,
    commodityModifier: 0,
    homeLocationModifier: 0,
    stateSectorSpecializationModifier: 0,
    inflationModifier: 0,
    debtToGdpModifier: 0,
    deficitToGdpModifier: 0,
    foreignTariffModifier: 0,
    domesticTariffMalus: 0,
    profit: 100_000,
    workers: 1_000,
    capacityUnits: 10_000,
    plantCount: 2,
    producedUnits: 9_300,
    soldUnits: 9_000,
    ...over,
  } as SectorDetail;
}

const mixedSectors = [
  sector({
    _id: "s1",
    sectorType: "manufacturing",
    strategyId: "heavy_metals",
    displayName: "Cleveland Works",
  }),
  sector({
    _id: "s2",
    sectorType: "manufacturing",
    strategyId: "electronics_manufacturing",
    stateId: "MI",
    stateName: "Michigan",
    displayName: "Flint Assembly",
  }),
  sector({
    _id: "s3",
    sectorType: "energy",
    strategyId: "solar",
    stateId: "NM",
    stateName: "New Mexico",
    displayName: "Albuquerque Solar",
  }),
];

/** Pick a division from the sector type select. */
function pickType(value: string) {
  fireEvent.change(screen.getByLabelText("Sector type"), { target: { value } });
}

describe("SectorsTab type select and dossier", () => {
  afterEach(() => {
    cleanup();
  });

  it.each([
    {
      lock: { reason: "diffusion", opensYear: 2036 } as const,
      label: " (Opens in Canada in 2036)",
    },
    { lock: { reason: "tech" } as const, label: " (Requires research)" },
    { lock: undefined, label: "" },
  ])("shows the right availability for a production method ($label)", ({ lock, label }) => {
    const onStrategyChange = vi.fn();
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        onStrategyChange={onStrategyChange}
        sectors={[
          sector({
            sectorType: "logistics",
            _id: "ontario-logistics",
            stateId: "ON",
            stateName: "Ontario",
            countryId: "CA",
            strategyId: "standard",
            methodLocks: lock ? { autonomous_freight: lock } : undefined,
          }),
        ]}
      />
    );

    const pickers = screen.getAllByRole("combobox", { name: /Operating strategy/ });
    for (const picker of pickers) {
      const option = within(picker).getByRole("option", {
        name: `Autonomous Freight${label}`,
      });
      expect((option as HTMLOptionElement).disabled).toBe(!!lock);
      fireEvent.change(picker, { target: { value: "autonomous_freight" } });
      expect((picker as HTMLSelectElement).value).toBe(lock ? "standard" : "autonomous_freight");
    }
    expect(onStrategyChange).not.toHaveBeenCalled();
  });

  it("lists every owned type and shows every sector until one is picked", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);

    const select = screen.getByLabelText("Sector type") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(within(select).getByRole("option", { name: /All types/ })).toBeTruthy();
    expect(within(select).getByRole("option", { name: /Manufacturing/ })).toBeTruthy();
    expect(within(select).getByRole("option", { name: /Energy/ })).toBeTruthy();

    expect(screen.getByRole("heading", { name: "Owned sectors" })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Operating strategy" })).toBeNull();
  });

  it("opens the division dossier, its strategy panel and a retitled table", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);
    pickType("manufacturing");

    // Two sectors holding two plants each: the headline counts facilities, not
    // the sectors that own them.
    expect(screen.getByRole("heading", { name: "4 plants in 2 states" })).toBeTruthy();
    expect(screen.getByText("Manufacturing division")).toBeTruthy();
    expect(screen.getByText("Line utilisation")).toBeTruthy();

    const strategyTabs = screen.getByRole("tablist", { name: "Operating strategy" });
    expect(within(strategyTabs).getByRole("tab", { name: /Heavy Metals/ })).toBeTruthy();
    expect(
      within(strategyTabs).getByRole("tab", { name: /Electronics Manufacturing/ })
    ).toBeTruthy();

    expect(screen.getByRole("heading", { name: "Manufacturing plants" })).toBeTruthy();
    expect((screen.getByLabelText("Sector type") as HTMLSelectElement).value).toBe("manufacturing");
  });

  it("filters the table to the chosen type", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);

    // Rows render a desktop and a phone layout, so names appear more than once.
    expect(screen.getAllByText("Albuquerque Solar").length).toBeGreaterThan(0);
    pickType("manufacturing");
    expect(screen.queryAllByText("Albuquerque Solar")).toHaveLength(0);
    expect(screen.getAllByText("Cleveland Works").length).toBeGreaterThan(0);
  });

  it("opens the expand modal already pointed at the open division", async () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);
    pickType("energy");

    fireEvent.click(screen.getAllByRole("button", { name: /Build a power station/ })[0]);
    await waitFor(() => expect(screen.getByTestId("expand-modal")).toBeTruthy());
    expect(screen.getByTestId("expand-modal").getAttribute("data-sector-type")).toBe("energy");
  });

  it("shows no placeholder levers for controls the game does not have", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);
    pickType("manufacturing");

    expect(screen.queryByRole("button", { name: "Retool line" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch ▾" })).toBeNull();
  });

  it("offers exactly one build button, pointed at the open division", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);
    pickType("manufacturing");

    // The toolbar carries it. The dossier and the strategy panel used to add
    // their own, and the panel's only differed by pre-selecting a strategy.
    const builds = screen.getAllByRole("button", { name: /Build a plant/ });
    expect(builds).toHaveLength(1);
    for (const button of builds) expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: /Build a plant · / })).toBeNull();
  });

  it("keeps a site whose stored strategy no longer exists visible in the panel", () => {
    const orphaned = [
      sector({
        _id: "o1",
        sectorType: "manufacturing",
        strategyId: "a_removed_method",
        displayName: "Orphan Works",
      }),
    ];
    render(<SectorsTab {...baseProps} sectors={orphaned} isCeo />);
    pickType("manufacturing");

    // It must land in some tab rather than vanishing: the badges have to sum
    // to the division's site count.
    const tabs = within(screen.getByRole("tablist", { name: "Operating strategy" })).getAllByRole(
      "tab"
    );
    const counted = tabs.reduce(
      (sum, t) => sum + Number(t.textContent?.match(/(\d+)$/)?.[1] ?? 0),
      0
    );
    expect(counted).toBe(1);
  });

  it("unfilters the table when the last sector of the open division goes away", () => {
    const { rerender } = render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo />);
    pickType("energy");
    expect(screen.getByRole("heading", { name: "Energy power stations" })).toBeTruthy();

    // The CEO abandons the only energy sector. The select loses the type, and
    // the table must fall back to every sector rather than filtering to nothing.
    rerender(
      <SectorsTab
        {...baseProps}
        sectors={mixedSectors.filter((s) => s.sectorType !== "energy")}
        isCeo
      />
    );
    expect(screen.getByRole("heading", { name: "Owned sectors" })).toBeTruthy();
    expect(screen.getAllByText("Cleveland Works").length).toBeGreaterThan(0);
    expect(screen.queryByRole("tablist", { name: "Operating strategy" })).toBeNull();
  });

  it("still filters the table for a sector type the constants no longer name", () => {
    // `sectorType` is a plain string on the wire and a row can carry a type
    // that predates a rename. Picking it must still filter, even though there
    // is no dossier, palette or strategy table to open for it.
    const legacy = [
      ...mixedSectors,
      sector({
        _id: "x1",
        sectorType: "shipbuilding" as never,
        stateId: "ME",
        stateName: "Maine",
        displayName: "Bath Yards",
      }),
    ];
    render(<SectorsTab {...baseProps} sectors={legacy} isCeo />);
    expect(
      within(screen.getByLabelText("Sector type")).getByRole("option", { name: /shipbuilding/ })
    ).toBeTruthy();

    pickType("shipbuilding");
    expect((screen.getByLabelText("Sector type") as HTMLSelectElement).value).toBe("shipbuilding");
    expect(screen.getAllByText("Bath Yards").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Cleveland Works")).toHaveLength(0);
    // No dossier and no strategy panel: there is nothing known to describe.
    expect(screen.queryByText(/ division$/)).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Operating strategy" })).toBeNull();
  });

  it("shows no proposed levers to an outsider", () => {
    render(<SectorsTab {...baseProps} sectors={mixedSectors} isCeo={false} />);
    pickType("manufacturing");

    expect(screen.queryByRole("button", { name: "Retool line" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch ▾" })).toBeNull();
    // The dossier is not CEO-only: an outsider still gets the briefing.
    expect(screen.getByText("Manufacturing division")).toBeTruthy();
  });
});

describe("SectorsTab margins drawer", () => {
  beforeEach(() => {
    // Panels inside the tab load their own data; keep these renders offline.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const openDrawer = () =>
    fireEvent.click(screen.getAllByRole("button", { name: "Show margin breakdown" })[0]);

  it("drawer shows capacity to net profit", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[sector({ _id: "p1", sectorType: "manufacturing", displayName: "Akron Works" })]}
      />
    );
    openDrawer();
    const drawer = screen.getByRole("region", { name: "Margins, Akron Works" });
    expect(within(drawer).getByRole("heading", { name: "Plants → net profit" })).toBeTruthy();
    for (const line of ["Plants", "Produced", "Sold", "Operating profit", "Net profit"]) {
      expect(within(drawer).getAllByText(line).length).toBeGreaterThan(0);
    }
    expect(within(drawer).getByText("Effective margin build")).toBeTruthy();
    expect(within(drawer).getByText("Production policy")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "Build plants" }).getAttribute("href")).toBe(
      "/corporation/corp-1/sector/p1?build=1"
    );
    expect(within(drawer).getByRole("link", { name: "Details" }).getAttribute("href")).toBe(
      "/corporation/corp-1/sector/p1"
    );
    expect(within(drawer).getByRole("button", { name: "Abandon" })).toBeTruthy();
    // Splitting is a move against a rival, never on your own plants.
    expect(within(drawer).queryByRole("link", { name: "Split rival plants" })).toBeNull();
  });

  it("offers a rival the split planner from the drawer", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo={false}
        canSplitRivalPlants
        sectors={[sector({ _id: "p1", sectorType: "manufacturing", displayName: "Akron Works" })]}
      />
    );
    openDrawer();
    const drawer = screen.getByRole("region", { name: "Margins, Akron Works" });
    expect(
      within(drawer).getByRole("link", { name: "Split rival plants" }).getAttribute("href")
    ).toBe("/corporation/corp-1/sector/p1?split=1");
    expect(within(drawer).queryByRole("link", { name: "Build plants" })).toBeNull();
    expect(within(drawer).queryByRole("button", { name: "Abandon" })).toBeNull();
  });

  it("legacy rows keep the growth bar", () => {
    render(
      <SectorsTab
        {...baseProps}
        plantsMode={false}
        isCeo
        onGrowthChange={() => undefined}
        sectors={[sector({ _id: "g1", sectorType: "manufacturing", displayName: "Old Mill" })]}
      />
    );
    expect(screen.getAllByRole("slider").length).toBeGreaterThan(0);
    openDrawer();
    const drawer = screen.getByRole("region", { name: "Margins, Old Mill" });
    expect(within(drawer).queryByRole("heading", { name: "Plants → net profit" })).toBeNull();
    expect(within(drawer).getByText("Effective margin build")).toBeTruthy();
  });
});

describe("SectorsTab plants columns", () => {
  afterEach(() => {
    cleanup();
  });

  it("leads with plants, keeps units in the tooltip, and labels running and sold", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[
          sector({
            _id: "w1",
            sectorType: "manufacturing",
            displayName: "Akron Works",
            plantCount: 14,
            capacityUnits: 899,
            producedUnits: 494,
            soldUnits: 222,
            fillRate: 0.45,
            fillRateBand: "low",
          }),
        ]}
      />
    );
    const count = screen.getAllByText("14 plants")[0];
    expect(count.getAttribute("title")).toMatch(/about 899 units of output a day/);
    expect(screen.queryByText(/^899$/)).toBeNull();
    expect(screen.queryByText(/% used/)).toBeNull();
    expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
    expect(screen.getAllByText("55%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("45%").length).toBeGreaterThan(0);
  });

  it("reads a sector with no plants as not running yet", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[
          sector({
            _id: "z1",
            sectorType: "logistics",
            displayName: "Hartford Depot",
            plantCount: 0,
            capacityUnits: 0,
            producedUnits: 0,
            soldUnits: 0,
            fillRate: null,
            fillRateBand: null,
            workers: 0,
          }),
        ]}
      />
    );
    expect(screen.getAllByText("No depots yet").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Not running yet").length).toBeGreaterThan(0);
    expect(screen.queryByText("0 / 0 plants")).toBeNull();
  });
});

describe("SectorsTab quick mothball (suggestion 412)", () => {
  afterEach(() => {
    cleanup();
  });

  it("mothballs a running sector from its row", () => {
    const onMothballSector = vi.fn();
    render(
      <SectorsTab
        {...baseProps}
        sectors={[sector({ _id: "s1", sectorType: "manufacturing" })]}
        isCeo
        onMothballSector={onMothballSector}
      />
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Mothball" })[0]!);
    expect(onMothballSector).toHaveBeenCalledWith("s1", "mothball");
  });

  it("offers Reactivate on a mothballed sector", () => {
    const onMothballSector = vi.fn();
    render(
      <SectorsTab
        {...baseProps}
        sectors={[sector({ _id: "s1", sectorType: "manufacturing", mothballed: true })]}
        isCeo
        onMothballSector={onMothballSector}
      />
    );
    expect(screen.queryByRole("button", { name: "Mothball" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Reactivate" })[0]!);
    expect(onMothballSector).toHaveBeenCalledWith("s1", "reactivate");
  });

  it("shows no mothball control below the plants tier", () => {
    render(
      <SectorsTab
        {...baseProps}
        plantsMode={false}
        sectors={[sector({ _id: "s1", sectorType: "manufacturing" })]}
        isCeo
        onMothballSector={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Mothball" })).toBeNull();
  });

  it("marks the control busy while its request is in flight", () => {
    render(
      <SectorsTab
        {...baseProps}
        sectors={[sector({ _id: "s1", sectorType: "manufacturing" })]}
        isCeo
        onMothballSector={vi.fn()}
        mothballingSectorIds={new Set(["s1"])}
      />
    );
    const busy = screen.getAllByRole("button", { name: "Mothballing…" });
    expect(busy.length).toBeGreaterThan(0);
    for (const b of busy) {
      expect(b.getAttribute("aria-busy")).toBe("true");
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows no mothball control to a viewer who is not the CEO", () => {
    render(
      <SectorsTab
        {...baseProps}
        sectors={[sector({ _id: "s1", sectorType: "manufacturing" })]}
        isCeo={false}
        onMothballSector={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Mothball" })).toBeNull();
  });
});

describe("SectorsTab plants total reconciliation", () => {
  afterEach(() => {
    cleanup();
  });

  const withStatement = (id: string, input: Parameters<typeof siteStatement>[0]) =>
    sector({
      _id: id,
      sectorType: "manufacturing",
      displayName: `Works ${id}`,
      siteStatement: siteStatement(input),
    });

  it("explains the gap when internal supply charges have no matching income in the table", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[
          withStatement("a", { revenue: 1000, totalCost: 400, charge: 300 }),
          withStatement("b", { revenue: 2000, totalCost: 900, charge: 200 }),
        ]}
      />
    );
    const note = screen.getByTestId("sector-total-reconciliation");
    expect(note.textContent).toMatch(/^Rows add to /);
    expect(note.getAttribute("title")).toMatch(/charged .* for supplies from your other sites/);
    expect(screen.getByText("Internal transfers excluded")).toBeTruthy();
  });

  it("shows no reconciliation when internal income and charges offset", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[
          withStatement("a", { revenue: 1000, totalCost: 400, income: 300 }),
          withStatement("b", { revenue: 2000, totalCost: 900, charge: 300 }),
        ]}
      />
    );
    expect(screen.queryByTestId("sector-total-reconciliation")).toBeNull();
  });

  describe("single-industry credit", () => {
    it.each([
      [1, true],
      [2, false],
      [undefined, false],
    ])("with %s active industries shows the credit: %s", (count, shown) => {
      const { container } = render(
        <SectorsTab {...baseProps} isCeo={false} activeIndustryCount={count} />
      );
      expect((container.textContent ?? "").includes("Running costs are 12% lower")).toBe(shown);
    });
  });

  describe("sprawl rules sentence", () => {
    const manySectors = Array.from({ length: 16 }, (_, i) =>
      sector({ _id: `s${i}`, sectorType: "manufacturing", displayName: `Plant ${i}` })
    );

    it.each([undefined, null, Number.NaN])(
      "never prints NaN when logistics strength is %s",
      (value) => {
        const { container } = render(
          <SectorsTab
            {...baseProps}
            isCeo={false}
            sectors={manySectors}
            logisticsStrength={value as number | null | undefined}
          />
        );
        const text = container.textContent ?? "";
        expect(text).toContain("raises the threshold");
        expect(text).not.toContain("NaN");
        expect(text).not.toContain("now ");
      }
    );

    it("shows the corporation's own threshold and rate when strength is known", () => {
      const { container } = render(
        <SectorsTab {...baseProps} isCeo={false} sectors={manySectors} logisticsStrength={100} />
      );
      const text = container.textContent ?? "";
      expect(text).toContain("threshold is now 20");
      expect(text).toContain("the base of 15, plus 5 from your Logistics & Operations strength");
      expect(text).toContain("with 16 used by 16 sectors");
      expect(text).not.toContain("NaN");
    });

    it("charges small sites for the slots they use, not for one each", () => {
      const { container } = render(
        <SectorsTab
          {...baseProps}
          isCeo={false}
          sectors={manySectors}
          logisticsStrength={0}
          sprawlSlots={13.4}
        />
      );
      const text = container.textContent ?? "";
      expect(text).toContain("with 13.4 used by 16 sectors");
      expect(text).not.toContain("sector margin now");
    });
  });
});

describe("SectorsTab primary action placement", () => {
  afterEach(() => {
    cleanup();
  });

  it("puts the CEO's new-sector button ahead of the lead panels", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        leadPanels={<section data-testid="lead-panel">Product studio</section>}
      />
    );
    const action = screen.getByRole("button", { name: /New sector/ });
    const panel = screen.getByTestId("lead-panel");
    expect(action.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("provides a mobile sort selector so sectors can be sorted lowest profit first on small screens", () => {
    render(
      <SectorsTab
        {...baseProps}
        isCeo
        sectors={[
          sector({
            _id: "win",
            sectorType: "manufacturing",
            stateName: "Texas",
            displayName: "Region Grid",
            profit: 1200,
          }),
          sector({
            _id: "lose",
            sectorType: "telecommunications",
            stateName: "Ohio",
            displayName: "Region Telecom",
            profit: -800,
          }),
        ]}
      />
    );
    const sortSelect = screen.getByRole("combobox", { name: "Sort sectors" });
    fireEvent.change(sortSelect, { target: { value: "profit" } });
    fireEvent.click(screen.getByRole("button", { name: /Highest first/ }));
    const list = screen.getByRole("list", { name: "Sectors list" });
    const items = within(list).getAllByRole("listitem");
    expect(items[0]!.textContent).toContain("Region Telecom");
  });
});
