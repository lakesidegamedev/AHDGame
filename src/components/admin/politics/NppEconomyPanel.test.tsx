/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NppEconomyPanel } from "./NppEconomyPanel";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [1_000_000, "$1.0M"],
  [-1_500, "-$1.5K"],
  [0, "$0"],
  [-0.001, "$0"],
  [NaN, "$\u2014"],
  [Infinity, "$\u2014"],
  [-Infinity, "$\u2014"],
])("formats total NPP funds %s", async (totalFunds, expected) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        enabled: true,
        nextProcessingTurn: 10,
        stats: {
          totalNpps: 1,
          nppsWithFunds: 1,
          totalFunds,
          totalActionPoints: 50,
          avgDonorBaseLevel: 1,
        },
      }),
    })
  );
  render(<NppEconomyPanel />);
  expect(await screen.findByText(expected)).toBeTruthy();
});
