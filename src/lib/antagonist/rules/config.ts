import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type {
  EvilKeirAggression,
  EvilKeirConfig,
  EvilKeirMode,
  ExternalForeignPolicyController,
} from "@/lib/db/types/gameState";

export type { EvilKeirAggression, EvilKeirConfig, EvilKeirMode, ExternalForeignPolicyController };

export const EVIL_KEIR_MODES: readonly EvilKeirMode[] = ["off", "shadow", "active"];
export const EVIL_KEIR_AGGRESSIONS: readonly EvilKeirAggression[] = [
  "cautious",
  "opportunistic",
  "hawkish",
];

export const DEFAULT_EVIL_KEIR_COUNTRIES: readonly CountryId[] = ["CN", "RU"];

export const DEFAULT_EVIL_KEIR_CONFIG: Readonly<EvilKeirConfig> = Object.freeze({
  enabled: false,
  mode: "off",
  aggression: "opportunistic",
  countries: ["CN", "RU"] as CountryId[],
  dailyActionCap: 4,
  nukeLockoutTurn: 48,
});

export function defaultEvilKeirConfig(): EvilKeirConfig {
  return {
    enabled: DEFAULT_EVIL_KEIR_CONFIG.enabled,
    mode: DEFAULT_EVIL_KEIR_CONFIG.mode,
    aggression: DEFAULT_EVIL_KEIR_CONFIG.aggression,
    countries: [...DEFAULT_EVIL_KEIR_COUNTRIES],
    dailyActionCap: DEFAULT_EVIL_KEIR_CONFIG.dailyActionCap,
    nukeLockoutTurn: DEFAULT_EVIL_KEIR_CONFIG.nukeLockoutTurn,
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  return Math.min(max, Math.max(min, rounded));
}

function isEvilKeirMode(value: unknown): value is EvilKeirMode {
  return typeof value === "string" && EVIL_KEIR_MODES.includes(value as EvilKeirMode);
}

function isEvilKeirAggression(value: unknown): value is EvilKeirAggression {
  return typeof value === "string" && EVIL_KEIR_AGGRESSIONS.includes(value as EvilKeirAggression);
}

function normalizeCountries(value: unknown): CountryId[] {
  if (!Array.isArray(value)) return [...DEFAULT_EVIL_KEIR_COUNTRIES];
  const seen = new Set<CountryId>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const upper = item.trim().toUpperCase() as CountryId;
    if (upper in COUNTRY_CONFIGS) {
      seen.add(upper);
    }
  }
  return Array.from(seen);
}

/** Resolve partial or legacy stored Evil Keir config into a safe normalized shape. */
export function resolveEvilKeirConfig(
  raw: Partial<EvilKeirConfig> | null | undefined
): EvilKeirConfig {
  if (!raw || typeof raw !== "object") {
    return defaultEvilKeirConfig();
  }
  return {
    enabled: raw.enabled === true,
    mode: isEvilKeirMode(raw.mode) ? raw.mode : DEFAULT_EVIL_KEIR_CONFIG.mode,
    aggression: isEvilKeirAggression(raw.aggression)
      ? raw.aggression
      : DEFAULT_EVIL_KEIR_CONFIG.aggression,
    countries: normalizeCountries(raw.countries),
    dailyActionCap: clampInt(raw.dailyActionCap, 1, 24, DEFAULT_EVIL_KEIR_CONFIG.dailyActionCap),
    nukeLockoutTurn: clampInt(
      raw.nukeLockoutTurn,
      0,
      10000,
      DEFAULT_EVIL_KEIR_CONFIG.nukeLockoutTurn
    ),
  };
}

/** True when a country is assigned to Evil Keir via global list or per-country override. */
export function isEvilKeirTargetedCountry(
  config: EvilKeirConfig,
  countryId: CountryId,
  externalController?: ExternalForeignPolicyController | null
): boolean {
  return config.countries.includes(countryId) || externalController === "evil-keir";
}

/** True when Evil Keir owns active execution for this country, replacing heuristic autonomy. */
export function isEvilKeirActiveForCountry(
  config: EvilKeirConfig,
  countryId: CountryId,
  externalController?: ExternalForeignPolicyController | null
): boolean {
  return (
    config.enabled &&
    config.mode === "active" &&
    isEvilKeirTargetedCountry(config, countryId, externalController)
  );
}
