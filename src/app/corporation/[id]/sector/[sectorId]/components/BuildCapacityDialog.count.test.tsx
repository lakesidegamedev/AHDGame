/**
 * @vitest-environment happy-dom
 */
import type { ComponentProps, ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../messages/en/corporations.json";
import { cleanup, fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BuildCapacityDialog from "./BuildCapacityDialog";
import type { PlantsData } from "../types";
import { plantSizeUnits } from "@/lib/constants/facilityQuantum";
import { MAX_BUILD_UNITS_PER_ORDER } from "@/lib/constants/capacityEconomy";
import { pacedBuildTurns } from "@/lib/corporations/rules/capexPacing";
import { buildCapexBomPreview } from "@/lib/corporations/rules/capexBom";
import type { CorporationType } from "@/lib/constants/corporations";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (amount: number) => `$${Math.round(amount).toLocaleString("en-US")}`,
    formatFull: (amount: number) => `$${amount.toFixed(2)}`,
  }),
}));

/** Only the fields the dialog actually reads; the rest never render. */
const plants = {
  capacityUnits: 1_000,
  fillRate: 1,
  mothballed: false,
  buildTurns: 3,
  laborIntensity: 2,
  demandGapUnits: 10_000_000,
  measuredDemandGapUnits: 10_000_000,
  workers: 10,
  workersDesired: 10,
  producedUnits: 1_000,
  soldUnits: 1_000,
  activeCapacityPercent: 100,
  depreciationPerTurn: 0,
  investment: { overheadDailyAnchor: 0, taxRatePercent: 0, operatingReserveAnchor: 10 },
  pnl: {
    profitPerUnitAnchor: 5,
    revenueAnchor: 10_000,
    inputsAnchor: 0,
    labourAnchor: 0,
    complianceAnchor: 0,
    otherOperatingAnchor: 0,
    growthAndBuildAnchor: 0,
    upkeepAnchor: 0,
  },
  buildQuote: {
    unitPriceAnchor: 1,
    dominanceMultiplier: 1,
    rateMultiplier: 1,
    acumenMultiplier: 1,
    techMultiplier: 1,
    hostPriceMultiplier: 1,
    perUnitAnchor: 1,
    fxSpreadRate: 0,
    perUnitChargedAnchor: 1,
    corpCapitalAnchor: 1_000_000_000,
    maxAffordableUnits: 1_000_000_000,
  },
} as unknown as PlantsData;

function renderDialog(
  onSubmit = vi.fn(),
  plantData = plants,
  sectorType: CorporationType = "manufacturing",
  strategy?: ComponentProps<typeof BuildCapacityDialog>["strategy"],
  strategySiteActions?: ComponentProps<typeof BuildCapacityDialog>["strategySiteActions"]
) {
  render(
    <BuildCapacityDialog
      open
      onClose={vi.fn()}
      plants={plantData}
      sectorType={sectorType}
      sectorLabel="Manufacturing"
      strategy={strategy}
      strategySiteActions={strategySiteActions}
      submitting={false}
      errorMessage=""
      onSubmit={onSubmit}
    />
  );
  return { input: screen.getByRole("textbox") as HTMLInputElement, onSubmit };
}

const NO_MODS = { shiftKey: false, ctrlKey: false, metaKey: false };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("does not call a mixed funded shortage oversupply when conservative sizing is zero", () => {
  renderDialog(vi.fn(), {
    ...plants,
    measuredDemandGapUnits: 0,
    buildDemandTurn: 778,
    buildDemand: [
      {
        commodity: "network_services",
        scope: "regional",
        funded: 0,
        delivered: 0,
        unmet: 0,
        capacityUnits: 0,
      },
      {
        commodity: "network_services",
        scope: "national",
        funded: 100,
        delivered: 0,
        unmet: 100,
        capacityUnits: 100,
      },
      {
        commodity: "software",
        scope: "national",
        funded: 3,
        delivered: 3,
        unmet: 0,
        capacityUnits: 0,
      },
    ],
  });
  // Each product reads on its own; a covered product no longer zeroes the whole site.
  expect(screen.getByTestId("build-market-row-network_services").textContent).toContain(
    "Buyers waiting"
  );
  expect(screen.getByTestId("build-market-row-software").textContent).toContain("Covered");
  expect(screen.getByTestId("build-market-headline").textContent).toContain(
    "Unfilled paid orders are mostly in Network Services, if offers meet buyers' price limits."
  );
  expect(screen.getByText(/Advice, not a limit/)).toBeTruthy();
  expect(screen.getByTestId("build-room").textContent).not.toContain("recommended");
  expect(screen.queryByText(/oversupplied/)).toBeNull();
});

