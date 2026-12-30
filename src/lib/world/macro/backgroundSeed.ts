import type { WorldEntityManifestEntry } from "@/lib/world/worldEntityManifest";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { buildMacroCountryFromSpec } from "./seedBuilder";
import type { MacroCountryState } from "./types";
import { buildBackgroundMacroSpec } from "./rules/backgroundProfile";
import { worldFigure } from "./worldFigures";

/**
 * Builds an intentionally coarse, deterministic aggregate profile. Population
 * and GDP are sourced wherever a dataset covers the country and year. The other
 * traits, and any country without a source, stay simulation estimates.
 */
export function buildBackgroundMacroCountry(
  entry: WorldEntityManifestEntry,
  presetId: string,
  now = new Date()
): MacroCountryState {
  const year = getStartingYearForPreset(presetId);
  const estimate = buildBackgroundMacroSpec(
    entry.entityId,
    entry.displayName,
    entry.economicArchetype,
    year
  );
  const figure = worldFigure(presetId, entry.entityId);
  const spec = figure
    ? {
        ...estimate,
        population: figure.population,
        annualGdpGameUnits: Math.max(1, figure.gdpMillionsUsd),
      }
    : estimate;
  return buildMacroCountryFromSpec(spec, now, {
    presetId,
    simulationTier: "background-macro",
    provenance: figure ? "sourced-scale" : "estimated-background",
  });
}
