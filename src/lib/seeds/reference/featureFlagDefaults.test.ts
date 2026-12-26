import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GAME_STATE_FLAGS,
  FRESH_WORLD_FLAG_EXCLUSIONS,
  FRESH_WORLD_GAME_CONFIG_FLAGS,
  NON_GAMEPLAY_GAME_CONFIG_FIELDS,
  NON_GAMEPLAY_GAME_STATE_FIELDS,
  missingGameStateFlagDefaults,
  splitFreshWorldGameConfigFlags,
} from "./featureFlagDefaults";
import { FRESH_PLANTS_SETTINGS } from "./freshPlantsSettings";
import { gameConfig as referenceGameConfig } from "./gameConfig";
import { MARKET_MODE_ORDER } from "@/lib/market/modes";

/**
 * Top-level fields of an interface that look like flags: anything typed as a
 * boolean, plus string-union rollout modes (`...Mode`, `...Stage`, `...Level`).
 * Read from the type source so a newly added flag is caught without anyone
 * remembering to register it.
 */
function flagFieldsOf(file: string, iface: string): string[] {
  const fields: string[] = [];
  const sources =
    iface === "GameConfig"
      ? ([
          [file, iface, ["ProducerGameConfig"]],
          ["producerGameConfig.ts", "ProducerGameConfig", []],
        ] as const)
      : ([[file, iface, []]] as const);
  for (const [filename, name, bases] of sources) {
    const fullPath = path.resolve(__dirname, "../../db/types", filename);
    const source = ts.createSourceFile(
      fullPath,
      readFileSync(fullPath, "utf8"),
      ts.ScriptTarget.Latest,
      true
    );
    const declaration = source.statements.find(
      (node): node is ts.InterfaceDeclaration =>
        ts.isInterfaceDeclaration(node) && node.name.text === name
    );
    expect(declaration, "Missing interface " + name).toBeDefined();
    expect(
      declaration!.heritageClauses?.flatMap((clause) =>
        clause.types.map((base) => base.expression.getText(source))
      ) ?? [],
      "Every inherited config interface must participate in flag coverage"
    ).toEqual(bases);
    for (const member of declaration!.members) {
      if (!ts.isPropertySignature(member) || !member.type) continue;
      const fieldName = member.name.getText(source),
        type = member.type.getText(source);
      const isBoolean =
        member.type.kind === ts.SyntaxKind.BooleanKeyword ||
        (ts.isUnionTypeNode(member.type) &&
          member.type.types.some((part) => part.kind === ts.SyntaxKind.BooleanKeyword));
      const isMode =
        /(Mode|Stage|Level)$/.test(fieldName) && !/^(string|number)$/.test(type.trim());
      if (isBoolean || isMode) fields.push(fieldName);
    }
  }
  return fields;
}

const LADDER_TOPS: Record<string, string | number> = {
  producerTariffStage: 1,
  // Stage 1 is the standing floor; higher stages are live-only raises an operator sets.
  producerDemandFloorStage: 1,
  // The requirements board ships fully on for fresh worlds; there is no higher stage.
  defenceBoardStage: 1,
  outputBasis: "value_added",
  nppForeignPolicyMode: "active",
  nppForeignPolicyStage: "war",
  nppEntryViabilityMode: "enforce",
  marketSystemMode: MARKET_MODE_ORDER[MARKET_MODE_ORDER.length - 1],
};

