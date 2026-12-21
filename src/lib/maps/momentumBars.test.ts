import { describe, expect, it } from "vitest";
import {
  clampSupportScore,
  computeMapMomentumScale,
  computeMomentumBarLayout,
  computeSignedMomentum,
  estimateMomentumClusterWidth,
  formatSignedMomentum,
  formatSupportScore,
  orderMomentumBars,
  type MomentumBarCandidate,
  type RegionMomentumBars,
} from "./momentumBars";

function cand(overrides: Partial<MomentumBarCandidate> = {}): MomentumBarCandidate {
  return {
    id: overrides.id ?? "c1",
    name: overrides.name ?? "Candidate 1",
    partyId: overrides.partyId ?? "p1",
    partyAbbr: overrides.partyAbbr ?? "DEM",
    color: overrides.color ?? "#3b82f6",
    support: overrides.support ?? 50,
    momentum: overrides.momentum ?? computeSignedMomentum(overrides.support ?? 50),
    sharePct: overrides.sharePct ?? 50,
    isYou: overrides.isYou ?? false,
  };
}

describe("momentumBars helpers", () => {
  it("computes signed momentum centered at 50 Campaign Support and clamped to [0, 100]", () => {
    expect(clampSupportScore(undefined)).toBe(50);
    expect(clampSupportScore(Number.NaN)).toBe(50);
    expect(clampSupportScore(130)).toBe(100);
    expect(clampSupportScore(-12)).toBe(0);

    expect(computeSignedMomentum(50)).toBe(0);
    expect(computeSignedMomentum(65.24)).toBe(15.2);
    expect(computeSignedMomentum(38)).toBe(-12);
    expect(computeSignedMomentum(120)).toBe(50);
    expect(computeSignedMomentum(-5)).toBe(-50);
  });

  it("formats signed momentum and support scores cleanly", () => {
    expect(formatSignedMomentum(12)).toBe("+12.0");
    expect(formatSignedMomentum(-4.36)).toBe("-4.4");
    expect(formatSignedMomentum(0)).toBe("0.0");
    expect(formatSupportScore(62)).toBe("62");
    expect(formatSupportScore(62.4)).toBe("62.4");
  });

  it("orders general candidates by partyId consistently and primary candidates by prominence", () => {
    const rep = cand({ id: "r", partyId: "2_rep", partyAbbr: "REP", momentum: 18 });
    const dem = cand({ id: "d", partyId: "1_dem", partyAbbr: "DEM", momentum: -6 });
    const ind = cand({ id: "i", partyId: "3_ind", partyAbbr: "IND", momentum: 3 });

    expect(orderMomentumBars([rep, ind, dem]).map((c) => c.id)).toEqual(["d", "r", "i"]);

    const pri = orderMomentumBars(
      [
        cand({ id: "p_low", sharePct: 18, momentum: 10 }),
        cand({ id: "p_high", sharePct: 52, momentum: -2 }),
        cand({ id: "p_you", sharePct: 15, momentum: 4, isYou: true }),
      ],
      { isPrimary: true }
    );
    expect(pri.map((c) => c.id)).toEqual(["p_you", "p_high", "p_low"]);
  });

  it("extends positive bars upward (y < 0), negative bars downward (y = 0), and keeps 0 visible", () => {
    const pos = cand({ id: "pos", support: 75, momentum: 25 });
    const neg = cand({ id: "neg", support: 35, momentum: -15 });
    const flat = cand({ id: "flat", support: 50, momentum: 0 });

    const layout = computeMomentumBarLayout([pos, neg, flat], 25, {
      maxHeight: 25,
      barWidth: 4,
      gap: 1,
      zeroNubHeight: 1.5,
    });

    expect(layout.totalWidth).toBe(14);
    expect(layout.bars[0]).toMatchObject({ direction: "up", y: -25, height: 25 });
    expect(layout.bars[1]).toMatchObject({ direction: "down", y: 0, height: 15 });
    expect(layout.bars[2]).toMatchObject({ direction: "flat", y: -0.75, height: 1.5 });
    expect(estimateMomentumClusterWidth(3, 4, 1)).toBe(14);
  });

  it("picks a map-wide momentum scale bounded between 15 and 50 in steps of 5", () => {
    const region = (m: number): RegionMomentumBars => ({
      regionId: "R",
      regionLabel: "R",
      raceId: "race",
      raceLabel: "Race",
      electionType: "senate",
      stage: "general",
      isPrimary: false,
      isNational: false,
      bars: [cand({ support: 50 + m, momentum: m })],
    });

    expect(computeMapMomentumScale([region(4)])).toBe(15);
    expect(computeMapMomentumScale([region(-22)])).toBe(25);
    expect(computeMapMomentumScale([region(50)])).toBe(50);
  });
});
