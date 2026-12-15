/** @vitest-environment happy-dom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BondOwnersSection } from "./BondOwnersSection";
import type { Holder } from "./bondTypes";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: String }),
}));

afterEach(cleanup);

const holders: Holder[] = [
  {
    type: "central_bank",
    id: "cb",
    name: "Central bank holdings",
    units: 25,
    percentage: 25,
    value: 25_000,
  },
];

describe("BondOwnersSection", () => {
  it.each([
    [50, 0],
    [55, -5],
    [45, 5],
  ])("reconciles the issue with %i units in the float", (publicFloat, unitDiscrepancy) => {
    render(
      <BondOwnersSection
        holders={holders}
        publicFloat={publicFloat}
        totalUnits={100}
        ownership={{
          unidentifiedUnits: 25,
          unidentifiedValue: 25_000,
          publicFloatValue: publicFloat * 1_000,
          unitDiscrepancy,
        }}
      />
    );
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    const sum = rows.reduce(
      (total, row) => total + Number(within(row).getAllByRole("cell")[1].textContent),
      0
    );
    expect(sum).toBe(100);
    expect(within(table).getAllByText("Unidentified holders")).toHaveLength(1);
    expect(within(table).getAllByText("25.0%")).toHaveLength(2);
    if (unitDiscrepancy === 0) {
      expect(
        within(screen.getByRole("img", { name: "Bond ownership split" })).getByText("100")
      ).toBeTruthy();
    } else {
      expect(within(table).getByText("Unit discrepancy")).toBeTruthy();
      expect(within(table).getByText(unitDiscrepancy > 0 ? "+5" : "-5")).toBeTruthy();
      expect(screen.queryByRole("img", { name: "Bond ownership split" })).toBeNull();
    }
  });
});
