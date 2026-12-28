import { describe, expect, it } from "vitest";
import {
  defaultEvilKeirConfig,
  isEvilKeirActiveForCountry,
  isEvilKeirTargetedCountry,
  resolveEvilKeirConfig,
} from "./config";
import {
  cooldownTurnsForAction,
  effectiveDailyActionCap,
  evaluateAntagonistGuardrails,
} from "./guardrails";

describe("evilKeir config rules", () => {
  it("defaults safely and clamps invalid values", () => {
    expect(defaultEvilKeirConfig()).toEqual({
      enabled: false,
      mode: "off",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 6,
      nukeLockoutTurn: 48,
      autoIncludeNppGoverned: true,
    });
    expect(
      resolveEvilKeirConfig({
        enabled: true,
        mode: "invalid" as never,
        aggression: "hawkish",
        countries: ["cn" as never, "ZZ" as never, "RU", "ru" as never],
        dailyActionCap: 99,
        nukeLockoutTurn: -5,
      })
    ).toEqual({
      enabled: true,
      mode: "off",
      aggression: "hawkish",
      countries: ["CN", "RU"],
      dailyActionCap: 24,
      nukeLockoutTurn: 0,
      autoIncludeNppGoverned: true,
    });
    expect(resolveEvilKeirConfig({ autoIncludeNppGoverned: false }).autoIncludeNppGoverned).toBe(
      false
    );
  });

  it("activates only when enabled, active mode, and country matches list or override", () => {
    const active = { ...defaultEvilKeirConfig(), enabled: true, mode: "active" as const };
    const shadow = { ...defaultEvilKeirConfig(), enabled: true, mode: "shadow" as const };
    const off = { ...defaultEvilKeirConfig(), enabled: false, mode: "active" as const };

    expect(isEvilKeirActiveForCountry(active, "RU", null)).toBe(true);
    expect(isEvilKeirActiveForCountry(active, "CN", null)).toBe(true);
    expect(isEvilKeirActiveForCountry(active, "FR", null)).toBe(false);
    expect(isEvilKeirActiveForCountry(active, "FR", "evil-keir")).toBe(true);
    expect(isEvilKeirActiveForCountry(shadow, "RU", null)).toBe(false);
    expect(isEvilKeirActiveForCountry(off, "RU", null)).toBe(false);
    expect(isEvilKeirTargetedCountry(shadow, "FR", "evil-keir")).toBe(true);
  });

  it("auto-includes NPP-governed US/CA and stands down when a player leads", () => {
    const active = { ...defaultEvilKeirConfig(), enabled: true, mode: "active" as const };
    const optOut = { ...active, autoIncludeNppGoverned: false };

    // NPP-governed US and CA automatically qualify when enabled
    expect(
      isEvilKeirActiveForCountry(active, "US", null, { isNppGoverned: true, hasPlayerHead: false })
    ).toBe(true);
    expect(
      isEvilKeirActiveForCountry(active, "CA", null, { isNppGoverned: true, hasPlayerHead: false })
    ).toBe(true);
    // Opt-out disables auto-inclusion for unlisted countries
    expect(
      isEvilKeirActiveForCountry(optOut, "US", null, { isNppGoverned: true, hasPlayerHead: false })
    ).toBe(false);
    // Player-led head stands down even if country was explicitly listed or auto-included
    expect(
      isEvilKeirActiveForCountry(active, "US", null, { isNppGoverned: false, hasPlayerHead: true })
    ).toBe(false);
    expect(
      isEvilKeirActiveForCountry(active, "RU", null, { isNppGoverned: false, hasPlayerHead: true })
    ).toBe(false);
    // Non-player NPP countries continue working
    expect(
      isEvilKeirActiveForCountry(active, "RU", null, { isNppGoverned: true, hasPlayerHead: false })
    ).toBe(true);
  });
});

