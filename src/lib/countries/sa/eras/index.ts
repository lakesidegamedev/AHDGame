import type { ShippingPreset } from "@/lib/world/eraRoster";
import type { CountryEraOverride } from "../../contract";

/**
 * SA's per-era overrides, one per shipping preset. Saudi Arabia is authored as a
 * full-sim NPP country in `2027-default` only; pre-2027 eras declare no
 * override and the era roster marks it absent there.
 */
export const SA_ERAS: Record<ShippingPreset, CountryEraOverride> = {
  "1953-default": { preset: "1953-default" },
  "1979-default": { preset: "1979-default" },
  "1991-default": { preset: "1991-default" },
  "1999-default": { preset: "1999-default" },
  "2007-default": { preset: "2007-default" },
  "2019-default": { preset: "2019-default" },
  "2023-default": { preset: "2023-default" },
  "2027-default": { preset: "2027-default" },
};
