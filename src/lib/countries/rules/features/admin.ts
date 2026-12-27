/** Single-country features used by the admin area. See countryFeatures.ts. */
import type { CountryId } from "@/lib/constants/countriesCore";

export const ADMIN_FEATURES = {
  auAdmin: ["AU"],
  bgAdmin: ["BG"],
  brAdmin: ["BR"],
  cnAdmin: ["CN"],
  ddAdmin: ["DD"],
  deAdmin: ["DE"],
  frAdmin: ["FR"],
  ieAdmin: ["IE"],
  inAdmin: ["IN"],
  irAdmin: ["IR"],
  itAdmin: ["IT"],
  krAdmin: ["KR"],
  ngAdmin: ["NG"],
  plAdmin: ["PL"],
  roAdmin: ["RO"],
  ruAdmin: ["RU"],
  saAdmin: ["SA"],
  seAdmin: ["SE"],
  trAdmin: ["TR"],
  twAdmin: ["TW"],
  ukAdmin: ["UK"],
  ukrAdmin: ["UKR"],
  usAdmin: ["US"],
  yuAdmin: ["YU"],
} as const satisfies Record<string, readonly CountryId[]>;
