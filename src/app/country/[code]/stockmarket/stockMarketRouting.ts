import { getExchangesForPreset } from "@/lib/stockExchange/rules/exchangeRegistry";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";

export interface ExchangeMetaEntry {
  title: string;
  subtitle: string;
  exchangeApi: string;
}

const GLOBAL_EXCHANGE_META: ExchangeMetaEntry = {
  title: "Stock Market",
  subtitle: "All listed corporations worldwide",
  exchangeApi: "global",
};

type CountryNameResolver = (id: CountryId) => string;

/** The shell supplies the enabled countries, their runtime display names, and active preset. */
export function buildRuntimeExchangeMeta(
  economyVisibleCountryIds: ReadonlySet<CountryId>,
  countryName: CountryNameResolver = getCountryDisplayName,
  preset?: string
): Record<string, ExchangeMetaEntry> {
  return {
    global: GLOBAL_EXCHANGE_META,
    ...Object.fromEntries(
      getExchangesForPreset(preset)
        .filter(({ countryId }) => economyVisibleCountryIds.has(countryId))
        .map(({ countryId, exchangeName, apiKey }) => [
          countryId,
          {
            title: exchangeName,
            subtitle: `${exchangeName} - ${countryName(countryId)}`,
            exchangeApi: apiKey,
          },
        ])
    ),
  };
}
