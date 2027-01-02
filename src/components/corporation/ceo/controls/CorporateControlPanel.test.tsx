/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CorporateControlPanel, type ControlPanelSettings } from "./CorporateControlPanel";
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
});
const saved: ControlPanelSettings = {
  pricing: { company: { mode: "market", target: 0, tolerance: "quick" }, byGood: {} },
  production: { company: { output: 0, plantsRunning: 100 }, byGood: {} },
  wage: 100,
  dividend: 5,
  marketing: 3,
  logistics: 2,
  research: 4,
};

function show(onApply = vi.fn(async () => ({ ok: true }) as { ok: boolean; error?: string })) {
  render(
    <CorporateControlPanel
      goods={[good("steel", "Steel"), good("coal", "Coal")]}
      company={{
        revenuePerTurn: 100_000,
        incomePerTurn: 10_000,
        wageBillPerTurn: 20_000,
        wageFloor: null,
        dividendFloor: null,
      }}
      saved={saved}
      onApply={onApply}
      formatMoney={(n) => `$${Math.round(n)}`}
    />
  );
  return onApply;
}
const slide = (name: string, value: number) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value: String(value) } });

describe("CorporateControlPanel", () => {
  it("sends nothing until Apply, then sends the whole draft", async () => {
    const onApply = show();
    slide("Target", MARKET_TARGET_STOPS.indexOf(-10));
    slide("Tolerance", 0);
    expect(screen.getByText("2 changes not applied")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Apply next turn"));
    await waitFor(() => expect(screen.getByText("Saved. It takes effect next turn.")).toBeTruthy());
    expect(onApply).toHaveBeenCalledWith({
      ...saved,
      pricing: { company: { mode: "market", target: -10, tolerance: "never" }, byGood: {} },
    });
  });

  it("gives one good its own price and lets it follow the company again", () => {
    show();
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "steel" } });
    slide("Target", MARKET_TARGET_STOPS.indexOf(15));
    slide("Tolerance", 0);
    expect(screen.getByText("Has its own setting.")).toBeTruthy();
    expect(screen.getByText("2 changes not applied")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "" } });
    expect(screen.getByLabelText("Target").getAttribute("aria-valuetext")).toBe("Market price");
    fireEvent.change(screen.getByLabelText("Good to price"), { target: { value: "steel" } });
    fireEvent.click(screen.getByText("Follow the company"));
    expect(screen.queryByText("Apply next turn")).toBeNull();
  });

  it("turns tolerance off in cost-plus, where the market never cuts the price", () => {
    show();
    fireEvent.click(screen.getByText("Cost-plus"));
    expect((screen.getByLabelText("Tolerance") as HTMLInputElement).disabled).toBe(true);
  });

  it("undoes the draft and shows why a save failed", async () => {
    show(vi.fn(async () => ({ ok: false, error: "Not the CEO" })));
    slide("Dividend", 9);
    fireEvent.click(screen.getByText("Apply next turn"));
    await waitFor(() => expect(screen.getByText("Not the CEO")).toBeTruthy());
    fireEvent.click(screen.getByText("Undo"));
    expect((screen.getByLabelText("Dividend") as HTMLInputElement).value).toBe("5");
  });
});
