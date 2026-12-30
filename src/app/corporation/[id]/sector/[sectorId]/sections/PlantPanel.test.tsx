/**
 * @vitest-environment happy-dom
 */
import type { ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render as renderView, screen } from "@testing-library/react";
import PlantPanel from "./PlantPanel";
import type { PlantsData } from "../types";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (amount: number) => `${amount}` }),
}));

const plants = {
  capacityUnits: 2_000,
  producedUnits: 1_500,
  soldUnits: 1_400,
  unsoldUnits: 100,
  idleUnits: 500,
  fillRate: 1_400 / 1_500,
  idleCauses: [],
  mothballed: false,
  buildQueue: [],
  constructionInProgressAnchor: 0,
  depreciationPerTurn: 0.001,
  buildTurns: 72,
  workers: 1_867,
  workersDesired: 3_734,
  labourStaffingFactor: 0.5,
  unionizationPct: 31,
  laborIntensity: 0.93,
  governor: { active: false, startTurn: 1, rampTurns: 48, turnsRemaining: 0, cap: 0.15 },
  currentTurn: 100,
} as unknown as PlantsData;

function noop() {}

describe("PlantPanel facility sizing", () => {
  it("shows output sent to own sites separately from unsold output in today's run", () => {
    const { container } = render(
      <PlantPanel
        plants={{
          ...plants,
          capacityUnits: 200,
          producedUnits: 150,
          soldUnits: 30,
          ownSiteUnits: 115,
          unsoldUnits: 5,
          idleUnits: 50,
          idleCauses: [{ cause: "demand", units: 50 }],
        }}
        sectorType="chemical_industries"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );
    const rows = Array.from(container.querySelectorAll("li"));
    expect(
      rows.find((row) => row.textContent?.includes("Sent to your sites"))?.textContent
    ).toContain("115");
    expect(rows.find((row) => row.textContent?.includes("Made, not sold"))?.textContent).toContain(
      "5"
    );
    const bar = container.querySelector('[role="img"]');
    expect(
      Array.from(bar?.children ?? []).map(
        (el) => Math.round(parseFloat((el as HTMLElement).style.width) * 10) / 10
      )
    ).toEqual([15, 57.5, 2.5, 25]);
  });

  it("sizes a vehicle production sector at one unit per plant, not the generic manufacturing size", () => {
    const vehiclePlants = {
      ...plants,
      capacityUnits: 250,
      plantCount: undefined,
      strategyId: "vehicle_assembly",
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 100,
          onlineTurn: 140,
          turnsRemaining: 40,
          smooth: true,
          unitsPerTurn: 13,
          unitsOrdered: 40 * 13,
          unitsDelivered: 0,
          costPaidAnchor: 1_000_000,
          progress: 0,
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={vehiclePlants}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    // 40 units ordered is 40 assembly plants, not floor(40 / 25) = 1.
    expect(screen.getByText("0 of 40 plants finished")).toBeTruthy();
    expect(screen.queryByText(/0 of 1 plant built/)).toBeNull();
  });

  it("labels the build bar as capacity arrived, not plants finished or money paid", () => {
    const partial = {
      ...plants,
      capacityUnits: 250,
      plantCount: undefined,
      strategyId: "vehicle_assembly",
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 100,
          onlineTurn: 140,
          turnsRemaining: 6,
          smooth: true,
          unitsPerTurn: 13,
          unitsOrdered: 40 * 13,
          unitsDelivered: 0,
          costPaidAnchor: 170_000,
          progress: 0.85,
        },
      ],
    } as unknown as PlantsData;
    render(
      <PlantPanel
        plants={partial}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );
    expect(screen.getByText(/Bar: 85% of the ordered capacity has arrived/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("85");
  });
});

describe("PlantPanel vehicle recipe", () => {
  it("counts vehicle plants for a manufacturing sector on a vehicle strategy", () => {
    const vehicleRecipePlants = {
      ...plants,
      capacityUnits: 41.7 * 13,
      plantCount: undefined,
      strategyId: "vehicle_assembly",
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 531,
          onlineTurn: 551,
          turnsRemaining: 14,
          smooth: true,
          unitsPerTurn: 26,
          unitsOrdered: 40 * 13,
          unitsDelivered: 12.4 * 13,
          costPaidAnchor: 1_000_000,
          progress: 0.31,
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={vehicleRecipePlants}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    // Same size as the ledger and the build dialog: one vehicle unit per plant.
    expect(screen.getByText("12 of 40 plants finished")).toBeTruthy();
    expect(
      screen.getByText(
        /about 2 plants arriving each turn · done on turn 551 \(\d+ to go\) · only finished plants run/
      )
    ).toBeTruthy();
    expect(screen.getByText("41")).toBeTruthy();
    expect(screen.getByText(/28 more still being built/)).toBeTruthy();
    expect(screen.queryByText(/units per day/)).toBeNull();
  });
});

describe("PlantPanel order that lands whole", () => {
  it("gives a ready turn, not a per-turn rate, for an order under one plant (ticket 1753)", () => {
    const steppedPlants = {
      ...plants,
      capacityUnits: 0,
      plantCount: undefined,
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 606,
          onlineTurn: 614,
          turnsRemaining: 6,
          smooth: true,
          unitsPerTurn: 0,
          unitsOrdered: 193,
          unitsDelivered: 0,
          costPaidAnchor: 1_000_000,
          progress: 0,
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={steppedPlants}
        sectorType="extraction"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText(/ready on turn 614 \(6 to go\)/)).toBeTruthy();
    expect(screen.queryByText(/arriving each turn/)).toBeNull();
  });

  it("shows the per-turn arrival for a multi-plant order", () => {
    const steppedPlants = {
      ...plants,
      capacityUnits: 0,
      plantCount: undefined,
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 0,
          onlineTurn: 6,
          turnsRemaining: 5,
          smooth: true,
          unitsPerTurn: 1_250,
          nextArrivalTurn: 1,
          unitsOrdered: 1_250,
          unitsDelivered: 0,
          costPaidAnchor: 1_000_000,
          progress: 0,
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={steppedPlants}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText(/arriving each turn · done on turn 6 \(5 to go\)/)).toBeTruthy();
  });

  it("counts pre-1.24 build orders using their stamped plantUnits and labels them legacy", () => {
    const legacyPlants = {
      ...plants,
      capacityUnits: 1_250,
      plantCount: 2,
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 950,
          onlineTurn: 960,
          turnsRemaining: 5,
          smooth: true,
          unitsPerTurn: 50,
          unitsOrdered: 100,
          unitsDelivered: 25,
          plantUnits: 25,
          costPaidAnchor: 100_000,
          progress: 0.25,
        },
        {
          orderIndex: 1,
          startTurn: 955,
          onlineTurn: 990,
          turnsRemaining: 35,
          smooth: true,
          unitsPerTurn: 625,
          unitsOrdered: 1_250,
          unitsDelivered: 0,
          plantUnits: 625,
          costPaidAnchor: 2_000_000,
          progress: 0,
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={legacyPlants}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText("1 of 4 plants finished")).toBeTruthy();
    expect(
      screen.getByText(/legacy 25-unit plants · about 2 plants arriving each turn/)
    ).toBeTruthy();
    expect(screen.getByText("0 of 2 plants finished")).toBeTruthy();
    expect(screen.queryByText(/legacy 625-unit/)).toBeNull();
  });
});

describe("PlantPanel workforce", () => {
  it("shows raw facilities worn per turn and per day in the Wear and tear tooltip and omits duplicate Build CTA", () => {
    render(
      <PlantPanel
        plants={{ ...plants, plantCount: 19_608, depreciationPerTurn: 0.0005 }}
        sectorType="logistics"
        averageWageLevel={1}
        isCeo
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
        onResize={noop}
      />
    );

    expect(screen.queryByRole("button", { name: /Open more depots/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Mothball \(0%\)/i })).toBeTruthy();
    fireEvent.mouseEnter(screen.getByLabelText("About Wear and tear"));
    expect(screen.getByText(/About 9\.8 depots wear down each turn \(235\/day\)/)).toBeTruthy();
  });

  it("links the covering union with its emblem and shows the average wage level", () => {
    const { container } = render(
      <PlantPanel
        plants={plants}
        sectorType="manufacturing"
        unionId="union-1"
        unionName="United Steelworkers"
        averageWageLevel={1.15}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText("1,867")).toBeTruthy();
    expect(screen.getByText("31% in a union")).toBeTruthy();
    expect(screen.getByText("Avg wage level 1.15×")).toBeTruthy();
    expect(screen.getByText(/1,867 of 3,734 jobs filled/)).toBeTruthy();
    expect(screen.getByText(/Higher pay can win a larger share/)).toBeTruthy();

    const unionLink = screen.getByRole("link", { name: "United Steelworkers" });
    expect(unionLink.getAttribute("href")).toBe("/unions/union-1");
    expect(
      [...container.querySelectorAll("img")].some((image) =>
        (image.getAttribute("src") ?? "").includes("United_Steelworkers")
      )
    ).toBe(true);
  });

  it("shows the state labour pool against every employer's wanted workers", () => {
    render(
      <PlantPanel
        plants={plants}
        sectorType="manufacturing"
        averageWageLevel={1.5}
        stateName="Ohio"
        stateLabourMarket={{
          labourForce: 1_000_000,
          labourDemand: 2_000_000,
          corporateEmployed: null,
          tightness: 2,
          stateWageIndex: 1.2,
          sectorRelativeBid: 1.25,
          targetStaffingFactor: 0.625,
        }}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText("Workers available in Ohio")).toBeTruthy();
    expect(screen.getByText("1,000,000")).toBeTruthy();
    expect(screen.getByText("Workers all employers in Ohio want")).toBeTruthy();
    expect(screen.getByText("2,000,000")).toBeTruthy();
    expect(screen.getByText("Your pay vs the Ohio average")).toBeTruthy();
    expect(screen.getByText("1.25×")).toBeTruthy();
    expect(
      screen.getByText(
        /Raising pay only wins you a bigger share compared with other employers here; it does not add workers\./
      )
    ).toBeTruthy();
    expect(screen.getByText(/At this pay you can fill about 63% of your jobs/)).toBeTruthy();
    expect(screen.queryByText(/Higher pay can win a larger share/)).toBeNull();
  });

  it("says the pool is large enough when only this sector's staffing is catching up", () => {
    render(
      <PlantPanel
        plants={plants}
        sectorType="manufacturing"
        averageWageLevel={1}
        stateName="Ohio"
        stateLabourMarket={{
          labourForce: 1_000_000,
          labourDemand: 400_000,
          corporateEmployed: null,
          tightness: 0.4,
          stateWageIndex: null,
          sectorRelativeBid: null,
          targetStaffingFactor: 1,
        }}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(
      screen.getByText(/There are enough workers in this state for every employer/)
    ).toBeTruthy();
    expect(screen.queryByText(/Your pay vs/)).toBeNull();
  });

  it("separates a media sector's audience run from contractable ledger output", () => {
    render(
      <PlantPanel
        plants={plants}
        marketSupplies={[
          {
            commodity: "advertising",
            label: "Advertising",
            icon: "AD",
            colors: "",
            unit: "impressions",
            units: 140,
            rate: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrice: 1,
            regionalPrice: 1,
            marketPrice: 1,
            weight: 100,
            priceImpact: 0,
          },
        ]}
        sectorType="media"
        mediaAdvertisingCampaignFactor={0.1}
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(
      screen.getByText(/Commodity ledger output: Advertising 140 impressions\/day/)
    ).toBeTruthy();
    expect(screen.getByText(/advertising market may apply further limits/)).toBeTruthy();
    expect(
      screen.getByText("Advertising campaigns counted: 140/day (10% media output factor)")
    ).toBeTruthy();
  });

  it("shows the planned economy campaign factor and keeps zero output visible", () => {
    render(
      <PlantPanel
        plants={{ ...plants, producedUnits: 0 }}
        marketSupplies={[
          {
            commodity: "advertising",
            label: "Advertising",
            icon: "AD",
            colors: "",
            unit: "impressions",
            units: 0,
            rate: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrice: 1,
            regionalPrice: 1,
            marketPrice: 1,
            weight: 100,
            priceImpact: 0,
          },
        ]}
        sectorType="media"
        mediaAdvertisingCampaignFactor={0.25}
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(
      screen.getByText("Advertising campaigns counted: 0/day (25% media output factor)")
    ).toBeTruthy();
  });
});

describe("PlantPanel shortage build speed-up", () => {
  const queued = (extra: object = {}) =>
    ({
      ...plants,
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 100,
          onlineTurn: 120,
          turnsRemaining: 20,
          smooth: true,
          unitsPerTurn: 13,
          unitsOrdered: 40 * 13,
          unitsDelivered: 10,
          costPaidAnchor: 1_000_000,
          progress: 0.25,
          accelerated: false,
          acceleratedFromTurn: null,
          ...extra,
        },
      ],
    }) as unknown as PlantsData;

  it("says why an order the speed-up touched finishes earlier than quoted", () => {
    render(
      <PlantPanel
        plants={queued({ accelerated: true, acceleratedFromTurn: 140 })}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(
      screen.getByText(
        "Brought forward to turn 120 (was turn 140): this market is short of what these plants make, so the remaining build time was halved."
      )
    ).toBeTruthy();
  });

  it("stays quiet on an order the speed-up never touched", () => {
    render(
      <PlantPanel
        plants={queued()}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={false}
        busy={false}
        message=""
        onOpenBuild={noop}
        onCancelOrder={noop}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.queryByText(/Brought forward to turn/)).toBeNull();
  });
});

describe("PlantPanel material_v1 BOM progress and escrow top-up", () => {
  it("renders BOM progress rows, bottleneck badge, awaitingFunding alert, and top-up control", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const onTopUpOrder = vi.fn();
    const materialPlants = {
      ...plants,
      buildQueue: [
        {
          orderIndex: 0,
          startTurn: 100,
          onlineTurn: 120,
          turnsRemaining: 20,
          smooth: true,
          unitsPerTurn: 13,
          unitsOrdered: 40 * 13,
          unitsDelivered: 10,
          costPaidAnchor: 1_000_000,
          progress: 0.25,
          capexMode: "material_v1" as const,
          escrowAnchor: 25_000,
          initialEscrowAnchor: 100_000,
          spentOnMaterialsAnchor: 75_000,
          awaitingFunding: true,
          bottleneckCommodity: "steel",
          bomTotal: { steel: 200, building_materials: 100 },
          bomDelivered: { steel: 50, building_materials: 80 },
        },
      ],
    } as unknown as PlantsData;

    render(
      <PlantPanel
        plants={materialPlants}
        sectorType="manufacturing"
        averageWageLevel={1}
        isCeo={true}
        busy={false}
        message=""
        liquidCurrencyCode="USD"
        onOpenBuild={noop}
        onCancelOrder={noop}
        onTopUpOrder={onTopUpOrder}
        onMothball={noop}
        onReactivate={noop}
      />
    );

    expect(screen.getByText("Paused: awaiting escrow top-up")).toBeTruthy();
    expect(screen.getByText("Bottleneck: Steel & Metals")).toBeTruthy();
    expect(screen.getByText("50 / 200 (25%)")).toBeTruthy();
    expect(screen.getByText("80 / 100 (80%)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Top up escrow" }));
    const input = screen.getByLabelText("Escrow top-up amount") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "40000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fund escrow" }));

    expect(onTopUpOrder).toHaveBeenCalledWith(0, 40_000);
  });
});

function render(ui: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );
}
