import { describe, expect, it } from "vitest";
import { isUSMidtermLeadInWindow } from "@/lib/countries/us/elections/midtermTiming";
import {
  MIDTERM_ORG_DECAY_GRACE_MULTIPLIER,
  MIDTERM_ORG_DECAY_RATE_MULTIPLIER,
  ORG_DECAY_GRACE_TURNS,
  ORG_UNIT_DECAY_RATE,
} from "@/lib/constants/partyOrg";
import { applyOrganizationDecay } from "@/lib/parties/rules/organizationBucket";
import { computeDecayDeltas } from "./regDriftDecay";
import { MIDTERM_REG_DECAY_MULTIPLIER, PASSIVE_REG_DECAY_RATE } from "./pacingConstants";

describe("US midterm org and registration decay penalties", () => {
  it("activates only during Years 1-2 leading into midterms and resets on re-election", () => {
    // 2027-default: presidential years are 2028, 2032, 2036, 2040, 2044.
    expect(isUSMidtermLeadInWindow({ currentYear: 2027, preset: "2027-default" })).toBe(false);
    expect(isUSMidtermLeadInWindow({ currentYear: 2028, preset: "2027-default" })).toBe(false);
    expect(isUSMidtermLeadInWindow({ currentYear: 2029, preset: "2027-default" })).toBe(true);
    expect(isUSMidtermLeadInWindow({ currentYear: 2030, preset: "2027-default" })).toBe(true);
    // Last two years of presidency: no midterm decay penalty.
    expect(isUSMidtermLeadInWindow({ currentYear: 2031, preset: "2027-default" })).toBe(false);
    expect(isUSMidtermLeadInWindow({ currentYear: 2032, preset: "2027-default" })).toBe(false);
    // Re-election starts the midterm lead-in penalty again in Year 1-2 of the new term.
    expect(isUSMidtermLeadInWindow({ currentYear: 2033, preset: "2027-default" })).toBe(true);
    expect(isUSMidtermLeadInWindow({ currentYear: 2034, preset: "2027-default" })).toBe(true);
    expect(isUSMidtermLeadInWindow({ currentYear: 2043, preset: "2027-default" })).toBe(false);
    expect(isUSMidtermLeadInWindow({ currentYear: 2044, preset: "2027-default" })).toBe(false);
    expect(isUSMidtermLeadInWindow({ currentYear: 2045, preset: "2027-default" })).toBe(true);
  });

  it("shortens org grace and accelerates org decay only for the sitting President's party", () => {
    const halfGraceTurn = Math.round(ORG_DECAY_GRACE_TURNS * MIDTERM_ORG_DECAY_GRACE_MULTIPLIER);
    const rows = [
      {
        id: "PA_1",
        partyId: "1",
        organization: 33.33,
        organizationUnits: 100,
        lastOrganizationBuildTurn: 0,
      },
      {
        id: "PA_2",
        partyId: "2",
        organization: 33.33,
        organizationUnits: 100,
        lastOrganizationBuildTurn: 0,
      },
    ];

    const result = applyOrganizationDecay(rows, halfGraceTurn, {
      decayPenalty: {
        partyId: "1",
        graceMultiplier: MIDTERM_ORG_DECAY_GRACE_MULTIPLIER,
        rateMultiplier: MIDTERM_ORG_DECAY_RATE_MULTIPLIER,
      },
    });

    const presRow = result.rows.find((r) => r.id === "PA_1")!;
    const oppRow = result.rows.find((r) => r.id === "PA_2")!;

    expect(presRow.organizationUnits).toBeCloseTo(
      100 * (1 - ORG_UNIT_DECAY_RATE * MIDTERM_ORG_DECAY_RATE_MULTIPLIER),
      6
    );
    // Opposition party is still inside the full 96-turn grace window.
    expect(oppRow.organizationUnits).toBe(100);
  });

  it("accelerates passive registration decay for the sitting President's party while leaving opposition at baseline", () => {
    const parties = [
      { rowId: "PA_1", partyId: "1", orgPct: 40, regPct: 40 },
      { rowId: "PA_2", partyId: "2", orgPct: 40, regPct: 40 },
    ];

    const baseline = computeDecayDeltas(parties, PASSIVE_REG_DECAY_RATE);
    const penalized = computeDecayDeltas(
      parties,
      PASSIVE_REG_DECAY_RATE,
      undefined,
      undefined,
      undefined,
      undefined,
      { partyId: "1", multiplier: MIDTERM_REG_DECAY_MULTIPLIER }
    );

    const basePres = baseline.partyDeltas.find((d) => d.partyId === "1")?.delta ?? 0;
    const penPres = penalized.partyDeltas.find((d) => d.partyId === "1")?.delta ?? 0;
    const penOpp = penalized.partyDeltas.find((d) => d.partyId === "2")?.delta ?? 0;

    // President's party loses significantly more registration than baseline, while
    // organized opposition catches part of the redistributed share.
    expect(penPres).toBeLessThan(basePres);
    expect(penOpp).toBeGreaterThan(penPres);
    expect(penOpp).toBeGreaterThan(basePres);
  });
});