it("distinguishes paid orders from cap estimates in mixed-output advice", () => {
  renderDialog(vi.fn(), {
    ...plants,
    buildDemand: [
      {
        commodity: "electronics",
        scope: "national",
        funded: 10000,
        delivered: 5000,
        unmet: 5000,
        capacityUnits: 5000,
      },
      {
        commodity: "software",
        scope: "national",
        funded: 300,
        delivered: 300,
        unmet: 0,
        capacityUnits: 0,
        capHiddenUnmet: 200,
      },
    ],
  });
  expect(screen.getByTestId("build-market-headline").textContent).toContain(
    "There are unfilled paid orders for Electronics & Semiconductors."
  );
  expect(screen.getByTestId("build-market-row-software").textContent).toContain(
    "Paid orders covered"
  );
  expect(screen.getByTestId("build-market-readout").textContent).toContain(
    "Prices here are at the cap. Demand above paid orders is not counted."
  );
  expect(screen.getByTestId("build-market-readout").textContent).not.toMatch(/model estimate/i);
  expect(screen.getByTestId("build-market-row-electronics").textContent).toContain(
    "national market"
  );
  expect(screen.getByText("Match demand uses paid orders only.")).toBeTruthy();
});

it("keeps unfilled orders visible below one facility of measured room", () => {
  renderDialog(vi.fn(), {
    ...plants,
    measuredDemandGapUnits: 1.33,
    buildDemand: [
      {
        commodity: "electronics",
        scope: "national",
        funded: 10,
        delivered: 8,
        unmet: 2,
        capacityUnits: 1.33,
      },
    ],
  });
  expect(screen.getByTestId("build-market-headline").textContent).toContain(
    "Some paid orders went unfilled."
  );
  expect(screen.getByTestId("build-market-row-electronics").textContent).toContain(
    "2 unfilled, with room for less than one"
  );
});

it("shows cash left and the price factor that reconciles base to construction", () => {
  const units = plantSizeUnits("manufacturing");
  renderDialog(vi.fn(), {
    ...plants,
    buildQuote: { ...plants.buildQuote, unitPriceAnchor: 9, buildPriceScaleMultiplier: 1 / 9 },
  });

  expect(screen.getByTestId("build-cash-after").textContent).toContain(
    `Cash left after build $${(plants.buildQuote.corpCapitalAnchor - units).toLocaleString("en-US")}`
  );
  expect(screen.getByText("Standard build price adjustment").closest("div")?.textContent).toContain(
    "÷ 9"
  );
  expect(screen.getByText("Construction subtotal").nextSibling?.textContent).toBe(
    `$${units.toFixed(2)}`
  );
});

it("keeps the default view to the headline figures and one details disclosure", () => {
  renderDialog();
  expect(screen.getByText("Build total")).toBeTruthy();
  expect(screen.getByText("First opening")).toBeTruthy();
  expect(screen.getByText("Profit per turn once open")).toBeTruthy();
  expect(screen.getByText("Payback on this order")).toBeTruthy();
  expect(screen.getByTestId("build-room").textContent).toContain("recommended");
  expect(document.querySelectorAll("details")).toHaveLength(1);
  expect(screen.queryByText(/Demand today is not guaranteed/)).toBeNull();
});

