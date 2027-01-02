/**
 * @vitest-environment happy-dom
 */
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  CorporateControlPanel,
  type ControlPanelCompany,
  type ControlPanelSettings,
} from "./CorporateControlPanel";
import { MARKET_TARGET_STOPS, type ControlPanelGood } from "@/lib/corporations/rules/controlPanel";

const good = (commodity: string, label: string): ControlPanelGood => ({
  commodity,
  label,
  marketUnitPrice: 100,
  paidUnitPrice: 100,
  unitCost: 70,
  offeredUnits: 1000,
  soldUnits: 800,
  bookDemandRatio: 0.9,
  stockUnits: 400,
  madeUnits: 800,
  usualPricePct: 0,
  main: true,
  sites: 1,
  inputCost: 30_000,
  outputValue: 80_000,
  ownSupplyValue: 0,
});
const saved: ControlPanelSettings = {
  pricing: {
    company: { target: 0, floor: null, tolerance: "quick", inputs: "normal" },
    byGood: {},
  },
  production: { company: { output: 0, plantsRunning: 100 }, byGood: {} },
  wage: 100,
  dividend: 5,
  marketing: 3,
  logistics: 2,
  research: 4,
  expansion: 0,
  expansionFocus: "profit",
};
const company: ControlPanelCompany = {
  revenuePerTurn: 100_000,
  incomePerTurn: 10_000,
  wageBillPerTurn: 20_000,
  wageFloors: [],
  dividendFloor: null,
  dividendWaitHours: 0,
  expansion: { saved: 0, hold: null, next: null, lastOrders: [] },
  exceptions: { pricing: 0, production: 0, wage: 0 },
  autopilot: null,
};

type Apply = (next: ControlPanelSettings) => Promise<{ ok: boolean; error?: string }>;
const goods = [good("steel", "Steel"), good("coal", "Coal")];

function panel(props: Partial<ComponentProps<typeof CorporateControlPanel>> = {}) {
  return (
    <CorporateControlPanel
      goods={goods}
      company={company}
      saved={saved}
      onApply={async () => ({ ok: true })}
      formatMoney={(n) => `$${Math.round(n)}`}
      {...props}
    />
  );
}
function show(onApply = vi.fn<Apply>(async () => ({ ok: true }))) {
  render(panel({ onApply }));
  return onApply;
}
const slide = (name: string, value: number) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value: String(value) } });

