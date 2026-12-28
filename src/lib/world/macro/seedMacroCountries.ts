import type { Db } from "mongodb";
import { getWorldEntityPresetManifest } from "@/lib/world/worldEntityManifest";
import { getAuthored1953MacroCountry } from "@/lib/world/macro/roster1953";
import { getTransitionMacroCountry } from "@/lib/world/transitions";
import { getMacroCountriesCollection } from "@/lib/db/collections/macroCountries";
import { buildBackgroundMacroCountry } from "./backgroundSeed";
import { buildBackground2027MacroCountry, isAuthoredBackground2027 } from "./background2027";
import { isRpMode, RP_DEMOTED_TO_BACKGROUND, type RegionMode } from "@/lib/world/rp/rpModeManifest";

/**
 * Collections that must remain empty for a Tier-2 macro country.
 * Used by tests and diagnostics — macro seeding never writes these.
 */
export const MACRO_FORBIDDEN_SEED_COLLECTIONS = [
  "corporations",
  "corporateSectors",
  "seats",
  "electedOfficials",
  "officeStates",
  "npps",
] as const;

/**
 * Seed sphere-macro countries for the active preset.
 * 1953-default: European + Asian/Middle Eastern + African/American
 * Tier-2 rosters; Austria remains the reference oracle. Emergent decolonization
 * targets wait for sovereignty before receiving transition-roster macros.
 *
 * Invariant: does not seed firms, corporate balance sheets, NPP corporations,
 * or player offices for macro entities. Planned economies never receive market
 * corporation documents from this path.
 */
export async function seedMacroCountries(
  db: Db,
  preset: string,
  log: (msg: string) => void = () => {},
  regionMode: RegionMode = "full"
): Promise<number> {
  const manifest = getWorldEntityPresetManifest(preset);
  const macroEntries = manifest.entries.filter(
    (entry) =>
      entry.simulationTier === "sphere-macro" || entry.simulationTier === "background-macro"
  );
  const collection = await getMacroCountriesCollection(db);
  // Aggregate state belongs to exactly one world seed; never leak a previous
  // preset's held contributions across reset/bootstrap.
  await collection.deleteMany({});
  if (macroEntries.length === 0) {
    log(`[macroCountries] no sphere-macro entities for preset ${preset}`);
    return 0;
  }

  const now = new Date();
  const docs = [];

  for (const entry of macroEntries) {
    // Emergent sphere-macro targets wait for a sovereignty transition.
    if (entry.status !== "sovereign") continue;

    if (entry.simulationTier === "background-macro") {
      // The 2027 background countries are real trading economies with
      // authored 2027 data; every other background entity keeps the estimate.
      docs.push(
        isAuthoredBackground2027(preset, entry.entityId)
          ? buildBackground2027MacroCountry(entry.entityId, now)
          : buildBackgroundMacroCountry(entry, preset, now)
      );
      continue;
    }

    if (preset !== "1953-default") {
      throw new Error(
        `Sphere-macro entity ${entry.entityId} in ${preset} has no authored seed yet; refusing fallback.`
      );
    }

    // Post-sovereignty transition targets (Ghana + roster).
    const transitionMacro = getTransitionMacroCountry(entry.entityId, 1, now);
    if (transitionMacro) {
      docs.push({ ...transitionMacro, simulationTier: "sphere-macro" as const });
      continue;
    }

    const doc = getAuthored1953MacroCountry(entry.entityId, now);
    if (doc.dataQuality.fallbackFields.length > 0) {
      throw new Error(
        `Macro seed ${entry.entityId} would inherit fallback fields: ${doc.dataQuality.fallbackFields.join(", ")}`
      );
    }
    if (doc.dataQuality.missingFields.length > 0) {
      throw new Error(
        `Macro seed ${entry.entityId} is missing fields: ${doc.dataQuality.missingFields.join(", ")}`
      );
    }

    // Planned economies must not be routed through market corporation seeders.
    if (doc.economicSystem === "planned" && entry.economicArchetype !== "planned") {
      throw new Error(
        `Macro seed ${entry.entityId} is planned but manifest archetype is ${entry.economicArchetype}.`
      );
    }

    docs.push(doc);
  }

  if (isRpMode(regionMode) && preset === "2027-default") {
    const existingIds = new Set(docs.map((d) => d.entityId));
    for (const demotedId of RP_DEMOTED_TO_BACKGROUND) {
      if (existingIds.has(demotedId)) continue;
      docs.push(buildBackground2027MacroCountry(demotedId, now));
    }
  }

  if (docs.length > 0) {
    await collection.bulkWrite(
      docs.map((doc) => ({
        replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
      })),
      { ordered: false }
    );
  }

  log(`[macroCountries] seeded ${docs.length} aggregate countries for ${preset}`);
  return docs.length;
}
