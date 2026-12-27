/** Single-country features used by the admin area. See countryFeatures.ts. */
import type { CountryId } from "@/lib/constants/countriesCore";

export const ADMIN_FEATURES = {
  bgAdmin: ["BG"],
  brAdmin: ["BR"],
  cnAdmin: ["CN"],
  ddAdmin: ["DD"],
  deAdmin: ["DE"],
  frAdmin: ["FR"],
  ieAdmin: ["IE"],
  plAdmin: ["PL"],
  roAdmin: ["RO"],
  ruAdmin: ["RU"],
  ukAdmin: ["UK"],
  ukrAdmin: ["UKR"],
  usAdmin: ["US"],
  yuAdmin: ["YU"],
} as const satisfies Record<string, readonly CountryId[]>;
