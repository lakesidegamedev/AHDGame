import { describe, expect, it } from "vitest";
import { advanceEmployment } from "./employment";
import {
  SLIDING_LABOR_HEAT_MAX_ADJUSTMENT,
  econWorkerDemandScale,
  laborMarketHeatMultiplier,
  laborMarketHeatScore,
  slidingReferenceCorporateShare,
} from "./slidingLaborScale";

describe("slidingLaborScale rules", () => {
  it("scores hot and cold labor markets symmetrically within bounded heat limits", () => {
    const hot = laborMarketHeatScore({
      unemploymentRate: 1.5,
      structuralRate: 4.5,
      outputGap: 4,
      priorTightness: 1.1,
    });
    const neutral = laborMarketHeatScore({
      unemploymentRate: 4.5,
      structuralRate: 4.5,
      outputGap: 0,
      priorTightness: 0.85,
    });
    const cold = laborMarketHeatScore({
      unemploymentRate: 9.5,
      structuralRate: 4.5,
      outputGap: -4,
      priorTightness: 0.2,
    });

    expect(hot).toBeGreaterThan(0.5);
    expect(Math.abs(neutral)).toBeLessThan(1e-9);
    expect(cold).toBeLessThan(-0.5);

    const hotMult = laborMarketHeatMultiplier({
      unemploymentRate: 1.5,
      structuralRate: 4.5,
      outputGap: 4,
      priorTightness: 1.1,
    });
    const coldMult = laborMarketHeatMultiplier({
      unemploymentRate: 9.5,
      structuralRate: 4.5,
      outputGap: -4,
      priorTightness: 0.2,
    });
    expect(hotMult).toBeGreaterThan(1);
    expect(hotMult).toBeLessThanOrEqual(1 + SLIDING_LABOR_HEAT_MAX_ADJUSTMENT);
    expect(coldMult).toBeLessThan(1);
    expect(coldMult).toBeGreaterThanOrEqual(1 - SLIDING_LABOR_HEAT_MAX_ADJUSTMENT);
  });

  it("returns unchanged reference share when off and glides smoothly with econ size and market heat when on", () => {
    expect(
      slidingReferenceCorporateShare({
        prevReferenceShare: 0.01,
        observedCorporateShare: 0.07,
        econScale: 0.05,
        structuralRate: 4.5,
        unemploymentRate: 1.0,
        rebalanceShare: 0,
      })
    ).toBe(0.01);

    const hotStep = slidingReferenceCorporateShare({
      prevReferenceShare: 0.01,
      observedCorporateShare: 0.07,
      econScale: 0.05,
      structuralRate: 4.5,
      unemploymentRate: 1.0,
      outputGap: 3,
      priorTightness: 1.1,
      rebalanceShare: 1,
    });
    const coldStep = slidingReferenceCorporateShare({
      prevReferenceShare: 0.01,
      observedCorporateShare: 0.07,
      econScale: 0.05,
      structuralRate: 4.5,
      unemploymentRate: 8.5,
      outputGap: -3,
      priorTightness: 0.3,
      rebalanceShare: 1,
    });

    expect(hotStep).toBeGreaterThan(0.01);
    expect(hotStep).toBeGreaterThan(coldStep);
    expect(hotStep).toBeLessThan(0.08);
  });

  it("relieves a trapped regional unemployment floor in advanceEmployment while preserving layoff sensitivity", () => {
    // Seed a California-like state: 14M workforce, Turn-1 anchor 1%, corporate hiring grew to 7% (980k).
    let state = advanceEmployment({
      turn: 1,
      turnsPerYear: 48,
      laborForce: 14_000_000,
      unemployment: 4.5,
      corporateDemand: 140_000,
      matchingFriction: 4.5,
      workforceSkill: 50,
    });
    // Without sliding scale, jumping demand to 980k traps unemployment at the 1% floor.
    for (let t = 2; t <= 40; t++) {
      state = advanceEmployment({
        turn: t,
        turnsPerYear: 48,
        laborForce: 14_000_000,
        unemployment: state.unemployment,
        corporateDemand: 980_000,
        matchingFriction: 4.5,
        workforceSkill: 50,
        previous: state.state,
      });
    }
    expect(state.unemployment).toBeCloseTo(1, 2);

    // Enable sliding labor scale over 24 turns: background jobs smoothly step aside.
    for (let i = 1; i <= 36; i++) {
      const share = Math.min(1, i / 24);
      state = advanceEmployment({
        turn: 40 + i,
        turnsPerYear: 48,
        laborForce: 14_000_000,
        unemployment: state.unemployment,
        corporateDemand: 980_000,
        matchingFriction: 4.5,
        workforceSkill: 50,
        slidingLaborScale: { econScale: 0.01, rebalanceShare: share, priorTightness: 1.0 },
        previous: state.state,
      });
    }
    expect(state.unemployment).toBeGreaterThan(2.5);
    expect(state.unemployment).toBeLessThan(6.0);
    expect(state.state.corporateEmployed).toBeGreaterThan(950_000);

    // A sudden layoff still visibly increases unemployment.
    const preLayoffUnemp = state.unemployment;
    const afterLayoff = advanceEmployment({
      turn: 77,
      turnsPerYear: 48,
      laborForce: 14_000_000,
      unemployment: preLayoffUnemp,
      corporateDemand: 580_000,
      matchingFriction: 4.5,
      workforceSkill: 50,
      slidingLaborScale: { econScale: 0.01, rebalanceShare: 1, priorTightness: 0.6 },
      previous: state.state,
    });
    expect(afterLayoff.unemployment).toBeGreaterThan(preLayoffUnemp + 2);
  });

  it("scales corporate worker demand smoothly from 0.07% to 100% GDP without exceeding real labor force", () => {
    const usHalfYearGdp = 21_160_000_000_000;
    const usLaborForce = 165_000_000;

    expect(
      econWorkerDemandScale({
        econScale: 0.25,
        halfYearGdpAnchor: usHalfYearGdp,
        countryLaborForce: usLaborForce,
        rebalanceShare: 0,
      })
    ).toBe(1);

    const impliedWorkersAt = (econScale: number): number => {
      const scale = econWorkerDemandScale({
        econScale,
        halfYearGdpAnchor: usHalfYearGdp,
        countryLaborForce: usLaborForce,
        rebalanceShare: 1,
      });
      const grossRev = usHalfYearGdp * 1.8 * econScale;
      return (grossRev / 2_000) * scale;
    };

    const wTiny = impliedWorkersAt(0.0007);
    const w1Pct = impliedWorkersAt(0.01);
    const w5Pct = impliedWorkersAt(0.05);
    const w25Pct = impliedWorkersAt(0.25);
    const wFull = impliedWorkersAt(1.0);

    expect(w1Pct).toBeGreaterThan(wTiny);
    expect(w5Pct).toBeGreaterThan(w1Pct);
    expect(w25Pct).toBeGreaterThan(w5Pct);
    expect(wFull).toBeGreaterThan(w25Pct);
    expect(wFull).toBeCloseTo(usLaborForce, -4);
  });

  it("bounds econScale lead in capital-intensive hub states so gross revenue does not create mass unemployment", () => {
    // High gross-revenue hub (econScale = 1.0) where corporations actually employ 15% of workers.
    const hotHubStep = slidingReferenceCorporateShare({
      prevReferenceShare: 0.15,
      observedCorporateShare: 0.15,
      econScale: 1.0,
      structuralRate: 4.5,
      unemploymentRate: 1.5,
      outputGap: 4,
      priorTightness: 1.1,
      rebalanceShare: 1,
    });
    const coldHubStep = slidingReferenceCorporateShare({
      prevReferenceShare: 0.65,
      observedCorporateShare: 0.15,
      econScale: 1.0,
      structuralRate: 4.5,
      unemploymentRate: 52.5,
      outputGap: 0,
      priorTightness: 0.25,
      rebalanceShare: 1,
    });

    // Hot markets still get a small bounded hiring lead, never pulling toward 100% of workforce.
    expect(hotHubStep).toBeGreaterThan(0.15);
    expect(hotHubStep).toBeLessThan(0.17);
    // Cold over-released hub glides down toward actual corporate share rather than staying pinned high.
    expect(coldHubStep).toBeLessThan(0.6);

    // Steady hub starting at structural unemployment stays healthy over 36 turns.
    let steady = advanceEmployment({
      turn: 1,
      turnsPerYear: 48,
      laborForce: 1_800_000,
      unemployment: 4.5,
      corporateDemand: 270_000,
      matchingFriction: 4.5,
      workforceSkill: 50,
    });
    for (let t = 2; t <= 37; t++) {
      steady = advanceEmployment({
        turn: t,
        turnsPerYear: 48,
        laborForce: 1_800_000,
        unemployment: steady.unemployment,
        corporateDemand: 270_000,
        matchingFriction: 4.5,
        workforceSkill: 50,
        slidingLaborScale: { econScale: 1.0, rebalanceShare: 1, priorTightness: 0.7 },
        previous: steady.state,
      });
    }
    expect(steady.unemployment).toBeGreaterThan(3.0);
    expect(steady.unemployment).toBeLessThan(6.0);

    // Distressed hub (52% unemployment, ref share 0.65) recovers symmetrically.
    let distressed = advanceEmployment({
      turn: 1,
      turnsPerYear: 48,
      laborForce: 1_800_000,
      unemployment: 52.5,
      corporateDemand: 270_000,
      matchingFriction: 4.5,
      workforceSkill: 50,
      previous: {
        version: 1,
        lastTurn: 0,
        laborForce: 1_800_000,
        corporateEmployed: 270_000,
        backgroundEmployed: 585_000,
        backgroundDemand: 549_000,
        referenceCorporateShare: 0.65,
        corporateDemand: 270_000,
        corporateDemandKnown: true,
        structuralRate: 4.5,
        vacancies: 0,
        vacancyToUnemployment: 0,
        hires: 0,
        separations: 0,
      },
      slidingLaborScale: { econScale: 1.0, rebalanceShare: 1, priorTightness: 0.25 },
    });
    for (let t = 2; t <= 24; t++) {
      distressed = advanceEmployment({
        turn: t,
        turnsPerYear: 48,
        laborForce: 1_800_000,
        unemployment: distressed.unemployment,
        corporateDemand: 270_000,
        matchingFriction: 4.5,
        workforceSkill: 50,
        slidingLaborScale: { econScale: 1.0, rebalanceShare: 1, priorTightness: 0.3 },
        previous: distressed.state,
      });
    }
    expect(distressed.unemployment).toBeLessThan(12.0);
    expect(distressed.state.corporateEmployed).toBeGreaterThan(260_000);
    for (let t = 25; t <= 36; t++) {
      distressed = advanceEmployment({
        turn: t,
        turnsPerYear: 48,
        laborForce: 1_800_000,
        unemployment: distressed.unemployment,
        corporateDemand: 270_000,
        matchingFriction: 4.5,
        workforceSkill: 50,
        slidingLaborScale: { econScale: 1.0, rebalanceShare: 1, priorTightness: 0.6 },
        previous: distressed.state,
      });
    }
    expect(distressed.unemployment).toBeLessThan(6.0);
  });
});
