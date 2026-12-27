import { describe, expect, it } from "vitest";
import {
  applyConflictOutcome,
  evaluateConflictTransitions,
  normalizeConflictState,
} from "./engine";
import { RUSSIA_UKRAINE_DEF } from "./defs/russiaUkraine";
import { selectGlobalResponseOutcome } from "./globalResponse";
import { resolveConflictParticipants } from "./rules/participants";
import type { ConflictRole } from "./types";
import {
  RUSSIA_UKRAINE_RESOLUTIONS,
  applyRussiaUkraineResolution,
  findRussiaUkraineResolution,
  russiaUkraineOutcome,
} from "./rules/russiaUkraineOutcome";
import { advanceCampaignTurn, applyCampaignOutcome, emptyCampaignState } from "./campaign";

function stateAt(phaseKey: string, tracks: Record<string, number> = {}) {
  const phase = RUSSIA_UKRAINE_DEF.phases.find((candidate) => candidate.key === phaseKey);
  if (!phase) throw new Error(`Unknown phase: ${phaseKey}`);
  return normalizeConflictState(RUSSIA_UKRAINE_DEF, {
    defKey: RUSSIA_UKRAINE_DEF.key,
    hasOpened: true,
    openedYear: 2013,
    phaseLevel: phase.level,
    tracks,
  });
}

function outcome(id: string) {
  const found = RUSSIA_UKRAINE_DEF.phases[0].events[0].response?.outcomes.find(
    (candidate) => candidate.outcomeId === id
  );
  if (!found) throw new Error(`Unknown outcome: ${id}`);
  return found;
}

