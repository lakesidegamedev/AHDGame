import { describe, expect, it } from "vitest";
import {
  allocateStimulusToWallets,
  buildStimulusCheckSchedule,
  describeStimulusChecksProvision,
  planStimulusTurnFunding,
  STIMULUS_CHECKS_COOLDOWN_TURNS,
  STIMULUS_CHECKS_MAX_COMMODITY_DEMAND_DELTA,
  STIMULUS_CHECKS_MAX_DURATION_TURNS,
  STIMULUS_CHECKS_MAX_GDP_PCT,
  STIMULUS_CHECKS_MIN_GDP_PCT,
  stimulusChecksEligibility,
  stimulusChecksIdeologyAlignment,
  stimulusCommodityDemandMultiplier,
  stimulusTrancheBookLocal,
  validateStimulusChecksInput,
} from "./rules";

describe("validateStimulusChecksInput", () => {
  it("accepts valid economy packages within 0.25% to 2.0% of GDP and 1 to 12 turns", () => {
    const res = validateStimulusChecksInput({ gdpPercent: 1.5, durationTurns: 12 }, "economy");
    expect(res).toEqual({
      ok: true,
      provision: { type: "stimulus_checks", gdpPercent: 1.5, durationTurns: 12 },
    });

    const defaults = validateStimulusChecksInput({ gdpPercent: 0.25 }, "economy");
    expect(defaults).toEqual({
      ok: true,
      provision: {
        type: "stimulus_checks",
        gdpPercent: STIMULUS_CHECKS_MIN_GDP_PCT,
        durationTurns: STIMULUS_CHECKS_MAX_DURATION_TURNS,
      },
    });
  });

  it("allows custom category only when allowCustomCategory (v2 multi-domain bill) is enabled", () => {
    expect(
      validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 6 }, "custom", false).ok
    ).toBe(false);
    expect(
      validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 6 }, "custom", true).ok
    ).toBe(true);
    expect(
      validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 6 }, "social", true).ok
    ).toBe(false);
  });

  it("rejects out-of-range GDP percentage or duration", () => {
    expect(validateStimulusChecksInput({ gdpPercent: 0.1, durationTurns: 12 }, "economy").ok).toBe(
      false
    );
    expect(
      validateStimulusChecksInput(
        { gdpPercent: STIMULUS_CHECKS_MAX_GDP_PCT + 0.01, durationTurns: 12 },
        "economy"
      ).ok
    ).toBe(false);
    expect(validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 0 }, "economy").ok).toBe(
      false
    );
    expect(validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 13 }, "economy").ok).toBe(
      false
    );
    expect(validateStimulusChecksInput({ gdpPercent: 1, durationTurns: 4.5 }, "economy").ok).toBe(
      false
    );
  });
});

describe("buildStimulusCheckSchedule and stimulusTrancheBookLocal", () => {
  it("freezes total authorization and distributes exact integer tranches summing to total", () => {
    const schedule = buildStimulusCheckSchedule({
      gdpBaseLocal: 25_000_000_000_000,
      gdpPercent: 2,
      durationTurns: 12,
      enactedTurn: 750,
    });
    expect(schedule.totalAuthorizedLocal).toBe(500_000_000_000);
    expect(schedule.startTurn).toBe(751);
    expect(schedule.endTurn).toBe(762);
    expect(schedule.cooldownUntilTurn).toBe(762 + STIMULUS_CHECKS_COOLDOWN_TURNS);

    let sum = 0;
    for (let turn = schedule.startTurn; turn <= schedule.endTurn; turn++) {
      sum += stimulusTrancheBookLocal({
        totalAuthorizedLocal: schedule.totalAuthorizedLocal,
        durationTurns: 12,
        startTurn: schedule.startTurn,
        turn,
      });
    }
    expect(sum).toBe(schedule.totalAuthorizedLocal);
    expect(
      stimulusTrancheBookLocal({
        totalAuthorizedLocal: schedule.totalAuthorizedLocal,
        durationTurns: 12,
        startTurn: schedule.startTurn,
        turn: 750,
      })
    ).toBe(0);
    expect(
      stimulusTrancheBookLocal({
        totalAuthorizedLocal: schedule.totalAuthorizedLocal,
        durationTurns: 12,
        startTurn: schedule.startTurn,
        turn: 763,
      })
    ).toBe(0);
  });
});

describe("stimulusChecksEligibility", () => {
  it("blocks while a program is active or inside its 12-turn cooldown and allows once expired", () => {
    const active = {
      status: "active" as const,
      endTurn: 762,
      cooldownUntilTurn: 774,
      disbursedTurns: 4,
      durationTurns: 12,
    };
    expect(stimulusChecksEligibility([active], 755)).toMatchObject({
      eligible: false,
      reason: "active_program",
      untilTurn: 762,
    });

    const completed = {
      status: "completed" as const,
      endTurn: 762,
      cooldownUntilTurn: 774,
      disbursedTurns: 12,
      durationTurns: 12,
    };
    expect(stimulusChecksEligibility([completed], 762)).toMatchObject({
      eligible: false,
      reason: "cooldown",
      untilTurn: 774,
    });
    expect(stimulusChecksEligibility([completed], 773)).toMatchObject({
      eligible: false,
      reason: "cooldown",
      untilTurn: 774,
    });
    expect(stimulusChecksEligibility([completed], 774)).toEqual({ eligible: true });
  });
});

