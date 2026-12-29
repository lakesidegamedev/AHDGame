import { describe, expect, it } from "vitest";
import {
  assertCanEnableCountryEconomyPreview,
  assertCanOpenCountryToPlayers,
  canOpenCountryToPlayers,
  EconomyPreviewBlockedError,
  evaluateCountryReadiness,
  PlayerOpenBlockedError,
  READINESS_PROFILES,
  resolveReadinessArchetypes,
  assessCountryReadiness,
  CAPABILITY_INVENTORY,
  type CapabilityEvidenceMap,
  type CapabilityId,
  type ReadinessArchetype,
} from "./countryReadinessContract";

function evidenceAllPresent(overrides: CapabilityEvidenceMap = {}): CapabilityEvidenceMap {
  const all: CapabilityEvidenceMap = {};
  const ids: CapabilityId[] = [
    "fullAutonomousTier",
    "institutionsConfigured",
    "regionsAuthored",
    "partiesAuthored",
    "economyModel",
    "budgetsAuthored",
    "electionCycle",
    "cabinet",
    "billLifecycle",
    "onePartyMood",
    "plannedEconomyControls",
    "adminDiagnostics",
    "bespokeEvents",
    "artAssets",
    "wikiMaterial",
  ];
  for (const id of ids) {
    all[id] = { present: true, evidence: `${id} ok` };
  }
  return { ...all, ...overrides };
}
import { ERA_ROSTER } from "./eraRoster";
import { RP_ACTIVE_COUNTRIES } from "./rp/rpModeManifest";

describe("resolveReadinessArchetypes", () => {
  it("maps presidential market countries to presidential + market", () => {
    expect(
      resolveReadinessArchetypes({
        governmentType: "presidential",
        economicArchetype: "market",
      })
    ).toEqual(["presidential", "market"]);
  });

  it("maps parliamentary monarchies to parliamentary + market", () => {
    expect(
      resolveReadinessArchetypes({
        governmentType: "parliamentaryMonarchy",
        economicArchetype: "market",
      })
    ).toEqual(["parliamentary", "market"]);
  });

  it("maps one-party planned countries to one-party + planned-economy", () => {
    expect(
      resolveReadinessArchetypes({
        governmentType: "onePartyState",
        economicArchetype: "planned",
      })
    ).toEqual(["one-party", "planned-economy"]);
  });

  it("treats a marketization schedule as a planned-economy signal", () => {
    // Was `disallowPrivateCorporationFounding`. That config flag was redundant
    // with MARKETIZATION_SCHEDULE and has been retired; the schedule is now the
    // single planned-economy signal, which also covers CN and the union
    // republics that never carried the flag.
    expect(
      resolveReadinessArchetypes({
        governmentType: "parliamentaryRepublic",
        economicArchetype: "market",
        hasMarketizationSchedule: true,
      })
    ).toEqual(["parliamentary", "planned-economy"]);
  });
});

describe("READINESS_PROFILES per-archetype differences", () => {
  function requiredIds(archetype: ReadinessArchetype, scope: "autonomous" | "player") {
    return READINESS_PROFILES[archetype]
      .filter((r) => r.requiredFor.includes(scope) && r.kind === "mechanical")
      .map((r) => r.capabilityId)
      .sort();
  }

  it("requires billLifecycle for parliamentary autonomy but not presidential autonomy", () => {
    expect(requiredIds("parliamentary", "autonomous")).toContain("billLifecycle");
    expect(requiredIds("presidential", "autonomous")).not.toContain("billLifecycle");
    expect(requiredIds("presidential", "player")).toContain("billLifecycle");
  });

  it("requires onePartyMood only on the one-party player profile", () => {
    expect(requiredIds("one-party", "player")).toContain("onePartyMood");
    expect(requiredIds("one-party", "autonomous")).not.toContain("onePartyMood");
    expect(requiredIds("market", "player")).not.toContain("onePartyMood");
  });

  it("requires plannedEconomyControls only on the planned-economy profile", () => {
    expect(requiredIds("planned-economy", "autonomous")).toContain("plannedEconomyControls");
    expect(requiredIds("market", "autonomous")).not.toContain("plannedEconomyControls");
    expect(requiredIds("market", "autonomous")).toContain("economyModel");
  });

  it("marks flavor capabilities as non-mechanical on every profile", () => {
    for (const archetype of Object.keys(READINESS_PROFILES) as ReadinessArchetype[]) {
      const flavor = READINESS_PROFILES[archetype].filter((r) =>
        ["bespokeEvents", "artAssets", "wikiMaterial"].includes(r.capabilityId)
      );
      expect(flavor.length).toBeGreaterThan(0);
      expect(flavor.every((r) => r.kind === "flavor")).toBe(true);
    }
  });
});

