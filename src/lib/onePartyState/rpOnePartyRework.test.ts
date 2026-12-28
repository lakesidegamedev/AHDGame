import { describe, expect, it } from "vitest";
import {
  FACTION_CHALLENGE_CONFIDENCE_THRESHOLD,
  buildConfidenceDriverBreakdown,
  buildLegitimacyDriverBreakdown,
  canTriggerFactionLeadershipChallenge,
  onePartyLeadershipCycleTurns,
  previewReformAction,
  reformCooldownTurns,
} from "./rules/rpOnePartyRules";
import {
  buildSoeTreasurySummary,
  previewMandateSwitch,
} from "@/lib/nationalization/rules/soeStatusSummary";

describe("One-Party State RP rework rules", () => {
  it("scales reform cooldowns for RP and full modes with a floor of 6", () => {
    expect(reformCooldownTurns(168, "rp")).toBe(36);
    expect(reformCooldownTurns(168, "full")).toBe(72);
    expect(reformCooldownTurns(240, "rp")).toBe(51);
    expect(reformCooldownTurns(240, "full")).toBe(103);
    expect(reformCooldownTurns(5, "rp")).toBe(6);
    expect(reformCooldownTurns(0, "rp")).toBe(0);
  });

  it("scales leadership cycles in RP mode and preserves full mode", () => {
    expect(onePartyLeadershipCycleTurns(240, "rp")).toBe(96);
    expect(onePartyLeadershipCycleTurns(240, "full")).toBe(240);
  });

  it("reconciles confidence driver rows to the exact totalDeltaPerTurn", () => {
    const breakdown = buildConfidenceDriverBreakdown({
      policyDelta: 1,
      purgeDelta: -2,
      popularBleedDelta: -0.25,
      reformNetDelta: -3,
      otherDrivers: [{ label: "Stability dividend", delta: 0.5, detail: "Calm quarter." }],
    });

    const sum = Math.round(breakdown.drivers.reduce((acc, row) => acc + row.delta, 0) * 100) / 100;
    expect(sum).toBe(breakdown.totalDeltaPerTurn);
    expect(breakdown.totalDeltaPerTurn).toBe(-3.75);
  });

  it("reconciles legitimacy driver rows to the exact totalDeltaPerTurn", () => {
    const breakdown = buildLegitimacyDriverBreakdown({
      economyDelta: 0.22,
      policyPopularityDelta: 0.15,
      repressionDelta: -0.3,
      internalRepressionDelta: -0.25,
      electionShockDelta: 0,
      intraPartyBleedDelta: -0.05,
      reformBoostDelta: 0.2,
      naturalRecoveryDelta: 0.1,
    });

    const sum = Math.round(breakdown.drivers.reduce((acc, row) => acc + row.delta, 0) * 100) / 100;
    expect(sum).toBe(breakdown.totalDeltaPerTurn);
    expect(breakdown.totalDeltaPerTurn).toBe(0.07);
  });

  it("enforces deterministic < 50 confidence threshold for faction leadership challenges", () => {
    expect(FACTION_CHALLENGE_CONFIDENCE_THRESHOLD).toBe(50);
    expect(canTriggerFactionLeadershipChallenge(49.9, true).allowed).toBe(true);
    expect(canTriggerFactionLeadershipChallenge(50, true).allowed).toBe(false);
    expect(canTriggerFactionLeadershipChallenge(75, true).allowed).toBe(false);
    expect(canTriggerFactionLeadershipChallenge(30, false).allowed).toBe(false);
  });

  it("previews reform costs, gains, RP vs full cooldowns, and discount accurately", () => {
    const rpNoDiscount = previewReformAction("legalizeParty", 70, 50, false, "rp");
    expect(rpNoDiscount).toEqual({
      intraPartyCost: -6,
      legitimacyGain: 8,
      cooldownTurns: 36,
      newConfidence: 64,
      newLegitimacy: 58,
    });

    const rpDiscount = previewReformAction("legalizeParty", 70, 50, true, "rp");
    expect(rpDiscount).toEqual({
      intraPartyCost: -3,
      legitimacyGain: 8,
      cooldownTurns: 36,
      newConfidence: 67,
      newLegitimacy: 58,
    });

    const fullPreview = previewReformAction("legalizeParty", 4, 96, false, "full");
    expect(fullPreview).toEqual({
      intraPartyCost: -6,
      legitimacyGain: 8,
      cooldownTurns: 72,
      newConfidence: 0,
      newLegitimacy: 100,
    });

    const amendment = previewReformAction("constitutionalAmendment", 60, 40, false, "rp");
    expect(amendment.cooldownTurns).toBe(0);
    expect(amendment.newConfidence).toBe(52);
    expect(amendment.newLegitimacy).toBe(52);
  });
});

describe("SOE reconciled summary and mandate switch preview", () => {
  it("reconciles row sums and netTreasuryImpact === remittanceTotal - treasuryBackingTotal", () => {
    const summary = buildSoeTreasurySummary([
      {
        corpId: "soe-1",
        corpName: "State Grid",
        sectorLabel: "Energy",
        operatingProfit: 1200.5,
        treasuryBacking: 100.25,
        remittance: 600.75,
        capexBudget: 300,
      },
      {
        corpId: "soe-2",
        corpName: "National Rail",
        sectorLabel: "Logistics",
        operatingProfit: -250.5,
        treasuryBacking: 400.25,
        remittance: 0,
        capexBudget: 150.5,
      },
    ]);

    expect(summary.operatingProfitTotal).toBe(950);
    expect(summary.treasuryBackingTotal).toBe(500.5);
    expect(summary.remittanceTotal).toBe(600.75);
    expect(summary.capexBudgetTotal).toBe(450.5);
    expect(summary.netTreasuryImpact).toBe(
      Math.round((summary.remittanceTotal - summary.treasuryBackingTotal) * 100) / 100
    );
    expect(summary.netTreasuryImpact).toBe(100.25);

    const rowNetSum =
      Math.round(summary.rows.reduce((sum, r) => sum + r.netTreasuryImpact, 0) * 100) / 100;
    expect(rowNetSum).toBe(summary.netTreasuryImpact);
  });

  it("previews mandate switch tradeoffs in plain English without forbidden dashes", () => {
    const toControl = previewMandateSwitch("commercial", "price_controlled");
    expect(toControl.profitMarginDeltaPp).toBe(-6);
    expect(toControl.efficiencyDeltaPp).toBe(-6);
    expect(toControl.summary).not.toContain("\u2014");
    expect(toControl.summary).not.toContain("\u2013");

    const toCommercial = previewMandateSwitch("full_public_service", "commercial");
    expect(toCommercial.profitMarginDeltaPp).toBe(10);
    expect(toCommercial.efficiencyDeltaPp).toBe(10);

    const lateral = previewMandateSwitch("price_controlled", "price_controlled");
    expect(lateral.profitMarginDeltaPp).toBe(0);
  });
});
