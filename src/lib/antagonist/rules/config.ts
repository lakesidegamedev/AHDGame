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
  dailyActionCap: 6,
  nukeLockoutTurn: 48,
  autoIncludeNppGoverned: true,
});

export function defaultEvilKeirConfig(): EvilKeirConfig {
  return {
    enabled: DEFAULT_EVIL_KEIR_CONFIG.enabled,
    mode: DEFAULT_EVIL_KEIR_CONFIG.mode,
    aggression: DEFAULT_EVIL_KEIR_CONFIG.aggression,
    countries: [...DEFAULT_EVIL_KEIR_COUNTRIES],
    dailyActionCap: DEFAULT_EVIL_KEIR_CONFIG.dailyActionCap,
    nukeLockoutTurn: DEFAULT_EVIL_KEIR_CONFIG.nukeLockoutTurn,
    autoIncludeNppGoverned: DEFAULT_EVIL_KEIR_CONFIG.autoIncludeNppGoverned,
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
    autoIncludeNppGoverned: raw.autoIncludeNppGoverned !== false,
  };
}

export interface GovernmentHeadOwnership {
  pmCharacterId?: unknown | null;
  presidentCharacterId?: unknown | null;
  hosCharacterId?: unknown | null;
  pmNppId?: unknown | null;
  presidentNppId?: unknown | null;
  hosNppId?: unknown | null;
}

export interface EvilKeirTargetingOptions {
  /** True when the country's head-of-government seat is held by an NPP with no player character. */
  isNppGoverned?: boolean;
  /** True when a human player character currently holds the head-of-government seat. */
  hasPlayerHead?: boolean;
}

/** True when a human player character occupies the country's head-of-government seat. */
export function hasPlayerHeadOfGovernment(
  government: GovernmentHeadOwnership | null | undefined,
  seatedExecutiveHasPlayerCharacter = false
): boolean {
  if (seatedExecutiveHasPlayerCharacter) return true;
  if (!government) return false;
  return Boolean(
    government.pmCharacterId ?? government.presidentCharacterId ?? government.hosCharacterId
  );
}

/** True when a country is governed by an NPP head with no human player character. */
export function isNppGovernedWithoutPlayerHead(
  government: GovernmentHeadOwnership | null | undefined,
  seatedExecutiveHasPlayerCharacter = false
): boolean {
  if (hasPlayerHeadOfGovernment(government, seatedExecutiveHasPlayerCharacter)) return false;
  if (!government) return false;
  return Boolean(government.pmNppId ?? government.presidentNppId ?? government.hosNppId);
}

/**
 * True when a country is assigned to Evil Keir via global list, per-country
 * override, or auto-included because it is NPP-governed without a player head.
 * Always returns false when a human player character holds the head seat.
 */
export function isEvilKeirTargetedCountry(
  config: EvilKeirConfig,
  countryId: CountryId,
  externalController?: ExternalForeignPolicyController | null,
  options?: EvilKeirTargetingOptions
): boolean {
  if (options?.hasPlayerHead === true) return false;
  if (config.countries.includes(countryId) || externalController === "evil-keir") {
    return true;
  }
  return config.autoIncludeNppGoverned !== false && options?.isNppGoverned === true;
}

/** True when Evil Keir owns active execution for this country, replacing heuristic autonomy. */
export function isEvilKeirActiveForCountry(
  config: EvilKeirConfig,
  countryId: CountryId,
  externalController?: ExternalForeignPolicyController | null,
  options?: EvilKeirTargetingOptions
): boolean {
  return (
    config.enabled &&
    config.mode === "active" &&
    isEvilKeirTargetedCountry(config, countryId, externalController, options)
  );
}