describe("evaluateCountryReadiness", () => {
  it("evaluates the active requirement level without changing legacy readiness results", () => {
    const evidence = evidenceAllPresent({
      adminDiagnostics: { present: false, evidence: "Player diagnostic gap." },
    });

    const background = evaluateCountryReadiness({
      countryId: "JP",
      presetId: "1953-default",
      archetypes: ["presidential", "market"],
      evidence,
      requirementLevel: "background",
    });
    expect(background.player).toBe("blocked");
    expect(background.requirementStatus).toBe("ready");
    expect(background.requirementTarget).toBeNull();
    expect(background.requirementBlockers).toEqual([]);
    expect(background.contentStatus).toBe("complete");

    const economyPreview = evaluateCountryReadiness({
      countryId: "JP",
      presetId: "1953-default",
      archetypes: ["presidential", "market"],
      evidence,
      requirementLevel: "economy-preview",
    });
    expect(economyPreview.requirementStatus).toBe("ready");
    expect(economyPreview.requirementTarget).toBe("autonomous");

    const playerEnabled = evaluateCountryReadiness({
      countryId: "JP",
      presetId: "1953-default",
      archetypes: ["presidential", "market"],
      evidence,
      requirementLevel: "player-enabled",
    });
    expect(playerEnabled.requirementStatus).toBe("blocked");
    expect(playerEnabled.requirementTarget).toBe("player");
    expect(playerEnabled.requirementBlockers.map((b) => b.capabilityId)).toEqual([
      "adminDiagnostics",
    ]);
  });

  it("reports autonomous safety separately from player parity", () => {
    const report = evaluateCountryReadiness({
      countryId: "JP",
      presetId: "1953-default",
      archetypes: ["parliamentary", "market"],
      evidence: evidenceAllPresent({
        // Player-only mechanical gap: cabinet missing.
        cabinet: { present: false, evidence: "No cabinet positions." },
        // Autonomous also needs cabinet for parliamentary — make billLifecycle
        // present and cabinet the only gap by using presidential+market instead.
      }),
    });

    // With parliamentary, cabinet is required for autonomous too.
    expect(report.autonomous).toBe("blocked");
    expect(report.player).toBe("blocked");
  });

  it("can be autonomous-ready while player-blocked", () => {
    const report = evaluateCountryReadiness({
      countryId: "JP",
      presetId: "1953-default",
      archetypes: ["presidential", "market"],
      evidence: evidenceAllPresent({
        adminDiagnostics: {
          present: false,
          evidence: "Admin diagnostics not registered.",
        },
        bespokeEvents: { present: false, evidence: "No events." },
      }),
    });

    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("blocked");
    expect(report.hardBlockers.map((b) => b.capabilityId)).toEqual(["adminDiagnostics"]);
    expect(report.flavorGaps.map((b) => b.capabilityId)).toContain("bespokeEvents");
  });

  it("never treats flavor gaps as hard blockers", () => {
    const report = evaluateCountryReadiness({
      countryId: "UK",
      presetId: "1953-default",
      archetypes: ["parliamentary", "market"],
      evidence: evidenceAllPresent({
        bespokeEvents: { present: false, evidence: "Missing events." },
        artAssets: { present: false, evidence: "Missing art." },
        wikiMaterial: { present: false, evidence: "Missing wiki." },
      }),
    });

    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("ready");
    expect(report.hardBlockers).toEqual([]);
    expect(report.flavorGaps.map((b) => b.capabilityId).sort()).toEqual([
      "artAssets",
      "bespokeEvents",
      "wikiMaterial",
    ]);
  });

  it("names every failed capability with its evidence in diagnostics", () => {
    const report = evaluateCountryReadiness({
      countryId: "FR",
      presetId: "1953-default",
      archetypes: ["presidential", "market"],
      evidence: evidenceAllPresent({
        cabinet: { present: false, evidence: "Cabinet roster empty." },
        billLifecycle: { present: false, evidence: "No bill phase entry." },
        artAssets: { present: false, evidence: "Placeholder art only." },
      }),
    });

    const cabinet = report.capabilities.find((c) => c.capabilityId === "cabinet");
    expect(cabinet).toMatchObject({
      status: "hard-block",
      evidence: "Cabinet roster empty.",
      label: "Cabinet positions defined",
    });
    const art = report.capabilities.find((c) => c.capabilityId === "artAssets");
    expect(art).toMatchObject({
      status: "flavor-gap",
      evidence: "Placeholder art only.",
    });
    expect(report.hardBlockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capabilityId: "cabinet",
          evidence: "Cabinet roster empty.",
        }),
        expect.objectContaining({
          capabilityId: "billLifecycle",
          evidence: "No bill phase entry.",
        }),
      ])
    );
  });

  it("is deterministic for identical inputs", () => {
    const input = {
      countryId: "JP" as const,
      presetId: "1953-default",
      archetypes: ["parliamentary", "market"] as const,
      evidence: evidenceAllPresent({
        adminDiagnostics: { present: false, evidence: "gap" },
      }),
    };
    const results = Array.from({ length: 10 }, () => evaluateCountryReadiness(input));
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
  });
});