describe("fresh-world flag policy", () => {
  it("seeds NPP autonomy at v6", () => {
    expect(Object.keys(FRESH_WORLD_FLAG_EXCLUSIONS)).toEqual([
      "usDualCandidacyEnabled",
      "electricityNetworkMode",
      "nppAutonomyLevel",
    ]);
    expect(DEFAULT_GAME_STATE_FLAGS.usDualCandidacyEnabled).toBe(false);
    expect(DEFAULT_GAME_STATE_FLAGS.nppAutonomyLevel).toBe("v6");
    expect(DEFAULT_GAME_STATE_FLAGS.nppAutonomyEnabled).toBe(true);
  });

  it("keeps fresh-world electrical enforcement behind an explicit administrator choice", () => {
    expect(referenceGameConfig.electricityNetworkMode).toBe("shadow");
    expect(FRESH_WORLD_FLAG_EXCLUSIONS.electricityNetworkMode.reason).toContain(
      "explicit administrator"
    );
  });

  it("turns every gameState gameplay flag on, at the top of every ladder", () => {
    for (const [key, value] of Object.entries(DEFAULT_GAME_STATE_FLAGS)) {
      if (key in FRESH_WORLD_FLAG_EXCLUSIONS) continue;
      // Reset-era version selectors pick a system, they are not on/off features.
      if (key.endsWith("SystemVersion")) continue;
      expect([key, value]).toEqual([key, typeof value === "boolean" ? true : LADDER_TOPS[key]]);
    }
  });

  it("turns every gameConfig gameplay flag on, at the top of every ladder", () => {
    for (const [key, value] of Object.entries(FRESH_WORLD_GAME_CONFIG_FLAGS)) {
      // New economic routing remains opt-in until integrated world qualification is reviewed.
      const expected =
        key === "electricityNetworkMode"
          ? "shadow"
          : key === "firstJoinerBecomesPartyChair" ||
              key === "groupSupplyCoordinationEnabled" ||
              key === "inflationRegimeV2Enabled" ||
              key === "consumerInflationExpectationsEnabled" ||
              key === "retailV2Enabled" ||
              key === "politicalEconomyV2Enabled" ||
              key === "sprawlSizeWeightedEnabled"
            ? false
            : typeof value === "boolean"
              ? true
              : LADDER_TOPS[key];
      expect([key, value]).toEqual([key, expected]);
    }
  });

  it("reads the flag fields from the type sources", () => {
    expect(flagFieldsOf("gameState.ts", "GameState")).toEqual(
      expect.arrayContaining(["forexEnabled", "nppAutonomyLevel", "eraSystemEnabled"])
    );
    expect(flagFieldsOf("gameConfig.ts", "GameConfig")).toEqual(
      expect.arrayContaining(["treasuryCashLedgerEnabled", "marketSystemMode", "maintenanceMode"])
    );
  });

  it("fails when a new gameState flag is neither on for fresh worlds nor recorded as non-gameplay", () => {
    const unclassified = flagFieldsOf("gameState.ts", "GameState").filter(
      (key) => !(key in DEFAULT_GAME_STATE_FLAGS) && !(key in NON_GAMEPLAY_GAME_STATE_FIELDS)
    );
    expect(unclassified).toEqual([]);
  });

  it("fails when a new gameConfig flag is neither on for fresh worlds nor recorded as non-gameplay", () => {
    const unclassified = flagFieldsOf("gameConfig.ts", "GameConfig").filter(
      (key) => !(key in FRESH_WORLD_GAME_CONFIG_FLAGS) && !(key in NON_GAMEPLAY_GAME_CONFIG_FIELDS)
    );
    expect(unclassified).toEqual([]);
  });

  it("never lists a field as both a fresh-world flag and a non-gameplay switch", () => {
    for (const key of Object.keys(DEFAULT_GAME_STATE_FLAGS)) {
      expect(NON_GAMEPLAY_GAME_STATE_FIELDS).not.toHaveProperty(key);
    }
    for (const key of Object.keys(FRESH_WORLD_GAME_CONFIG_FLAGS)) {
      expect(NON_GAMEPLAY_GAME_CONFIG_FIELDS).not.toHaveProperty(key);
    }
  });

  it("seeds value-added output growth for fresh worlds and only on insert for top-ups", () => {
    expect(FRESH_WORLD_GAME_CONFIG_FLAGS.outputBasis).toBe("value_added");
    const { settings, flags } = splitFreshWorldGameConfigFlags(referenceGameConfig);
    expect(flags).toHaveProperty("outputBasis", "value_added");
    expect(settings).not.toHaveProperty("outputBasis");
  });

  it("seeds the operational switches on for fresh worlds and only on insert for top-ups", () => {
    const switches = [
      "crisisV2StagesEnabled",
      "campaignLiveGdpBasisEnabled",
      "cyberOperationsEnabled",
    ];
    const { settings, flags } = splitFreshWorldGameConfigFlags(referenceGameConfig);
    for (const key of switches) {
      expect(FRESH_WORLD_GAME_CONFIG_FLAGS).toHaveProperty(key, true);
      expect(flags).toHaveProperty(key, true);
      expect(settings).not.toHaveProperty(key);
    }
  });

  it("is what the reference gameConfig seeds", () => {
    expect(referenceGameConfig).toMatchObject(FRESH_WORLD_GAME_CONFIG_FLAGS);
    expect(referenceGameConfig).toMatchObject(FRESH_PLANTS_SETTINGS);
    expect(referenceGameConfig.commodityFixStage).toBe(6);
    expect(referenceGameConfig.treasuryCashLedgerEnabled).toBe(true);
  });

  it("keeps the household-demand alternative from double-counting", () => {
    expect(referenceGameConfig.householdConsumptionEnabled).toBe(true);
    expect(referenceGameConfig.demographicsDemandEnabled).toBe(false);
  });

  it("routes every flag and switch key to the insert-only half of a top-up", () => {
    const { settings, flags } = splitFreshWorldGameConfigFlags(referenceGameConfig);
    expect(flags).toMatchObject(FRESH_WORLD_GAME_CONFIG_FLAGS);
    expect(flags).toHaveProperty("adminRegistrationEnabled");
    expect(settings).not.toHaveProperty("treasuryCashLedgerEnabled");
    expect(settings).toHaveProperty("startingFunds");
  });
});