describe("Russia-Ukraine security crisis", () => {
  it("keeps sustained deterrence free of inferred combat deaths", () => {
    const state = stateAt("alignment_crisis");
    let campaign = emptyCampaignState();
    const catalog = RUSSIA_UKRAINE_DEF.phases[0].events[0].response!.outcomes;
    for (let turn = 1; turn <= 720; turn++) {
      if (turn % 24 === 1) {
        const resolved = russiaUkraineOutcome(state, outcome("deterrence_holds"), catalog, {});
        campaign = applyCampaignOutcome(campaign, {
          resolutionId: String(turn),
          outcomeId: resolved.outcomeId,
          delta: resolved.campaignDelta,
          nextStage: resolved.nextCampaignStage,
        }).state;
      }
      campaign = advanceCampaignTurn(campaign);
    }
    expect(campaign.consequences.casualties).toBe(0);
    expect(campaign.consequences.infrastructureDamage).toBe(0);
  });
  function decision(choices: Array<[ConflictRole, string]>) {
    const response = RUSSIA_UKRAINE_DEF.phases[0].events[0].response!;
    const scores: Record<string, number> = {};
    for (const [role, optionId] of choices) {
      const option = response.decisionTrees[role]!.options!.find((o) => o.optionId === optionId)!;
      for (const [axis, value] of Object.entries(option.responseScores ?? {})) {
        scores[axis] = (scores[axis] ?? 0) + value;
      }
    }
    return selectGlobalResponseOutcome(response.outcomes, response.defaultOutcomeId, scores);
  }

  it("makes proxy escalation reachable from the single government's actual choice", () => {
    expect(decision([["backer_a", "ru_proxy"]]).outcomeId).toBe("proxy_conflict");
  });

  it("makes direct intervention reachable without requiring the victim to escalate", () => {
    expect(decision([["backer_a", "ru_invade"]]).outcomeId).toBe("broad_invasion");
  });

  it("does not let bystanders negotiate neutrality over both principals' objections", () => {
    expect(
      decision([
        ["backer_a", "ru_invade"],
        ["belligerent", "uk_mobilize"],
        ["backer_b", "us_talks"],
        ["neighbor", "mediate"],
        ["bloc", "eu_guarantees"],
        ["bystander", "nonaligned"],
        ["bystander", "nonaligned"],
      ]).outcomeId
    ).not.toBe("negotiated_neutrality");
  });

  it("gives a substituted principal its own decisions", () => {
    const participants = resolveConflictParticipants(
      RUSSIA_UKRAINE_DEF,
      new Set(["RU", "PL", "US", "DE"])
    );
    expect(RUSSIA_UKRAINE_DEF.roleResolver({ countryId: "PL", ...participants })).toBe(
      "belligerent"
    );
  });

  it("requires mobilization before broad war and retains concurrent assistance", () => {
    const catalog = RUSSIA_UKRAINE_DEF.phases[0].events[0].response!.outcomes;
    const selected = decision([["backer_a", "ru_invade"]]);
    const limited = russiaUkraineOutcome(stateAt("territorial_confrontation"), selected, catalog, {
      aid: 4,
      militaryAid: 4,
      sanctions: 8,
    });
    expect(limited.outcomeId).toBe("limited_incursion");
    expect(limited.trackDeltas).toMatchObject({
      westernAid: 4,
      sanctionsPressure: 8,
      displacement: 6,
    });
    expect(limited.tradeSanction).toMatchObject({ commodity: "oil", targetRole: "backer_a" });
    const broad = russiaUkraineOutcome(stateAt("mobilization"), selected, catalog, {});
    expect(broad.outcomeId).toBe("broad_invasion");
    expect(broad.trackDeltas!.displacement).toBeGreaterThan(limited.trackDeltas!.displacement);
  });

  it("does not turn sustained proxy pressure into direct invasion without that choice", () => {
    let state = stateAt("proxy_conflict");
    for (let window = 0; window < 30; window++) {
      state = applyConflictOutcome(RUSSIA_UKRAINE_DEF, state, outcome("proxy_conflict"));
      state = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, state, 2020).state;
    }
    expect(state.phaseLevel).toBe(3);
    expect(state.tracks?.directIntervention).toBe(0);
    expect(state.tracks?.displacement).toBeGreaterThan(0);
  });

  it("preserves a completed settlement under repeated reciprocal diplomacy", () => {
    let state = stateAt("armistice_reconstruction", { settlementMomentum: 90, escalationRisk: 0 });
    state.status = "settled";
    state = applyConflictOutcome(RUSSIA_UKRAINE_DEF, state, outcome("negotiated_neutrality"));
    expect(state.status).toBe("settled");
  });

  it("adapts absent principals through explicit fallbacks", () => {
    expect(RUSSIA_UKRAINE_DEF.participantFallbacks).toMatchObject({
      UKR: ["RU", "PL", "RO"],
      RU: ["CN"],
      US: ["UK", "FR"],
    });
  });

  it("allows negotiated accommodation before territorial war", () => {
    const negotiated = applyConflictOutcome(
      RUSSIA_UKRAINE_DEF,
      stateAt("alignment_crisis", { settlementMomentum: 48, escalationRisk: 35 }),
      outcome("negotiated_neutrality")
    );
    const result = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, negotiated, 2014);
    expect(result.appliedTransitionKey).toBe("early_accommodation");
    expect(result.state.status).toBe("settled");
  });

  it("supports a durable proxy conflict without forcing broad invasion", () => {
    const proxy = applyConflictOutcome(
      RUSSIA_UKRAINE_DEF,
      stateAt("territorial_confrontation", { separatistCapacity: 22 }),
      outcome("proxy_conflict")
    );
    const result = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, proxy, 2015);
    expect(result.appliedTransitionKey).toBe("proxy_war");
    expect(result.state.phaseLevel).toBe(3);
  });

  it("lets cohesive deterrence reverse mobilization", () => {
    const deterred = applyConflictOutcome(
      RUSSIA_UKRAINE_DEF,
      stateAt("mobilization", { deterrence: 58, allianceCohesion: 52 }),
      outcome("deterrence_holds")
    );
    const result = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, deterred, 2022);
    expect(result.appliedTransitionKey).toBe("deterrence_success");
    expect(result.state.status).toBe("ceasefire");
  });

  it("makes broad invasion contingent on coercion and failed deterrence", () => {
    const invaded = applyConflictOutcome(
      RUSSIA_UKRAINE_DEF,
      stateAt("mobilization", { escalationRisk: 68, deterrence: 50 }),
      outcome("broad_invasion")
    );
    const result = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, invaded, 2022);
    expect(result.appliedTransitionKey).toBe("invasion");
    expect(result.state.tracks).toMatchObject({ displacement: 18, infrastructureDamage: 16 });
  });

  it("requires accumulated weariness and diplomacy to end a prolonged war", () => {
    const settlement = applyConflictOutcome(
      RUSSIA_UKRAINE_DEF,
      stateAt("broad_war", { settlementMomentum: 55, warWeariness: 60, escalationRisk: 50 }),
      outcome("negotiated_neutrality")
    );
    const result = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, settlement, 2026);
    expect(result.appliedTransitionKey).toBe("negotiated_settlement");
    expect(result.state.phaseLevel).toBe(6);
    expect(result.state.status).toBe("settled");
  });

  it("preserves 2013-era option IDs in phases 1 to 4 while using 2027 trees in phases 5 and 6", () => {
    for (const phaseKey of [
      "alignment_crisis",
      "territorial_confrontation",
      "proxy_conflict",
      "mobilization",
    ]) {
      const phase = RUSSIA_UKRAINE_DEF.phases.find((p) => p.key === phaseKey)!;
      const trees = phase.events[0].response!.decisionTrees;
      expect(trees.belligerent!.options!.map((o) => o.optionId)).toEqual([
        "uk_reform",
        "uk_neutral",
        "uk_mobilize",
      ]);
      expect(trees.backer_a!.options!.map((o) => o.optionId)).toEqual([
        "ru_bargain",
        "ru_proxy",
        "ru_invade",
      ]);
      expect(trees.backer_b!.options!.map((o) => o.optionId)).toEqual([
        "us_aid",
        "us_sanctions",
        "us_talks",
      ]);
      expect(trees.strategic_partner!.options!.map((o) => o.optionId)).toEqual([
        "cn_moscow_lifeline",
        "cn_beijing_settlement",
        "cn_pacific_hedge",
      ]);
    }

    const broadWar = RUSSIA_UKRAINE_DEF.phases.find((p) => p.key === "broad_war")!;
    const bwTrees = broadWar.events[0].response!.decisionTrees;
    expect(bwTrees.belligerent!.options!.map((o) => o.optionId)).toEqual([
      "uk_attrition_defense",
      "uk_deep_strikes",
      "uk_guarantee_ceasefire",
    ]);
    expect(bwTrees.backer_a!.options!.map((o) => o.optionId)).toEqual([
      "ru_attrition_mobilization",
      "ru_energy_cyber_warfare",
      "ru_ceasefire_terms",
    ]);
    expect(bwTrees.backer_b!.options!.map((o) => o.optionId)).toEqual([
      "us_aid_surge",
      "us_sanctions_tighten",
      "us_diplomatic_offramp",
    ]);
    expect(bwTrees.bloc!.options!.map((o) => o.optionId)).toEqual([
      "eu_sanctions_enforcement",
      "eu_security_guarantees",
      "eu_domestic_fatigue",
    ]);
    expect(bwTrees.strategic_partner!.options!.map((o) => o.optionId)).toEqual([
      "cn_moscow_lifeline",
      "cn_beijing_settlement",
      "cn_pacific_hedge",
    ]);

    const postwar = RUSSIA_UKRAINE_DEF.phases.find((p) => p.key === "armistice_reconstruction")!;
    const pwTrees = postwar.events[0].response!.decisionTrees;
    expect(pwTrees.belligerent!.options!.map((o) => o.optionId)).toEqual([
      "uk_rebuild_guarantees",
      "uk_ceasefire_monitoring",
      "uk_rearm_relapse",
    ]);
    expect(pwTrees.backer_a!.options!.map((o) => o.optionId)).toEqual([
      "ru_abide_sanctions_unwind",
      "ru_frozen_leverage",
      "ru_relapse_pressure",
    ]);
    expect(pwTrees.backer_b!.options!.map((o) => o.optionId)).toEqual([
      "us_enforce_guarantees",
      "us_conditional_unwind",
      "us_maintain_containment",
    ]);
    expect(pwTrees.strategic_partner!.options!.map((o) => o.optionId)).toEqual([
      "cn_reconstruction_finance",
      "cn_moscow_rearm_cushion",
      "cn_pivot_pacific",
    ]);
  });

  it("promotes China to strategic_partner when Russia is present and preserves fallback when absent", () => {
    const withRussia = resolveConflictParticipants(
      RUSSIA_UKRAINE_DEF,
      new Set(["UKR", "RU", "US", "CN", "PL", "DE", "IN"])
    );
    expect(withRussia.strategicPartners).toEqual(["CN"]);
    expect(withRussia.bystanders).not.toContain("CN");
    expect(RUSSIA_UKRAINE_DEF.roleResolver({ countryId: "CN", ...withRussia })).toBe(
      "strategic_partner"
    );
    expect(RUSSIA_UKRAINE_DEF.roleResolver({ countryId: "IN", ...withRussia })).toBe("bystander");

    const withoutRussia = resolveConflictParticipants(
      RUSSIA_UKRAINE_DEF,
      new Set(["UKR", "US", "CN", "PL", "DE"])
    );
    expect(withoutRussia.backerA).toBe("CN");
    expect(withoutRussia.strategicPartners).toBeUndefined();
    expect(RUSSIA_UKRAINE_DEF.roleResolver({ countryId: "CN", ...withoutRussia })).toBe("backer_a");
  });

  it("applies all three China strategic options deterministically in broad_war", () => {
    const broadWar = RUSSIA_UKRAINE_DEF.phases.find((p) => p.key === "broad_war")!;
    const response = broadWar.events[0].response!;
    const cnOptions = response.decisionTrees.strategic_partner!.options!;
    const state = stateAt("broad_war");
    const stalemate = response.outcomes.find((o) => o.outcomeId === "protracted_stalemate")!;

    const lifelineScores = cnOptions.find(
      (o) => o.optionId === "cn_moscow_lifeline"
    )!.responseScores!;
    const lifeline = russiaUkraineOutcome(state, stalemate, response.outcomes, {
      sanctions: 6,
      ...lifelineScores,
    });
    expect(lifeline.trackDeltas!.sanctionsPressure).toBeLessThan(6);
    expect(lifeline.trackDeltas!.coercivePressure).toBeGreaterThan(0);
    expect(lifeline.trackDeltas!.warWeariness).toBeLessThan(stalemate.trackDeltas!.warWeariness!);
    expect(lifeline.tensionDelta).toBeGreaterThan(stalemate.tensionDelta!);

    const settlementScores = cnOptions.find(
      (o) => o.optionId === "cn_beijing_settlement"
    )!.responseScores!;
    const mediation = russiaUkraineOutcome(state, stalemate, response.outcomes, settlementScores);
    expect(mediation.trackDeltas!.settlementMomentum).toBeGreaterThan(0);
    expect(mediation.trackDeltas!.escalationRisk).toBeLessThan(
      stalemate.trackDeltas!.escalationRisk!
    );

    const hedgeScores = cnOptions.find((o) => o.optionId === "cn_pacific_hedge")!.responseScores!;
    const hedge = russiaUkraineOutcome(state, stalemate, response.outcomes, {
      sanctions: 6,
      ...hedgeScores,
    });
    expect(hedge.trackDeltas!.sanctionsPressure).toBe(6);
    expect(hedge.trackDeltas!.escalationRisk).toBeLessThan(stalemate.trackDeltas!.escalationRisk!);
  });

  it("routes postwar phase 6 choices cleanly through sanctions unwind, reconstruction, and relapse", () => {
    const postwar = RUSSIA_UKRAINE_DEF.phases.find((p) => p.key === "armistice_reconstruction")!;
    const response = postwar.events[0].response!;
    const state = stateAt("armistice_reconstruction");
    const freeze = response.outcomes.find((o) => o.outcomeId === "fragile_freeze")!;

    const unwind = russiaUkraineOutcome(state, freeze, response.outcomes, {
      sanctionsUnwind: 5,
      reconstruction: 5,
    });
    expect(unwind.trackDeltas!.sanctionsPressure).toBeLessThan(0);
    expect(unwind.trackDeltas!.reconstruction).toBeGreaterThan(freeze.trackDeltas!.reconstruction!);

    const relapse = russiaUkraineOutcome(state, freeze, response.outcomes, { relapsePressure: 5 });
    expect(relapse.trackDeltas!.escalationRisk).toBeGreaterThan(
      freeze.trackDeltas!.escalationRisk!
    );
    expect(relapse.trackDeltas!.coercivePressure).toBeGreaterThan(0);
  });

  it("supports all five broad_war resolution paths with priority ordering and persistent effects", () => {
    // 1. nato_spillover outranks negotiated_settlement and does not re-fire once active.
    const spilloverState = stateAt("broad_war", {
      escalationRisk: 92,
      coercivePressure: 80,
      settlementMomentum: 80,
      warWeariness: 70,
      natoSpillover: 0,
    });
    const spilloverRes = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, spilloverState, 2027);
    expect(spilloverRes.appliedTransitionKey).toBe("nato_spillover");
    const afterSpillover = applyRussiaUkraineResolution(
      RUSSIA_UKRAINE_DEF,
      spilloverRes.state,
      findRussiaUkraineResolution(spilloverRes.appliedTransitionKey)!,
      1250
    );
    expect(afterSpillover.tracks?.natoSpillover).toBe(100);
    expect(afterSpillover.resolutionPath).toBe("nato_spillover");
    expect(afterSpillover.campaign?.stage).toBe("operations");
    expect(
      evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, afterSpillover, 2027).appliedTransitionKey
    ).not.toBe("nato_spillover");

    // 2. negotiated_settlement outranks russian_exhaustion.
    const negotiatedState = stateAt("broad_war", {
      settlementMomentum: 76,
      warWeariness: 85,
      escalationRisk: 50,
      sanctionsPressure: 75,
      westernAid: 70,
      russianEconomicStrain: 70,
    });
    const negotiatedRes = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, negotiatedState, 2028);
    expect(negotiatedRes.appliedTransitionKey).toBe("negotiated_settlement");
    const afterNegotiated = applyRussiaUkraineResolution(
      RUSSIA_UKRAINE_DEF,
      negotiatedRes.state,
      findRussiaUkraineResolution(negotiatedRes.appliedTransitionKey)!,
      1300
    );
    expect(afterNegotiated.phaseLevel).toBe(6);
    expect(afterNegotiated.status).toBe("settled");
    expect(afterNegotiated.tracks?.sanctionsPressure).toBeLessThan(75);
    expect(afterNegotiated.campaign?.stage).toBe("aftermath");

    // 3. russian_exhaustion triggers when settlementMomentum is below negotiated threshold.
    const exhaustionState = stateAt("broad_war", {
      settlementMomentum: 40,
      warWeariness: 85,
      escalationRisk: 55,
      sanctionsPressure: 75,
      westernAid: 70,
      russianEconomicStrain: 70,
      territorialControl: 50,
    });
    const exhaustionRes = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, exhaustionState, 2028);
    expect(exhaustionRes.appliedTransitionKey).toBe("russian_exhaustion");
    const afterExhaustion = applyRussiaUkraineResolution(
      RUSSIA_UKRAINE_DEF,
      exhaustionRes.state,
      findRussiaUkraineResolution(exhaustionRes.appliedTransitionKey)!,
      1310
    );
    expect(afterExhaustion.phaseLevel).toBe(6);
    expect(afterExhaustion.status).toBe("settled");
    expect(afterExhaustion.tracks?.territorialControl).toBe(68);

    // 4. coerced_partition triggers when Western aid and cohesion collapse.
    const partitionState = stateAt("broad_war", {
      westernAid: 20,
      allianceCohesion: 25,
      coercivePressure: 78,
      territorialControl: 30,
      settlementMomentum: 50,
      warWeariness: 80,
      escalationRisk: 65,
    });
    const partitionRes = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, partitionState, 2029);
    expect(partitionRes.appliedTransitionKey).toBe("coerced_partition");
    const afterPartition = applyRussiaUkraineResolution(
      RUSSIA_UKRAINE_DEF,
      partitionRes.state,
      findRussiaUkraineResolution(partitionRes.appliedTransitionKey)!,
      1320
    );
    expect(afterPartition.phaseLevel).toBe(6);
    expect(afterPartition.status).toBe("ceasefire");
    expect(afterPartition.tracks?.territorialControl).toBe(15);
    expect(afterPartition.tracks?.escalationRisk).toBe(77);
    expect(
      evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, afterPartition, 2029).appliedTransitionKey
    ).not.toBe("renewed_war");

    const highEscalationPartitionState = stateAt("broad_war", {
      westernAid: 20,
      allianceCohesion: 25,
      coercivePressure: 78,
      territorialControl: 30,
      settlementMomentum: 50,
      warWeariness: 80,
      escalationRisk: 75,
    });
    expect(
      evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, highEscalationPartitionState, 2029)
        .appliedTransitionKey
    ).not.toBe("coerced_partition");

    // 5. frozen_contact_line pauses fighting while retaining partial sanctions.
    const frozenState = stateAt("broad_war", {
      warWeariness: 78,
      settlementMomentum: 52,
      escalationRisk: 62,
      sanctionsPressure: 55,
      westernAid: 50,
      allianceCohesion: 50,
    });
    const frozenRes = evaluateConflictTransitions(RUSSIA_UKRAINE_DEF, frozenState, 2029);
    expect(frozenRes.appliedTransitionKey).toBe("frozen_contact_line");
    const afterFrozen = applyRussiaUkraineResolution(
      RUSSIA_UKRAINE_DEF,
      frozenRes.state,
      findRussiaUkraineResolution(frozenRes.appliedTransitionKey)!,
      1330
    );
    expect(afterFrozen.phaseLevel).toBe(6);
    expect(afterFrozen.status).toBe("ceasefire");
    expect(afterFrozen.tracks?.sanctionsPressure).toBe(55);
    expect(afterFrozen.campaign?.stage).toBe("settlement");
  });

  it("keeps all Russia-Ukraine player-facing strings free of em and en dashes", () => {
    const texts: string[] = [RUSSIA_UKRAINE_DEF.name];
    for (const resolution of RUSSIA_UKRAINE_RESOLUTIONS) {
      texts.push(resolution.label, resolution.wireMessage);
    }
    for (const phase of RUSSIA_UKRAINE_DEF.phases) {
      texts.push(phase.label, phase.summary);
      for (const evt of phase.events) {
        texts.push(evt.headline, evt.body);
        const response = evt.response;
        if (!response) continue;
        for (const node of Object.values(response.decisionTrees)) {
          if (!node) continue;
          texts.push(node.title, node.description);
          for (const option of node.options ?? []) {
            texts.push(option.label, option.description);
          }
        }
        for (const out of response.outcomes) {
          texts.push(out.label, out.description, out.wireMessage);
        }
      }
    }
    const offenders = texts.filter((text) => text.includes("\u2014") || text.includes("\u2013"));
    expect(offenders).toEqual([]);
  });
});