describe("CorporateControlPanel", () => {
  it("sends nothing until Apply, then sends the whole draft", async () => {
    const onApply = show();
    fireEvent.click(screen.getByText("Custom"));
    slide("Target", MARKET_TARGET_STOPS.indexOf(-10));
    slide("Tolerance for unsold stock", 0);
    expect(screen.getByText("2 changes not applied")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Apply next turn"));
    await waitFor(() => expect(screen.getByText("Saved. It takes effect next turn.")).toBeTruthy());
    expect(onApply).toHaveBeenCalledWith({
      ...saved,
      pricing: {
        company: { ...saved.pricing.company, target: -10, tolerance: "never" },
        byGood: {},
      },
    });
  });

  it("starts on automatic and goes back to it in one click", () => {
    show();
    expect(screen.queryByLabelText("Target")).toBeNull();
    fireEvent.click(screen.getByText("Custom"));
    expect(screen.queryByText("Apply next turn")).toBeNull();
    slide("Target", MARKET_TARGET_STOPS.indexOf(-10));
    slide("Tolerance for input costs", 0);
    fireEvent.click(screen.getByText("Automatic"));
    expect(screen.queryByLabelText("Target")).toBeNull();
    expect(screen.queryByText("Apply next turn")).toBeNull();
  });

  it("gives one good its own price and lets it follow the company again", () => {
    show();
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "steel" } });
    fireEvent.click(screen.getByText("Custom"));
    slide("Target", MARKET_TARGET_STOPS.indexOf(15));
    slide("Tolerance for unsold stock", 0);
    expect(screen.getByText("Has its own setting.")).toBeTruthy();
    expect(screen.getByText("2 changes not applied")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "" } });
    expect(screen.queryByLabelText("Target")).toBeNull();
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "steel" } });
    fireEvent.click(screen.getByText("Follow the company"));
    expect(screen.queryByText("Apply next turn")).toBeNull();
  });

  it("says what each end of a price slider gives", () => {
    show();
    fireEvent.click(screen.getByText("Custom"));
    expect(screen.getByText(", double the price")).toBeTruthy();
    expect(screen.queryByText("Double the market price. Few buyers.")).toBeNull();
    fireEvent.click(screen.getByLabelText("About Target"));
    expect(screen.getByText("Double the market price. Few buyers.")).toBeTruthy();
    expect(screen.getByText("Half the market price. Sells first.")).toBeTruthy();
  });

  it("sets a lowest price and how dear inputs may get", async () => {
    const onApply = show();
    fireEvent.click(screen.getByText("Custom"));
    fireEvent.change(screen.getByLabelText("Never sell for less than"), { target: { value: "0" } });
    slide("Tolerance for input costs", 0);
    fireEvent.click(screen.getByText("Apply next turn"));
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    expect(onApply.mock.calls[0][0].pricing.company).toMatchObject({ floor: 0, inputs: "strict" });
  });

  it("warns before a good your own sites need is cut back", () => {
    render(panel({ goods: [{ ...goods[1], ownSupplyValue: 5000 }] }));
    expect(screen.queryByText("Your own sites took", { exact: false })).toBeNull();
    slide("Output", 0);
    expect(
      screen.getByText("Your own sites took $5000 a turn of Coal", { exact: false })
    ).toBeTruthy();
  });

  it("explains automatic expansion and what it ordered", () => {
    const expansion = {
      saved: 400,
      hold: "saving" as const,
      next: { site: "Ohio Steel", cost: 1000 },
      lastOrders: [{ site: "Texas Coal", plants: 2, cost: 900, turn: 41 }],
    };
    render(panel({ saved: { ...saved, expansion: 5 }, company: { ...company, expansion } }));
    expect(
      screen.getByText("Saved $400 of $1000 for a plant at Ohio Steel", { exact: false })
    ).toBeTruthy();
    expect(screen.getByText("Turn 41: ordered 2 plants at Texas Coal for $900.")).toBeTruthy();
  });

  it("locks what autopilot sets, and the dividend while it may not change", () => {
    render(
      panel({
        company: {
          ...company,
          dividendWaitHours: 3,
          autopilot: { pricing: true, budgets: true, dividends: false },
        },
      })
    );
    const disabled = (name: string) => (screen.getByLabelText(name) as HTMLInputElement).disabled;
    expect(disabled("Marketing")).toBe(true);
    expect(disabled("Automatic expansion")).toBe(false);
    expect(disabled("Dividend")).toBe(true);
    expect(screen.getByText("can change again in 3 hours", { exact: false })).toBeTruthy();
  });

  it("keeps an edit when fresh figures arrive, and follows them everywhere else", () => {
    const { rerender } = render(panel());
    slide("Dividend", 9);
    rerender(panel({ saved: { ...saved, dividend: 6, wage: 110 } }));
    expect((screen.getByLabelText("Dividend") as HTMLInputElement).value).toBe("9");
    expect(screen.getByLabelText("Wages").getAttribute("aria-valuetext")).toBe(
      "10% above industry"
    );
    expect(screen.getByText("1 change not applied")).toBeTruthy();
  });

  it("leaves only company-level decisions when there are no sites to set", () => {
    render(panel({ goods: [] }));
    expect(screen.queryByLabelText("Target")).toBeNull();
    expect(screen.queryByLabelText("Wages")).toBeNull();
    expect(screen.getByLabelText("Dividend")).toBeTruthy();
  });

  it("undoes the draft and shows why a save failed", async () => {
    show(vi.fn<Apply>(async () => ({ ok: false, error: "Not the CEO" })));
    slide("Dividend", 9);
    fireEvent.click(screen.getByText("Apply next turn"));
    await waitFor(() => expect(screen.getByText("Not the CEO")).toBeTruthy());
    fireEvent.click(screen.getByText("Undo"));
    expect((screen.getByLabelText("Dividend") as HTMLInputElement).value).toBe("5");
  });
});
