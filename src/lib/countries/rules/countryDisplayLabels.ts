import type { CountryId } from "@/lib/constants/countriesCore";
import {
  COUNTRY_DISPLAY_LABELS,
  ERA_COUNTRY_DISPLAY_LABELS,
  type CountryDisplayLabel,
} from "@/lib/constants/countryDisplayLabels";

/** Country display label honoring per-era overrides when a preset is known. */
export function getCountryDisplayLabel(
  countryId: CountryId,
  preset?: string
): CountryDisplayLabel | undefined {
  const base = COUNTRY_DISPLAY_LABELS[countryId];
  if (!base) return undefined;
  const override = preset ? ERA_COUNTRY_DISPLAY_LABELS[preset]?.[countryId] : undefined;
  return override ? { ...base, ...override } : base;
}