describe("antagonist guardrails", () => {
  it("scales action caps and cooldowns by aggression profile", () => {
    const base = { ...defaultEvilKeirConfig(), dailyActionCap: 4 };
    expect(effectiveDailyActionCap({ ...base, aggression: "cautious" })).toBe(3);
    expect(effectiveDailyActionCap({ ...base, aggression: "opportunistic" })).toBe(4);
    expect(effectiveDailyActionCap({ ...base, aggression: "hawkish" })).toBe(5);

    expect(cooldownTurnsForAction("impose_embargo", "cautious")).toBe(18);
    expect(cooldownTurnsForAction("impose_embargo", "opportunistic")).toBe(12);
    expect(cooldownTurnsForAction("impose_embargo", "hawkish")).toBe(9);
    expect(cooldownTurnsForAction("seek_peace", "opportunistic")).toBe(24);
    expect(cooldownTurnsForAction("vote_org_yes", "cautious")).toBe(0);
    expect(cooldownTurnsForAction("set_legislative_agenda", "opportunistic")).toBe(6);
    expect(cooldownTurnsForAction("set_strategic_goal", "opportunistic")).toBe(2);
    expect(cooldownTurnsForAction("send_diplomatic_note", "opportunistic")).toBe(2);
    expect(cooldownTurnsForAction("nationalize_foreign_asset", "opportunistic")).toBe(24);
    expect(cooldownTurnsForAction("nationalize_foreign_asset", "cautious")).toBe(36);
    expect(cooldownTurnsForAction("nationalize_foreign_asset", "hawkish")).toBe(18);
  });

  it("exempts active war and crisis actions from diplomacy cap saturation", () => {
    const config = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      dailyActionCap: 1,
    };
    const recent = [
      { turn: 100, actionKind: "send_diplomatic_note", acted: true, source: "evil-keir" },
    ];
    expect(
      evaluateAntagonistGuardrails({
        config,
        currentTurn: 100,
        actionKind: "send_diplomatic_note",
        recentDecisions: recent,
      }).reason
    ).toBe("daily_action_cap_reached");
    expect(
      evaluateAntagonistGuardrails({
        config,
        currentTurn: 100,
        actionKind: "crisis_lever",
        recentDecisions: recent,
      }).allowed
    ).toBe(true);
    expect(
      evaluateAntagonistGuardrails({
        config,
        currentTurn: 100,
        actionKind: "conduct_war",
        recentDecisions: recent,
        militaryReadiness: 90,
        debtToGdpRatio: 50,
        approvalRating: 70,
      }).allowed
    ).toBe(true);
  });

  it("gates foreign nationalization on aggression or active pressure", () => {
    const cautious = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      aggression: "cautious" as const,
    };
    const blocked = evaluateAntagonistGuardrails({
      config: cautious,
      currentTurn: 20,
      actionKind: "nationalize_foreign_asset",
      targetCountryId: "US",
      recentDecisions: [],
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("nationalization_requires_aggression_or_pressure");

    const pressured = evaluateAntagonistGuardrails({
      config: cautious,
      currentTurn: 20,
      actionKind: "nationalize_foreign_asset",
      targetCountryId: "US",
      recentDecisions: [],
      pressureActive: true,
    });
    expect(pressured.allowed).toBe(true);

    for (const aggression of ["opportunistic", "hawkish"] as const) {
      expect(
        evaluateAntagonistGuardrails({
          config: { ...defaultEvilKeirConfig(), enabled: true, mode: "active", aggression },
          currentTurn: 20,
          actionKind: "nationalize_foreign_asset",
          targetCountryId: "US",
          recentDecisions: [],
        }).allowed
      ).toBe(true);
    }
  });

  it("counts nationalization toward the cap and enforces its 24-turn cooldown", () => {
    const config = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      aggression: "opportunistic" as const,
      dailyActionCap: 1,
    };
    const capBlocked = evaluateAntagonistGuardrails({
      config,
      currentTurn: 30,
      actionKind: "nationalize_foreign_asset",
      targetCountryId: "US",
      recentDecisions: [
        {
          turn: 20,
          actionKind: "nationalize_foreign_asset",
          targetCountryId: "US",
          acted: true,
          source: "evil-keir",
        },
      ],
    });
    expect(capBlocked.reason).toBe("daily_action_cap_reached");

    const cooldownBlocked = evaluateAntagonistGuardrails({
      config: { ...config, dailyActionCap: 4 },
      currentTurn: 30,
      actionKind: "nationalize_foreign_asset",
      targetCountryId: "US",
      recentDecisions: [
        {
          turn: 20,
          actionKind: "nationalize_foreign_asset",
          targetCountryId: "US",
          acted: true,
          source: "evil-keir",
        },
      ],
    });
    expect(cooldownBlocked.allowed).toBe(false);
    expect(cooldownBlocked.reason).toBe("action_cooldown_active");
    expect(cooldownBlocked.cooldownRemainingTurns).toBe(14);
  });

  it("blocks actions once the rolling 24-turn cap is reached", () => {
    const config = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      dailyActionCap: 2,
    };
    const result = evaluateAntagonistGuardrails({
      config,
      currentTurn: 30,
      actionKind: "wire_communique",
      recentDecisions: [
        { turn: 10, actionKind: "endorse_country", acted: true, source: "evil-keir" },
        { turn: 28, actionKind: "condemn_country", acted: true, source: "evil-keir" },
        { turn: 2, actionKind: "impose_embargo", acted: true, source: "evil-keir" },
        { turn: 29, actionKind: "no_action", acted: false, source: "evil-keir" },
        { turn: 29, actionKind: "endorse_country", acted: true, source: "deterministic" },
      ],
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("daily_action_cap_reached");
    expect(result.usedInWindow).toBe(2);
    expect(result.remainingActionsInWindow).toBe(0);
  });

  it("enforces escalation cooldowns per action family and target", () => {
    const config = { ...defaultEvilKeirConfig(), enabled: true, mode: "active" as const };
    const blocked = evaluateAntagonistGuardrails({
      config,
      currentTurn: 20,
      actionKind: "impose_embargo",
      targetCountryId: "US",
      recentDecisions: [
        {
          turn: 15,
          actionKind: "lift_embargo",
          targetCountryId: "US",
          acted: true,
          source: "evil-keir",
        },
      ],
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("action_cooldown_active");
    expect(blocked.cooldownRemainingTurns).toBe(7);

    const differentTarget = evaluateAntagonistGuardrails({
      config,
      currentTurn: 20,
      actionKind: "impose_embargo",
      targetCountryId: "UK",
      recentDecisions: [
        {
          turn: 15,
          actionKind: "lift_embargo",
          targetCountryId: "US",
          acted: true,
          source: "evil-keir",
        },
      ],
    });
    expect(differentTarget.allowed).toBe(true);
  });

  it("locks nuclear actions before and after nukeLockoutTurn", () => {
    const config = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      nukeLockoutTurn: 48,
    };
    const early = evaluateAntagonistGuardrails({
      config,
      currentTurn: 20,
      actionKind: "nuclear_strike",
      recentDecisions: [],
    });
    expect(early.allowed).toBe(false);
    expect(early.reason).toBe("nuclear_lockout");

    const late = evaluateAntagonistGuardrails({
      config,
      currentTurn: 60,
      actionKind: "nuclear_strike",
      recentDecisions: [],
    });
    expect(late.allowed).toBe(false);
    expect(late.reason).toBe("nuclear_disallowed_by_bridge");
  });

  it("enforces aggression-scaled war thresholds", () => {
    const cautious = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      aggression: "cautious" as const,
    };
    const hawkish = { ...cautious, aggression: "hawkish" as const };

    expect(
      evaluateAntagonistGuardrails({
        config: cautious,
        currentTurn: 50,
        actionKind: "join_war",
        recentDecisions: [],
        militaryReadiness: 50,
        debtToGdpRatio: 90,
        approvalRating: 55,
      }).reason
    ).toBe("war_readiness_below_threshold");

    expect(
      evaluateAntagonistGuardrails({
        config: hawkish,
        currentTurn: 50,
        actionKind: "join_war",
        recentDecisions: [],
        militaryReadiness: 50,
        debtToGdpRatio: 90,
        approvalRating: 35,
      }).allowed
    ).toBe(true);
  });

  it("gates nationalize_foreign_asset by aggression/pressure and 24-turn cooldown", () => {
    const cautious = {
      ...defaultEvilKeirConfig(),
      enabled: true,
      mode: "active" as const,
      aggression: "cautious" as const,
    };
    const opportunistic = { ...cautious, aggression: "opportunistic" as const };

    expect(cooldownTurnsForAction("nationalize_foreign_asset", "opportunistic")).toBe(24);
    expect(
      evaluateAntagonistGuardrails({
        config: cautious,
        currentTurn: 40,
        actionKind: "nationalize_foreign_asset",
        targetCountryId: "US",
        recentDecisions: [],
        hasEmbargoOrTensionPressure: false,
      }).reason
    ).toBe("nationalization_requires_aggression_or_pressure");

    expect(
      evaluateAntagonistGuardrails({
        config: cautious,
        currentTurn: 40,
        actionKind: "nationalize_foreign_asset",
        targetCountryId: "US",
        recentDecisions: [],
        hasEmbargoOrTensionPressure: true,
      }).allowed
    ).toBe(true);

    expect(
      evaluateAntagonistGuardrails({
        config: opportunistic,
        currentTurn: 40,
        actionKind: "nationalize_foreign_asset",
        targetCountryId: "US",
        recentDecisions: [
          {
            turn: 30,
            actionKind: "nationalize_foreign_asset",
            targetCountryId: "US",
            acted: true,
            source: "evil-keir",
          },
        ],
      })
    ).toMatchObject({
      allowed: false,
      reason: "action_cooldown_active",
      cooldownRemainingTurns: 14,
    });
  });
});