describe("planStimulusTurnFunding", () => {
  it("uses Treasury cash only when cash covers the tranche (zero bonds)", () => {
    const plan = planStimulusTurnFunding({
      trancheBookLocal: 100_000,
      treasuryCashScale: 1,
      availableCashLocal: 250_000,
      poolCashPerFace: 1,
      bondUnitFaceValue: 1000,
      treasuryCashLedgerEnabled: true,
    });
    expect(plan.targetCashOutlayLocal).toBe(100_000);
    expect(plan.shortfallCashLocal).toBe(0);
    expect(plan.requiredBondFaceLocal).toBe(0);
  });

  it("issues sovereign bonds only for the cash shortfall rounded up to bond units", () => {
    const plan = planStimulusTurnFunding({
      trancheBookLocal: 100_000,
      treasuryCashScale: 1,
      availableCashLocal: 35_500,
      poolCashPerFace: 1,
      bondUnitFaceValue: 1000,
      treasuryCashLedgerEnabled: true,
    });
    expect(plan.shortfallCashLocal).toBe(64_500);
    expect(plan.requiredBondFaceLocal).toBe(65_000);
  });

  it("scales cash target and bond face consistently under fiscalScale Stage 2 and 3", () => {
    const plan = planStimulusTurnFunding({
      trancheBookLocal: 1_000_000,
      treasuryCashScale: 0.05,
      availableCashLocal: 10_000,
      poolCashPerFace: 0.05,
      bondUnitFaceValue: 1000,
      treasuryCashLedgerEnabled: true,
    });
    expect(plan.targetCashOutlayLocal).toBe(50_000);
    expect(plan.shortfallCashLocal).toBe(40_000);
    // At 0.05 cash per face unit, 1,000 face yields 50 cash -> 800 units = 800,000 face.
    expect(plan.requiredBondFaceLocal).toBe(800_000);
  });
});

describe("allocateStimulusToWallets", () => {
  it("weights household wallet credits by state population and scales by plantShare without exceeding funded cash", () => {
    const alloc = allocateStimulusToWallets({
      fundedCashLocal: 100_000,
      trancheBookLocal: 100_000,
      targetCashOutlayLocal: 100_000,
      plantShare: 0.25,
      wallets: [
        { accountId: "household:US:CA", stateId: "CA" },
        { accountId: "household:US:TX", stateId: "TX" },
      ],
      stateWeights: new Map([
        ["CA", 40],
        ["TX", 60],
      ]),
      treasuryCashLedgerEnabled: true,
    });
    expect(alloc.walletDistributedLocal).toBe(25_000);
    expect(alloc.wideEconomyBurnLocal).toBe(75_000);
    expect(alloc.walletCredits).toEqual([
      { walletId: "household:US:CA", stateId: "CA", amountLocal: 10_000 },
      { walletId: "household:US:TX", stateId: "TX", amountLocal: 15_000 },
    ]);
  });

  it("never allocates more cash to wallets than was debited from the Treasury", () => {
    const alloc = allocateStimulusToWallets({
      fundedCashLocal: 5_000,
      trancheBookLocal: 100_000,
      targetCashOutlayLocal: 5_000,
      plantShare: 0.5,
      wallets: [{ accountId: "household:US:NY", stateId: "NY" }],
      treasuryCashLedgerEnabled: true,
    });
    expect(alloc.walletDistributedLocal).toBe(5_000);
    expect(alloc.wideEconomyBurnLocal).toBe(0);
  });
});

describe("stimulusCommodityDemandMultiplier and ideology helpers", () => {
  it("produces an annualized demand multiplier capped at +20%", () => {
    // 2% GDP over 12 turns -> 1/6% per turn * 24 turns/yr = 4% annualized -> 1.04x
    const mult = stimulusCommodityDemandMultiplier({
      gdpLocal: 1_000_000,
      disbursedBookLocal: 1_000_000 * (0.02 / 12),
      turnsPerYear: 24,
    });
    expect(mult).toBeCloseTo(1.04, 6);

    // 2% GDP in 1 turn -> 48% annualized -> capped at +20% (1.20x)
    const capped = stimulusCommodityDemandMultiplier({
      gdpLocal: 1_000_000,
      disbursedBookLocal: 20_000,
      turnsPerYear: 24,
    });
    expect(capped).toBeCloseTo(1 + STIMULUS_CHECKS_MAX_COMMODITY_DEMAND_DELTA, 6);
  });

  it("scores Keynesian support on the left and fiscal-hawk opposition on the right", () => {
    expect(stimulusChecksIdeologyAlignment(-4, 2)).toBeGreaterThan(50);
    expect(stimulusChecksIdeologyAlignment(0, 1)).toBeGreaterThan(0);
    expect(stimulusChecksIdeologyAlignment(4, 2)).toBeLessThan(-30);
    expect(
      describeStimulusChecksProvision({
        type: "stimulus_checks",
        gdpPercent: 1.5,
        durationTurns: 12,
      })
    ).toBe("1.5% of GDP spread over 12 turns");
  });
});