it("reveals recommendations for available strategies on request", () => {
  renderDialog(
    vi.fn(),
    {
      ...plants,
      measuredDemandGapUnits: 0,
      strategyBuildRoom: { standard: 0, hardware: 4, software: null, quantum: 10 },
    },
    "technology",
    {
      currentStrategyId: "standard",
      currentStrategyName: "Standard",
      availableStrategies: [
        { id: "standard", name: "Standard", description: "" },
        { id: "hardware", name: "Hardware Focus", description: "" },
        { id: "software", name: "Software Focus", description: "" },
        { id: "quantum", name: "Quantum Computing", description: "", locked: true },
      ],
    }
  );
  expect(screen.getByTestId("build-room").textContent).toContain(
    "Standard · 0 campuses recommended"
  );
  expect(screen.queryByText("Hardware Focus")).toBeNull();
  const compare = screen.getByRole("button", { name: "Compare strategies" });
  fireEvent.click(compare);
  expect(compare.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Hardware Focus").parentElement?.textContent).toContain(
    "4 campuses recommended"
  );
  expect(screen.getByText("Software Focus").parentElement?.textContent).toContain("n/a");
  expect(screen.queryByText("Quantum Computing")).toBeNull();
  fireEvent.click(compare);
  expect(screen.queryByText("Hardware Focus")).toBeNull();
});

it("quotes and submits an alternate strategy as a new site", async () => {
  const quote = vi.fn().mockResolvedValue({
    totalCostAnchor: 2000,
    buildTurns: 12,
    affordable: true,
  });
  const build = vi.fn().mockResolvedValue(true);
  const currentBuild = vi.fn();
  renderDialog(
    currentBuild,
    plants,
    "technology",
    {
      currentStrategyId: "standard",
      currentStrategyName: "Standard",
      availableStrategies: [
        { id: "standard", name: "Standard", description: "" },
        { id: "hardware", name: "Hardware Focus", description: "" },
      ],
    },
    { quote, build }
  );
  fireEvent.click(screen.getByRole("button", { name: "Compare strategies" }));
  fireEvent.click(screen.getByRole("button", { name: "New site · Hardware Focus" }));
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  const submit = await screen.findByRole("button", { name: "Build new site" });
  fireEvent.click(submit);
  expect(quote).toHaveBeenCalledWith(
    plantSizeUnits("technology"),
    expect.objectContaining({ strategyId: "hardware" })
  );
  const newSite = quote.mock.calls[0][1];
  expect(build).toHaveBeenCalledWith(
    plantSizeUnits("technology"),
    { ...newSite, maximumCostAnchor: 2000 },
    false
  );
  expect(currentBuild).not.toHaveBeenCalled();
});

it("reports profit per turn and payback from the cash scenario", () => {
  renderDialog();
  const text = document.querySelector("dl")?.textContent ?? "";
  expect(text).toMatch(/Profit per turn once open\$[\d,]+/);
  expect(text).toMatch(/Payback on this order\d+ turns/);
});

