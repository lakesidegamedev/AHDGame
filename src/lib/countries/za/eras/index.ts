import type { ShippingPreset } from "@/lib/world/eraRoster";
import type { CountryEraOverride } from "../../contract";
import { ZA_1979 } from "./1979";

/**
 * ZA's per-era overrides, one per shipping preset. South Africa is authored as a
 * full-sim NPP country in `1979-default` and
 * `2027-default`. The other eras declare no override and the era roster marks it
 * absent there.
 */
export const ZA_ERAS: Record<ShippingPreset, CountryEraOverride> = {
  "1953-default": { preset: "1953-default" },
  "1979-default": ZA_1979,
  "1991-default": { preset: "1991-default" },
  "1999-default": { preset: "1999-default" },
  "2007-default": { preset: "2007-default" },
  "2019-default": { preset: "2019-default" },
  "2023-default": { preset: "2023-default" },
  "2027-default": { preset: "2027-default" },
};
