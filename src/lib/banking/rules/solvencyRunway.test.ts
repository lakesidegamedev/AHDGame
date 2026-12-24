import { describe, expect, it } from "vitest";
import { computeBankSolvencyRunway } from "./solvencyRunway";

describe("computeBankSolvencyRunway", () => {
  it("reports healthy status when profitable with ample reserves and equity", () => {
    const runway = computeBankSolvencyRunway({
      cashReserves: 500_000,
      liquidSecurities: 100_000,
      requiredReserves: 200_000,
      bookEquity: 400_000,
      npcDeposits: 1_000_000,
      lastBankingIncome: 12_000,
      warningBand: "green",
      confidence: 0.92,
      currentTurn: 500,
    });
    expect(runway.status).toBe("healthy");
    expect(runway.liquidityRunwayTurns).toBeNull();
    expect(runway.capitalRunwayTurns).toBeNull();
    expect(runway.cureTurnsRemaining).toBeNull();
    expect(runway.minRunwayTurns).toBeNull();
  });

  it("surfaces Watch early-warning when operating burn or amber deposit flight creates short runway", () => {
    const runway = computeBankSolvencyRunway({
      cashReserves: 300_000,
      requiredReserves: 200_000,
      bookEquity: 250_000,
      npcDeposits: 500_000,
      lastBankingIncome: -20_000,
      warningBand: "amber",
      confidence: 0.55,
      currentTurn: 500,
    });
    // runFloor = 0.5 * 200_000 = 100_000 -> liquidityBuffer = 200_000
    // drain = 20_000 burn + 50_000 amber flight (10% of 500_000) = 70_000/turn -> floor(200_000/70_000) = 2 turns
    expect(runway.status).toBe("watch");
    expect(runway.liquidityBuffer).toBe(200_000);
    expect(runway.liquidityDrainPerTurn).toBe(70_000);
    expect(runway.liquidityRunwayTurns).toBe(2);
    expect(runway.capitalRunwayTurns).toBe(12);
    expect(runway.minRunwayTurns).toBe(2);
    expect(runway.summary).toContain("2t liquidity runway");
  });

  it("reports Cure Countdown with exact turns remaining during the 12-turn insolvency window", () => {
    const runway = computeBankSolvencyRunway({
      cashReserves: 250_000,
      requiredReserves: 200_000,
      bookEquity: -40_000,
      npcDeposits: 400_000,
      lastBankingIncome: -5_000,
      warningBand: "amber",
      insolventSinceTurn: 495,
      currentTurn: 500,
    });
    expect(runway.status).toBe("cure_countdown");
    expect(runway.cureTurnsRemaining).toBe(7);
    expect(runway.summary).toContain("7t left");
  });
});
