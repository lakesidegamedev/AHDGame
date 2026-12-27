/** Pure rules for exchangeRegistry; the tables they read live in exchangeRegistryTables. */
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  getExchangeByApiKeyMap,
  getExchangeByCountryMap,
  getExchangesForPreset,
} from "@/lib/constants/exchangeRegistryTables";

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