describe("build advice lines", () => {
  it("names why profit and payback are missing, by cause", () => {
    renderDialog(vi.fn(), { ...plants, producedUnits: 0 });
    expect(screen.getByTestId("build-forecast-reason").textContent).toContain(
      "made nothing last turn"
    );
    cleanup();
    renderDialog(vi.fn(), { ...plants, capacityUnits: 0, producedUnits: 0 });
    expect(screen.getByTestId("build-forecast-reason").textContent).toContain("no plants running");
    cleanup();
    renderDialog(vi.fn(), { ...plants, mothballed: true });
    expect(screen.getByTestId("build-forecast-reason").textContent).toContain("mothballed");
    cleanup();
    renderDialog(vi.fn(), {
      ...plants,
      investment: undefined,
      governor: { ...plants.governor, active: true, turnsRemaining: 5 },
    });
    expect(screen.getByTestId("build-forecast-reason").textContent).toContain(
      "market support ramp"
    );
  });

  it.each(["inputsAnchor", "revenueAnchor", "labourAnchor", "upkeepAnchor"] as const)(
    "withholds automatic sizing and returns when %s is missing from the response",
    (field) => {
      const pnl = { ...plants.pnl, [field]: null };
      renderDialog(vi.fn(), { ...plants, pnl }, "construction");
      expect(screen.getByTestId("build-forecast-reason").textContent).toContain("incomplete");
      expect(screen.getByTestId("build-match-demand-line").textContent).toContain(
        "needs current operating results"
      );
      expect(
        (screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement).disabled
      ).toBe(true);
    }
  );

  it.each(["perUnitAnchor", "perUnitChargedAnchor"] as const)(
    "shows a missing quote instead of a loss or a free build without %s",
    (field) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const buildQuote = {
        ...plants.buildQuote,
        [field]: null,
        financing: { corporationId: "corp", currency: "USD" as const, localPerAnchor: 1 },
      };
      renderDialog(vi.fn(), { ...plants, buildQuote }, "construction");
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.getByTestId("build-forecast-reason").textContent).toContain(
        "price is unavailable"
      );
      expect(screen.getByTestId("build-match-demand-line").textContent).toContain(
        "price is unavailable"
      );
      expect(
        (screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement).disabled
      ).toBe(true);
      expect(
        (screen.getByRole("button", { name: "Open 1 yard" }) as HTMLButtonElement).disabled
      ).toBe(true);
      expect(screen.queryByTestId("build-cash-after")).toBeNull();
    }
  );

  it("keeps a measured zero distinct from a missing figure", () => {
    renderDialog(
      vi.fn(),
      { ...plants, pnl: { ...plants.pnl, revenueAnchor: 0, labourAnchor: 100 } },
      "construction"
    );
    expect(screen.getByTestId("build-match-demand-line").textContent).toContain(
      "would not make money"
    );
    expect(screen.queryByTestId("build-forecast-reason")).toBeNull();
    cleanup();
    renderDialog(vi.fn(), plants, "construction");
    expect(screen.getByTestId("build-match-demand-line").textContent).toContain("recommended");
  });

  it("explains the cost-only forecast as a sales assumption", () => {
    renderDialog(vi.fn(), {
      ...plants,
      demandGapUnits: 0,
      pnl: { ...plants.pnl, labourAnchor: 6000 },
    });
    expect(screen.getByTestId("build-no-extra-buyers").textContent).toContain(
      "The forecast assumes the extra capacity will add running costs and bring in no extra sales."
    );
    cleanup();
    renderDialog();
    expect(screen.queryByTestId("build-no-extra-buyers")).toBeNull();
  });

  it("shows the recommended count, or the reason there is none, beside Match demand", () => {
    renderDialog();
    expect(screen.getByTestId("build-match-demand-line").textContent).toMatch(/recommended/);
    cleanup();
    renderDialog(vi.fn(), plants, "extraction");
    expect(screen.getByTestId("build-match-demand-line").textContent).toMatch(
      /Automatic sizing can't check/
    );
  });

  it("warns when the target state's freight is over its limit", () => {
    render(
      <BuildCapacityDialog
        open
        onClose={vi.fn()}
        plants={plants}
        stateName="Ohio"
        freightState={{ observedLoad: 150, capacity: 100, turn: 1 }}
        sectorType="manufacturing"
        sectorLabel="Manufacturing"
        submitting={false}
        errorMessage=""
        onSubmit={vi.fn()}
      />
    );
    expect(screen.getByTestId("build-freight-warning").textContent).toContain("will not ship");
  });

  it("does not show the legacy freight cap warning on funded worlds", () => {
    render(
      <BuildCapacityDialog
        open
        onClose={vi.fn()}
        plants={plants}
        stateName="California"
        freightState={{
          mode: "funded",
          turn: 534,
          stateSupply: 4_508,
          stateDemand: 1_383,
          countryId: "US",
          countrySupply: 47_656,
          countryDemand: 49_890,
        }}
        sectorType="manufacturing"
        sectorLabel="Manufacturing"
        submitting={false}
        errorMessage=""
        onSubmit={vi.fn()}
      />
    );
    expect(screen.queryByTestId("build-freight-warning")).toBeNull();
  });

  it("points a worker shortage at the wage level", () => {
    renderDialog(vi.fn(), { ...plants, workers: 5 });
    expect(document.body.textContent).toContain("Raising the wage level");
  });
});

it("sizes funded building counts from the funded build room", () => {
  const size = plantSizeUnits("telecommunications");
  renderDialog(
    vi.fn(),
    {
      ...plants,
      measuredDemandGapUnits: size * 4,
      buildDemand: [
        {
          commodity: "network_services",
          scope: "national",
          funded: 100,
          delivered: 0,
          unmet: 100,
          capacityUnits: size * 4,
        },
      ],
    },
    "telecommunications"
  );
  expect(screen.getByTestId("build-market-headline").textContent).toContain(
    "That gap matches about 4 more network hubs, if offers meet buyers' price limits."
  );
  expect(screen.queryByText(/share is fully claimed/i)).toBeNull();
  expect(
    screen.getByRole("region", { name: "Buyers for what you make" }).closest(".overscroll-contain")
  ).toBeTruthy();
  expect(document.body.style.overflow).toBe("hidden");
});