describe("assessCountryReadiness (static probes + inventory)", () => {
  it("keeps Japan 1953 player-ready with flavor gaps tracked", () => {
    const report = assessCountryReadiness("JP", "1953-default");
    expect(report.requirementLevel).toBe("economy-preview");
    expect(report.requirementStatus).toBe("ready");
    expect(report.archetypes).toEqual(["parliamentary", "market"]);
    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("ready");
    expect(report.hardBlockers).toEqual([]);
    expect(report.flavorGaps.length).toBeGreaterThan(0);
    expect(report.contentStatus).toBe("gaps");
  });

  it("derives all three requirement levels from the era roster", () => {
    expect(assessCountryReadiness("PL", "1953-default").requirementLevel).toBe("player-enabled");
    expect(assessCountryReadiness("US", "1953-default").requirementLevel).toBe("economy-preview");
    expect(assessCountryReadiness("ES", "1953-default").requirementLevel).toBe("background");
    expect(assessCountryReadiness("ES", "1953-default").backgroundMode).toBe("npp");
    expect(assessCountryReadiness("BLR", "1953-default").backgroundMode).toBe("latent");
  });

  it("promotes Nigeria 1953 to autonomous-ready and player-ready", () => {
    const report = assessCountryReadiness("NG", "1953-default");
    expect(report.archetypes).toEqual(["presidential", "market"]);
    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("ready");
    expect(report.hardBlockers).toEqual([]);
    expect(report.flavorGaps.map((g) => g.capabilityId).sort()).toEqual([
      "artAssets",
      "bespokeEvents",
      "wikiMaterial",
    ]);
  });

  it("promotes Ukraine 1979 to autonomous-ready and player-ready", () => {
    const report = assessCountryReadiness("UKR", "1979-default");
    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("ready");
    expect(report.hardBlockers).toEqual([]);
    expect(report.flavorGaps.map((g) => g.capabilityId).sort()).toEqual([
      "artAssets",
      "bespokeEvents",
      "wikiMaterial",
    ]);
  });

  it("keeps all 20 core countries player-ready for 1979", () => {
    for (const id of RP_ACTIVE_COUNTRIES) {
      const report = assessCountryReadiness(id, "1979-default");
      expect(report.player, id).toBe("ready");
      expect(report.hardBlockers, id).toEqual([]);
    }
  });

  it("marks France, Brazil and Turkey player-ready for 1999", () => {
    for (const id of ["FR", "BR", "TR"] as const) {
      const report = assessCountryReadiness(id, "1999-default");
      expect(report.player, id).toBe("ready");
      expect(report.hardBlockers, id).toEqual([]);
    }
  });

  it("promotes Eastern bloc 1953 to autonomous-ready and player-ready (one-party planned)", () => {
    for (const id of ["PL", "CS", "HU", "RO", "BG", "YU"] as const) {
      const report = assessCountryReadiness(id, "1953-default");
      expect(report.archetypes, id).toEqual(["one-party", "planned-economy"]);
      expect(report.autonomous, id).toBe("ready");
      expect(report.player, id).toBe("ready");
      expect(report.hardBlockers, id).toEqual([]);
      expect(report.flavorGaps.map((g) => g.capabilityId).sort()).toEqual([
        "artAssets",
        "bespokeEvents",
        "wikiMaterial",
      ]);
    }
  });

  it("keeps established 1953 player countries player-ready despite flavor gaps", () => {
    for (const id of ["US", "UK", "RU", "DD"] as const) {
      const report = assessCountryReadiness(id, "1953-default");
      expect(report.player, id).toBe("ready");
      expect(report.hardBlockers, id).toEqual([]);
    }
  });

  it("applies different archetype sets for market parliamentary vs planned one-party", () => {
    expect(assessCountryReadiness("UK", "1953-default").archetypes).toEqual([
      "parliamentary",
      "market",
    ]);
    expect(assessCountryReadiness("RU", "1953-default").archetypes).toEqual([
      "one-party",
      "planned-economy",
    ]);
  });
});