describe("missingGameStateFlagDefaults", () => {
  it("returns every default for a missing or empty doc", () => {
    expect(missingGameStateFlagDefaults(null)).toEqual(DEFAULT_GAME_STATE_FLAGS);
    expect(missingGameStateFlagDefaults({})).toEqual(DEFAULT_GAME_STATE_FLAGS);
  });

  it("preserves an explicit false on an existing world", () => {
    const out = missingGameStateFlagDefaults({ autoDisastersEnabled: false });
    expect(out).not.toHaveProperty("autoDisastersEnabled");
    expect(out).toMatchObject({ forexEnabled: true, sectorTechTreesEnabled: true });
  });

  it("treats the NPP autonomy pair as one flag: legacy explicit disable wins", () => {
    const out = missingGameStateFlagDefaults({ nppAutonomyEnabled: false });
    expect(out).not.toHaveProperty("nppAutonomyLevel");
    expect(out).not.toHaveProperty("nppAutonomyEnabled");
  });

  it("does not change a configured autonomy level", () => {
    const out = missingGameStateFlagDefaults({ nppAutonomyLevel: "v2" });
    expect(out).not.toHaveProperty("nppAutonomyLevel");
    expect(out).not.toHaveProperty("nppAutonomyEnabled");
  });

  it("starts all reset-era systems on the live v1 path", () => {
    expect(missingGameStateFlagDefaults(null)).toMatchObject({
      metricsSystemVersion: "v1",
      legislationSystemVersion: "v1",
      cabinetSystemVersion: "v1",
    });
  });

  it("preserves independently selected system versions across reset", () => {
    const out = missingGameStateFlagDefaults({
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v1",
    });
    expect(out).not.toHaveProperty("metricsSystemVersion");
    expect(out).not.toHaveProperty("cabinetSystemVersion");
    expect(out).toHaveProperty("legislationSystemVersion", "v1");
  });
});

it("preserves the Discord creation requirement across resets and reference top-ups", () => {
  expect(FRESH_WORLD_GAME_CONFIG_FLAGS).not.toHaveProperty("discordLinkRequiredForCharacter");
  expect(NON_GAMEPLAY_GAME_CONFIG_FIELDS.discordLinkRequiredForCharacter).toContain(
    "survives world resets"
  );
  const halves = splitFreshWorldGameConfigFlags({ discordLinkRequiredForCharacter: true });
  expect(halves.flags).toEqual({ discordLinkRequiredForCharacter: true });
  expect(halves.settings).not.toHaveProperty("discordLinkRequiredForCharacter");
});

it("preserves the confidence freeze operator setting across resets and top-ups", () => {
  expect(FRESH_WORLD_GAME_CONFIG_FLAGS).not.toHaveProperty("governmentConfidenceEnabled");
  expect(NON_GAMEPLAY_GAME_CONFIG_FIELDS.governmentConfidenceEnabled).toContain(
    "survives world resets"
  );
  expect(splitFreshWorldGameConfigFlags({ governmentConfidenceEnabled: true })).toEqual({
    flags: { governmentConfidenceEnabled: true },
    settings: {},
  });
});

it.each([true, false])(
  "preserves party adjacency enabled=%s across resets and top-ups",
  (enabled) => {
    expect(FRESH_WORLD_GAME_CONFIG_FLAGS).not.toHaveProperty("partyAdjacencyEnabled");
    expect(NON_GAMEPLAY_GAME_CONFIG_FIELDS.partyAdjacencyEnabled).toContain("survives resets");
    expect(splitFreshWorldGameConfigFlags({ partyAdjacencyEnabled: enabled })).toEqual({
      flags: { partyAdjacencyEnabled: enabled },
      settings: {},
    });
  }
);