describe("BuildCapacityDialog plant size", () => {
  it("orders vehicle plants for a manufacturing sector on a vehicle strategy", () => {
    const { onSubmit } = renderDialog(vi.fn(), {
      ...plants,
      capacityUnits: 41.7,
      strategyId: "vehicle_assembly",
    } as PlantsData);
    // Owned count uses the same size as the ledger: 41 vehicle plants.
    expect(screen.getByText(/You run 41 plants here now/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Build 1 plant/ }));
    // One plant is one vehicle unit, exactly what the queue counts as one plant.
    expect(onSubmit).toHaveBeenCalledWith(1, undefined);
  });
});

describe("BuildCapacityDialog count control", () => {
  describe.each(["awaiting_approval", "funding"] as const)("existing request %s", (status) => {
    it.each([
      { quote: "missing base price", perUnitAnchor: null, perUnitChargedAnchor: 1 },
      { quote: "missing charged price", perUnitAnchor: 1, perUnitChargedAnchor: null },
      { quote: "both prices missing", perUnitAnchor: null, perUnitChargedAnchor: null },
      { quote: "complete price", perUnitAnchor: 1, perUnitChargedAnchor: 1 },
    ])("keeps the request accessible with $quote", ({ perUnitAnchor, perUnitChargedAnchor }) => {
      const onSubmit = vi.fn();
      const onWithdraw = vi.fn();
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      // An incomplete quote can arrive with null prices in the sector payload.
      const buildQuote = {
        ...plants.buildQuote,
        perUnitAnchor,
        perUnitChargedAnchor,
        financing: {
          corporationId: "corp",
          currency: "USD",
          localPerAnchor: 1,
          pendingRequest: { status, claimId: "original" },
        },
      } as PlantsData["buildQuote"];
      render(
        <BuildCapacityDialog
          open
          onClose={vi.fn()}
          plants={{ ...plants, buildQuote }}
          sectorType="construction"
          sectorLabel="Construction"
          submitting={false}
          errorMessage=""
          onSubmit={onSubmit}
          onWithdrawFinancing={onWithdraw}
        />
      );
      const submit = screen.getByRole("button", { name: "Open 1 yard" });
      expect(submit.hasAttribute("disabled")).toBe(true);
      fireEvent.click(submit);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.queryByText((text) => text.startsWith("Match demand"))).toBeNull();
      if (perUnitAnchor === null || perUnitChargedAnchor === null) {
        expect(screen.getByTestId("build-forecast-reason").textContent).toContain(
          "price is unavailable"
        );
      } else {
        expect(screen.queryByTestId("build-match-demand-line")).toBeNull();
      }
      const message = screen.getByText(
        status === "awaiting_approval"
          ? "Construction is awaiting lender approval. No cash has moved and no capacity is queued."
          : "Construction funding is settling. Further capacity changes are paused until it completes."
      );
      expect(message.closest("[hidden], details:not([open])")).toBeNull();
      const withdrawal = { name: "Withdraw construction request" };
      if (status === "awaiting_approval") {
        fireEvent.click(screen.getByRole("button", withdrawal));
        expect(onWithdraw).toHaveBeenCalledExactlyOnceWith("original");
      } else {
        expect(screen.queryByRole("button", withdrawal)).toBeNull();
        expect(onWithdraw).not.toHaveBeenCalled();
      }
    });
  });

  it("does not mount finance controls or query lenders without the gated payload", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    renderDialog();
    expect(screen.queryByLabelText(/Finance this build/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("matches measured buyer demand", () => {
    const units = plantSizeUnits("manufacturing");
    const { input } = renderDialog(vi.fn(), {
      ...plants,
      demandGapUnits: units * 3.9,
      measuredDemandGapUnits: units * 3.9,
    });
    fireEvent.click(screen.getByRole("button", { name: "Match demand: 3" }));
    expect(input.value).toBe("3");
    expect(screen.getByTestId("build-room").textContent).toContain("3 plants recommended");
    fireEvent.click(screen.getByLabelText(/build one more/i));
    expect(input.value).toBe("4");
    expect(screen.getByTestId("build-room").textContent).toContain("3 plants recommended");
  });

  it("disables shortcuts when cash or buyer room cannot fund one whole facility", () => {
    const units = plantSizeUnits("manufacturing");
    const { input } = renderDialog(vi.fn(), {
      ...plants,
      demandGapUnits: units / 2,
      measuredDemandGapUnits: units / 2,
      buildQuote: { ...plants.buildQuote, corpCapitalAnchor: 0, maxAffordableUnits: 0 },
    });
    const demand = screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement;
    expect(demand.disabled).toBe(true);
    fireEvent.click(demand);
    expect(input.value).toBe("1");
  });

  it("withholds automatic sizing without reliable operating history", () => {
    renderDialog(vi.fn(), { ...plants, investment: undefined });
    const demand = screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement;
    expect(demand.disabled).toBe(true);
    expect(screen.getByText(/Automatic sizing needs current operating results/)).toBeTruthy();
  });

  it("explains that outstanding debt withholds automatic sizing", () => {
    renderDialog(vi.fn(), {
      ...plants,
      investment: { ...plants.investment!, indebted: true },
    });
    expect(
      (screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getByText(/loans, bonds or unpaid bills/)).toBeTruthy();
  });

  it("does not offer Match demand for a build that fails the lower-price scenario", () => {
    renderDialog(vi.fn(), {
      ...plants,
      pnl: { ...plants.pnl, labourAnchor: 6000 },
    });
    expect(
      (screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getByText(/Expanding would not make money if sale prices fall/)).toBeTruthy();
  });

  it("does not scale an extraction plant without deposit headroom", () => {
    renderDialog(vi.fn(), plants, "extraction");
    expect(
      (screen.getByRole("button", { name: "Match demand" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(
      screen.getByText(/Automatic sizing can't check how much of the resource is left/)
    ).toBeTruthy();
  });

  it("keeps a funded build disabled until the loan pledge is reviewed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            enabled: true,
            currency: "USD",
            lenders: [{ id: "bank", name: "Lender", ratePercent: 5, approvalRequired: false }],
          }),
          { status: 200 }
        )
      )
    );
    const { onSubmit } = renderDialog(vi.fn(), {
      ...plants,
      buildQuote: {
        ...plants.buildQuote,
        financing: { corporationId: "corp", currency: "USD", localPerAnchor: 1 },
      },
    });
    const submit = screen.getByRole("button", { name: /^Build 1 / }) as HTMLButtonElement;
    fireEvent.click(screen.getByLabelText(/Finance this build/));
    await screen.findByRole("option", { name: /Lender/ });
    expect(submit.disabled).toBe(true);
    expect(
      screen.getByText("Complete the loan details and pledge consent to continue.")
    ).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/I pledge this sector/));
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    expect(onSubmit.mock.lastCall?.[1]).toMatchObject({ bankId: "bank", pledgeConsent: true });
  });

  it("lets a player clear the field and type a whole number", () => {
    const { input } = renderDialog();
    expect(input.value).toBe("1");

    // The old handler clamped every keystroke to >= 1, so the field could never
    // be empty and the first digit of a typed number was swallowed.
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "250" } });
    expect(input.value).toBe("250");
  });

  it("submits the number that was typed, in units", () => {
    const { input, onSubmit } = renderDialog();
    fireEvent.change(input, { target: { value: "250" } });
    fireEvent.click(screen.getByRole("button", { name: /^Build 250 /i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // One facility is many units of capacity, so the API argument is a multiple.
    expect(onSubmit.mock.calls[0][0] % 250).toBe(0);
    expect(onSubmit.mock.calls[0][0]).toBeGreaterThan(0);
  });

  it("preserves invalid input so the player can correct it", () => {
    const { input } = renderDialog();
    fireEvent.change(input, { target: { value: "12abc3" } });
    expect(input.value).toBe("12abc3");
    expect(screen.getByRole("button", { name: /^Build 0 /i })).toHaveProperty("disabled", true);
  });

  it.each(["", "0", "-5", "1000001"])("does not replace an invalid count %j on blur", (value) => {
    const { input } = renderDialog();
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(input.value).toBe(value);
    expect(screen.getByRole("button", { name: /^Build 0 /i })).toHaveProperty("disabled", true);
    expect(screen.getByText("Build total").nextElementSibling?.textContent).toBe("n/a");
    expect(screen.queryByTestId("build-cash-after")).toBeNull();
  });

  it("submits large energy orders within MAX_BUILD_UNITS_PER_ORDER without hitting a client/server mismatch", () => {
    const energySize = plantSizeUnits("energy");
    const { input, onSubmit } = renderDialog(vi.fn(), plants, "energy");
    fireEvent.change(input, { target: { value: "50000" } });
    fireEvent.click(screen.getByRole("button", { name: /^Build 50,000 /i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(50_000 * energySize, undefined);
    expect(50_000 * energySize).toBeLessThanOrEqual(MAX_BUILD_UNITS_PER_ORDER);
  });

  it("cannot submit while the field is empty", () => {
    const { input } = renderDialog();
    fireEvent.change(input, { target: { value: "" } });
    const submit = screen.getByRole("button", { name: /^Build 0 /i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it("steps by 10 on the +10 and -10 buttons", () => {
    const { input } = renderDialog();
    fireEvent.click(screen.getByLabelText(/build 10 more/i), NO_MODS);
    expect(input.value).toBe("11");
    fireEvent.click(screen.getByLabelText(/build 10 fewer/i), NO_MODS);
    expect(input.value).toBe("1");
  });

  it("never steps below one", () => {
    const { input } = renderDialog();
    fireEvent.click(screen.getByLabelText(/build one fewer/i), NO_MODS);
    expect(input.value).toBe("1");
  });

  it("multiplies the step by 10 on shift and 100 on ctrl", () => {
    const { input } = renderDialog();
    const plusTen = screen.getByLabelText(/build 10 more/i);

    fireEvent.click(plusTen, { ...NO_MODS, shiftKey: true });
    expect(input.value).toBe("101");

    fireEvent.click(plusTen, { ...NO_MODS, ctrlKey: true });
    expect(input.value).toBe("1101");
  });

  it("treats cmd on a Mac like ctrl", () => {
    const { input } = renderDialog();
    fireEvent.click(screen.getByLabelText(/build one more/i), { ...NO_MODS, metaKey: true });
    expect(input.value).toBe("101");
  });

  it("warns that new capacity may remain vacant when the sector is understaffed", () => {
    renderDialog(vi.fn(), {
      ...plants,
      workers: 25,
      workersDesired: 100,
      labourStaffingFactor: 0.25,
    } as PlantsData);

    expect(screen.getByText(/fills 25% of its jobs/i)).toBeTruthy();
    expect(screen.getByText(/New jobs may stay vacant/i)).toBeTruthy();
  });

  it("steps from the arrow keys, with the same modifiers", () => {
    const { input } = renderDialog();
    fireEvent.keyDown(input, { key: "ArrowUp", ...NO_MODS });
    expect(input.value).toBe("2");

    fireEvent.keyDown(input, { key: "ArrowUp", ...NO_MODS, shiftKey: true });
    expect(input.value).toBe("12");

    fireEvent.keyDown(input, { key: "ArrowDown", ...NO_MODS });
    expect(input.value).toBe("11");

    fireEvent.keyDown(input, { key: "PageUp", ...NO_MODS });
    expect(input.value).toBe("21");

    fireEvent.keyDown(input, { key: "PageDown", ...NO_MODS });
    expect(input.value).toBe("11");
  });
});

function render(ui: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );
}

it("keeps the network hub dialog open while submitting after browser translation", () => {
  const onSubmit = vi.fn();
  const dialog = (submitting: boolean) => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <BuildCapacityDialog
        open
        onClose={vi.fn()}
        plants={plants}
        sectorType="telecommunications"
        sectorLabel="Telecommunications"
        submitting={submitting}
        errorMessage=""
        onSubmit={onSubmit}
      />
    </NextIntlClientProvider>
  );
  const { rerender } = renderView(dialog(false));
  const button = screen.getByRole("button", { name: "Build 1 network hub" });
  const label = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  const textNodes: Node[] = [];
  for (let text = label.nextNode(); text; text = label.nextNode()) textNodes.push(text);
  for (const text of textNodes) {
    const translated = document.createElement("font");
    translated.textContent = text.textContent;
    text.parentNode?.replaceChild(translated, text);
  }
  fireEvent.click(button);
  expect(onSubmit).toHaveBeenCalledWith(plantSizeUnits("telecommunications"), undefined);
  rerender(dialog(true));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(button.hasAttribute("disabled")).toBe(true);
});

describe("BuildCapacityDialog first income and founding price", () => {
  it("shows first income next turn and sublinear paced duration for larger orders", () => {
    const { input } = renderDialog();
    expect(screen.getByText("First opening").nextSibling?.textContent).toBe("1 turn");
    expect(screen.getByTestId("build-arrival").textContent ?? "").toContain("finishes in 3 turns");
    fireEvent.change(input, { target: { value: "3" } });
    expect(screen.getByText("First opening").nextSibling?.textContent).toBe("1 turn");
    const expectedTurns = pacedBuildTurns({
      baseTurns: 3,
      unitsOrdered: 3 * plantSizeUnits("manufacturing"),
      plantUnits: plantSizeUnits("manufacturing"),
    });
    const text = screen.getByTestId("build-arrival").textContent ?? "";
    expect(text).toContain("equal slices every turn, starting next turn");
    expect(text).toContain(`finishes in ${expectedTurns} turns`);
  });

  it("reconciles physical materials spend, policy fees, and BOM rows in the details breakdown", () => {
    const plantUnits = plantSizeUnits("energy");
    const materialPerUnitAnchor = 10;
    const perUnitAnchor = 15; // 10 material + 5 dominance/financing fee
    const bomLines = buildCapexBomPreview({
      sectorType: "energy",
      materialBudgetAnchor: materialPerUnitAnchor * plantUnits,
      eraUnitScale: 1,
    });
    renderDialog(
      vi.fn(),
      {
        ...plants,
        buildTurns: 48,
        buildQuote: {
          ...plants.buildQuote,
          unitPriceAnchor: 10,
          dominanceMultiplier: 1.5,
          liveBomMultiplier: 2.25,
          liveBomShare: 0.5,
          materialPerUnitAnchor,
          perUnitAnchor,
          perUnitChargedAnchor: perUnitAnchor,
          bomLines,
        },
      },
      "energy"
    );

    const materialTotal = materialPerUnitAnchor * plantUnits;
    const feeTotal = (perUnitAnchor - materialPerUnitAnchor) * plantUnits;
    expect(screen.getByText("Live materials price index")).toBeTruthy();
    const materialRow = screen.getByText("Physical materials spend").closest("div");
    expect(materialRow?.textContent).toContain(`$${materialTotal.toFixed(2)}`);
    const feeRow = screen.getByText("Dominance and financing fees").closest("div");
    expect(feeRow?.textContent).toContain(`$${feeTotal.toFixed(2)}`);
    expect(screen.getByText("Capital-goods bill of materials")).toBeTruthy();
    expect(bomLines.reduce((sum, line) => sum + materialTotal * line.weight, 0)).toBeCloseTo(
      materialTotal,
      6
    );
  });

  it("notes that only the first facility in a market is discounted", () => {
    renderDialog(vi.fn(), {
      ...plants,
      buildQuote: { ...plants.buildQuote, foundingMultiplier: 0.1 },
    });
    expect(screen.getByTestId("founding-note").textContent).toContain("90% off");
  });

  it("hides the founding note when there is no discount", () => {
    renderDialog();
    expect(screen.queryByTestId("founding-note")).toBeNull();
  });
});

it("does not promise seller sales when unfilled regional demand exists alongside zero seller sales", () => {
  const size = plantSizeUnits("real_estate");
  renderDialog(
    vi.fn(),
    {
      ...plants,
      capacityUnits: 485,
      measuredDemandGapUnits: 0,
      buildDemand: [
        {
          commodity: "real_estate_services",
          scope: "regional",
          funded: 354,
          delivered: 0,
          unmet: 354,
          capacityUnits: size * 32,
        },
      ],
    },
    "real_estate"
  );
  const headline = screen.getByTestId("build-market-headline").textContent ?? "";
  expect(headline).toContain("32 more");
  expect(headline).toContain("if offers meet buyers' price limits");
  expect(headline).not.toContain("would sell their whole output");
  expect(screen.getByTestId("build-market-readout").textContent).toContain(
    "Actual sales still depend on price and delivery eligibility"
  );
});