describe("player-open gate", () => {
  it("rejects a country with a named hard-blocker error", () => {
    expect(() => assertCanOpenCountryToPlayers("UKR", "1953-default")).toThrow(
      PlayerOpenBlockedError
    );
    try {
      assertCanOpenCountryToPlayers("UKR", "1953-default");
    } catch (err) {
      expect(err).toBeInstanceOf(PlayerOpenBlockedError);
      const blocked = err as PlayerOpenBlockedError;
      expect(blocked.report.hardBlockers.map((b) => b.capabilityId)).toContain(
        "fullAutonomousTier"
      );
      expect(blocked.message).toMatch(/fullAutonomousTier/);
    }
  });

  it("allows established player-ready countries", () => {
    const result = canOpenCountryToPlayers("UK", "1953-default");
    expect(result.ok).toBe(true);
    expect(assertCanOpenCountryToPlayers("UK", "1953-default").player).toBe("ready");
    expect(canOpenCountryToPlayers("JP", "1953-default").ok).toBe(true);
  });

  it("allows every country the 1953 roster opens", () => {
    for (const countryId of ERA_ROSTER["1953-default"].player ?? []) {
      const result = canOpenCountryToPlayers(countryId, "1953-default");
      expect(result.report.hardBlockers, countryId).toEqual([]);
      expect(result.ok, countryId).toBe(true);
    }
  });
});

describe("economy-preview gate", () => {
  it("allows an autonomous-ready preview country", () => {
    expect(assertCanEnableCountryEconomyPreview("JP", "1953-default").autonomous).toBe("ready");
  });

  it("rejects a preview country whose manifest is not full-autonomous", () => {
    expect(() => assertCanEnableCountryEconomyPreview("BR", "2019-default")).toThrow(
      EconomyPreviewBlockedError
    );
    try {
      assertCanEnableCountryEconomyPreview("BR", "2019-default");
    } catch (err) {
      expect(err).toBeInstanceOf(EconomyPreviewBlockedError);
      expect((err as EconomyPreviewBlockedError).message).toMatch(/fullAutonomousTier/);
    }
  });
});

/**
 * The probes used to answer from a country-keyed lookup that never read the
 * preset, so 19 countries reported another era's data as their own.
 */
describe("probes read the preset, not just the country", () => {
  const rosterOf = (countryId: "RU", presetId: string) =>
    assessCountryReadiness(countryId, presetId).capabilities.find(
      (c) => c.capabilityId === "partiesAuthored"
    )!;

  it("does not credit Russia with the CPSU in a modern world", () => {
    expect(rosterOf("RU", "1979-default").evidence).toContain("CPSU");
    expect(rosterOf("RU", "2019-default").evidence).not.toContain("CPSU");
  });

  it("reports partiesAuthored for the democratic 2019 roster", () => {
    expect(rosterOf("RU", "1979-default").present).toBe(true);
    expect(rosterOf("RU", "2019-default").present).toBe(true);
  });
});

describe("capability overrides justify themselves", () => {
  it("rejects placeholder reasons", () => {
    const placeholder = /^\s*(tbd|todo|n\/?a|none|)\s*$/i;
    for (const [key, override] of Object.entries(CAPABILITY_INVENTORY)) {
      if (!override) continue;
      const text = override.present ? override.evidence : override.reason;
      expect(placeholder.test(text), `${key}: "${text}"`).toBe(false);
      expect(text.length, key).toBeGreaterThan(20);
    }
  });

  it("reports every deferred waiver as debt, with or without an issue", () => {
    // `deferred` means "not authored yet". Filing happens by hand on a public
    // repository, so an unfiled waiver is `issue: null` and still surfaces here.
    // What must never happen is a deferred gap disguised as `not-applicable`.
    const deferred = Object.entries(CAPABILITY_INVENTORY).filter(
      ([, o]) => o && !o.present && o.kind === "deferred"
    );
    expect(deferred.length).toBeGreaterThan(0);
    for (const [key, override] of deferred) {
      const issue = (override as { issue: string | null }).issue;
      expect(issue === null || /^#\d+$/.test(issue), `${key}: ${issue}`).toBe(true);
    }
  });

  it("surfaces the waiver reason in the report rather than undefined", () => {
    // The conversion layer earns its keep here: the union names the field
    // `reason`, and assigning it straight into a CapabilityEvidence would leave
    // `evidence` undefined in every report that carries a waiver.
    const jp = assessCountryReadiness("JP", "1953-default");
    const events = jp.capabilities.find((c) => c.capabilityId === "bespokeEvents")!;
    expect(events.evidence).toContain("bespoke event pack");
    expect(events.evidence).toContain("deferred, no issue filed");
  });

  it("keeps presence overrides on their original evidence field", () => {
    const us = assessCountryReadiness("US", "1953-default");
    const wiki = us.capabilities.find((c) => c.capabilityId === "wikiMaterial")!;
    expect(wiki.present).toBe(true);
    expect(wiki.evidence).toBe("US wiki material is complete.");
  });
});
