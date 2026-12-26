/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SolvencyRunwayStrip } from "./SolvencyRunwayStrip";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

describe("SolvencyRunwayStrip", () => {
  it("renders Healthy, Watch, and Cure Countdown counts and alerted bank rows", () => {
    render(
      <SolvencyRunwayStrip
        banks={[
          {
            corporationId: "b1",
            name: "First Sound Bank",
            currency: "USD",
            href: "/corporation/1?tab=bank",
            solvencyRunway: {
              status: "healthy",
              liquidityBuffer: 500_000,
              liquidityDrainPerTurn: 0,
              liquidityRunwayTurns: null,
              capitalBuffer: 400_000,
              capitalBurnPerTurn: 0,
              capitalRunwayTurns: null,
              cureTurnsRemaining: null,
              minRunwayTurns: null,
              summary: "Healthy capital and liquidity buffers",
            },
          },
          {
            corporationId: "b2",
            name: "Midwest Trust",
            currency: "USD",
            href: "/corporation/2?tab=bank",
            solvencyRunway: {
              status: "watch",
              liquidityBuffer: 120_000,
              liquidityDrainPerTurn: 15_000,
              liquidityRunwayTurns: 8,
              capitalBuffer: 180_000,
              capitalBurnPerTurn: 10_000,
              capitalRunwayTurns: 18,
              cureTurnsRemaining: null,
              minRunwayTurns: 8,
              summary: "Watch: ~8t liquidity runway at current drain",
            },
          },
          {
            corporationId: "b3",
            name: "Distressed Savings",
            currency: "USD",
            href: "/corporation/3?tab=bank",
            solvencyRunway: {
              status: "cure_countdown",
              liquidityBuffer: 90_000,
              liquidityDrainPerTurn: 20_000,
              liquidityRunwayTurns: 4,
              capitalBuffer: -25_000,
              capitalBurnPerTurn: 8_000,
              capitalRunwayTurns: 0,
              cureTurnsRemaining: 6,
              minRunwayTurns: 0,
              summary: "Insolvency cure countdown: 6t left to recapitalize",
            },
          },
        ]}
      />
    );

    expect(screen.getByText("1 Healthy")).toBeTruthy();
    expect(screen.getByText("1 Watch")).toBeTruthy();
    expect(screen.getByText("1 Cure countdown")).toBeTruthy();
    expect(screen.getByText("Distressed Savings")).toBeTruthy();
    expect(screen.getByText("Midwest Trust")).toBeTruthy();
    expect(screen.getByText("Insolvency cure countdown: 6t left to recapitalize")).toBeTruthy();
    expect(screen.getByText("Watch: ~8t liquidity runway at current drain")).toBeTruthy();
  });
});
