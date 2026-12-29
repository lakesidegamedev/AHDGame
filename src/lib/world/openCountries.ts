/** Which countries players may join, chosen each time a world is started. */
import { COUNTRY_CONFIGS, COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { canOpenCountryToPlayers } from "@/lib/world/countryReadinessContract";
import { isShippingPreset, tierFor, type CountryEraTier } from "@/lib/world/eraRoster";
import { isRpActiveCountry, isRpMode, type RegionMode } from "@/lib/world/rp/rpModeManifest";

export interface OpenableCountry {
  id: CountryId;
  name: string;
  /** Open when the world is started without a list. */
  openByDefault: boolean;
  /** Why it cannot open yet, or null when it can. */
  blocked: string | null;
}

/** The tier a country starts in, once the world's own list of open countries is applied. */
export function startingTier(
  base: CountryEraTier,
  countryId: CountryId,
  openCountries: readonly CountryId[] | undefined
): CountryEraTier {
  if (!openCountries) return base;
  if (openCountries.includes(countryId)) return "player";
  return base === "player" ? "econ" : base;
}

/** Every country the era runs in full, and whether it is finished enough to open. */
export function openableCountries(
  preset: string,
  regionMode: RegionMode = "full"
): OpenableCountry[] {
  if (!isShippingPreset(preset)) return [];
  const rp = isRpMode(regionMode) && preset === "2027-default";
  return COUNTRY_ORDER.flatMap((id) => {
    const name = COUNTRY_CONFIGS[id].name;
    if (rp) return isRpActiveCountry(id) ? [{ id, name, openByDefault: true, blocked: null }] : [];
    const tier = tierFor(preset, id);
    if (tier !== "player" && tier !== "econ") return [];
    const { ok, report } = canOpenCountryToPlayers(id, preset);
    const missing = report.hardBlockers.map((blocker) => blocker.capabilityId).join(", ");
    return [
      {
        id,
        name,
        openByDefault: tier === "player",
        blocked: ok ? null : `Not finished for this era: ${missing}`,
      },
    ];
  });
}

/** Checks a requested list before anything is torn down. Throws in plain words. */
export function resolveOpenCountries(
  preset: string,
  regionMode: RegionMode,
  requested: readonly string[] | undefined
): CountryId[] | undefined {
  if (!requested) return undefined;
  const available = openableCountries(preset, regionMode);
  const open = [...new Set(requested.map((id) => id.trim().toUpperCase()))].map((id) => {
    const country = available.find((candidate) => candidate.id === id);
    if (!country) throw new Error(`${id} cannot be opened: this world does not run it in full.`);
    if (country.blocked) throw new Error(`${country.name} cannot be opened. ${country.blocked}`);
    return country.id;
  });
  if (open.length === 0) throw new Error("Choose at least one country for players to join.");
  return open;
}
