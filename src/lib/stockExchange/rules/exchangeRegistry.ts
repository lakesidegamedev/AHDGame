/** Pure rules for exchangeRegistry; the tables they read live in exchangeRegistryTables. */
import type { CountryId } from "@/lib/constants/countriesCore";
import { ERA_COUNTRY_DISPLAY_LABELS } from "@/lib/constants/countryDisplayLabels";
import {
  ALL_EXCHANGES,
  BASE_COUNTRY_EXCHANGE_ENTRIES,
  BY_API_KEY,
  BY_COUNTRY,
  type ExchangeInfo,
} from "@/lib/constants/exchangeRegistryTables";

function toExchangeApiKey(exchangeName: string): string {
  return exchangeName.trim().toLowerCase().split(" ").filter(Boolean).join("-");
}

function buildEraCountryEntries(preset: string): ExchangeInfo[] {
  const overrides = ERA_COUNTRY_DISPLAY_LABELS[preset];
  if (!overrides) return [...BASE_COUNTRY_EXCHANGE_ENTRIES];
  const baseIds = new Set<CountryId>();
  const mapped = BASE_COUNTRY_EXCHANGE_ENTRIES.map((entry) => {
    baseIds.add(entry.countryId);
    const override = overrides[entry.countryId];
    if (!override?.exchangeName) return entry;
    return {
      countryId: entry.countryId,
      exchangeName: override.exchangeName,
      apiKey: toExchangeApiKey(override.exchangeName),
      kind: override.exchangeKind ?? "market",
    };
  });
  const added: ExchangeInfo[] = [];
  for (const [countryId, override] of Object.entries(overrides)) {
    const id = countryId as CountryId;
    if (baseIds.has(id) || !override?.exchangeName) continue;
    added.push({
      countryId: id,
      exchangeName: override.exchangeName,
      apiKey: toExchangeApiKey(override.exchangeName),
      kind: override.exchangeKind ?? "market",
    });
  }
  return [...mapped, ...added];
}

const ERA_ALL_EXCHANGES_MAP = new Map<string, ExchangeInfo[]>();
const ERA_BY_COUNTRY_MAP = new Map<string, Map<CountryId, ExchangeInfo>>();
const ERA_BY_API_KEY_MAP = new Map<string, Map<string, ExchangeInfo>>();

for (const preset of Object.keys(ERA_COUNTRY_DISPLAY_LABELS)) {
  const countryEntries = buildEraCountryEntries(preset);
  const deduped = countryEntries.filter(
    (entry, index) => countryEntries.findIndex((e) => e.apiKey === entry.apiKey) === index
  );
  ERA_ALL_EXCHANGES_MAP.set(preset, deduped);
  ERA_BY_COUNTRY_MAP.set(preset, new Map(countryEntries.map((e) => [e.countryId, e])));
  ERA_BY_API_KEY_MAP.set(preset, new Map(deduped.map((e) => [e.apiKey, e])));
}

/** All exchanges for a preset (base/1991 list when omitted or unoverridden). */
export function getExchangesForPreset(preset?: string): ExchangeInfo[] {
  if (preset) {
    const era = ERA_ALL_EXCHANGES_MAP.get(preset);
    if (era) return era;
  }
  return ALL_EXCHANGES;
}

/** Per-country exchange map for a preset (base/1991 map when omitted). */
function getExchangeByCountryMap(preset?: string): Map<CountryId, ExchangeInfo> {
  if (preset) {
    const era = ERA_BY_COUNTRY_MAP.get(preset);
    if (era) return era;
  }
  return BY_COUNTRY;
}

/** Per-apiKey exchange map for a preset (base/1991 + extra era venues when omitted). */
function getExchangeByApiKeyMap(preset?: string): Map<string, ExchangeInfo> {
  if (preset) {
    const era = ERA_BY_API_KEY_MAP.get(preset);
    if (era) return era;
  }
  return BY_API_KEY;
}

// Lookup helpers

/** Get the display exchange name for a country. Returns undefined if country has no exchange. */
export function getExchangeForCountry(countryId: string, preset?: string): string | undefined {
  return getExchangeByCountryMap(preset).get(countryId as CountryId)?.exchangeName;
}

/** Get the lowercase API key for a country's exchange (e.g. "nyse", "nikkei", "moex"). */
export function getExchangeApiKey(countryId: string, preset?: string): string | undefined {
  return getExchangeByCountryMap(preset).get(countryId as CountryId)?.apiKey;
}

/** Reverse lookup: API key to countryId (e.g. "nyse" to "US", "moex" to "RU"). */
export function getCountryForExchange(apiKey: string, preset?: string): CountryId | undefined {
  return getExchangeByApiKeyMap(preset).get(apiKey.toLowerCase())?.countryId;
}

/** Get display label for an exchange, given either a countryId or apiKey. */
export function getExchangeLabel(countryIdOrApiKey: string, preset?: string): string {
  const byCountry = getExchangeByCountryMap(preset).get(countryIdOrApiKey as CountryId);
  if (byCountry) return byCountry.exchangeName;
  const byKey = getExchangeByApiKeyMap(preset).get(countryIdOrApiKey.toLowerCase());
  if (byKey) return byKey.exchangeName;
  return countryIdOrApiKey.toUpperCase();
}

/** Get all exchanges as a record suitable for EXCHANGE_NAMES maps: apiKey to displayName. */
export function getExchangeNamesMap(preset?: string): Record<string, string> {
  const map: Record<string, string> = { global: "Global Markets" };
  for (const e of getExchangesForPreset(preset)) {
    map[e.apiKey] = e.exchangeName;
  }
  return map;
}

/** Get exchange-to-country mapping: apiKey to countryId. */
export function getExchangeCountryMap(preset?: string): Record<string, CountryId> {
  const map: Record<string, CountryId> = {};
  for (const e of getExchangesForPreset(preset)) {
    map[e.apiKey] = e.countryId;
  }
  return map;
}

/**
 * True when the country's (or venue's) listing venue is a command economy's
 * enterprise register rather than a tradable exchange.
 */
export function isStateRegister(countryIdOrApiKey: string, preset?: string): boolean {
  const byCountry = getExchangeByCountryMap(preset).get(countryIdOrApiKey as CountryId);
  if (byCountry) return byCountry.kind === "stateRegister";
  return (
    getExchangeByApiKeyMap(preset).get(countryIdOrApiKey.toLowerCase())?.kind === "stateRegister"
  );
}
