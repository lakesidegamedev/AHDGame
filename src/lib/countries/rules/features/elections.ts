/** Single-country features used by the elections area. See countryFeatures.ts. */
import type { CountryId } from "@/lib/constants/countriesCore";

export const ELECTIONS_FEATURES = {
  arElections: ["AR"],
  balElections: ["BAL"],
  bgElections: ["BG"],
  blrElections: ["BLR"],
  brElections: ["BR"],
  cnElections: ["CN"],
  ddElections: ["DD"],
  deElections: ["DE"],
  frElections: ["FR"],
  huElections: ["HU"],
  ieElections: ["IE"],
  irElections: ["IR"],
  jpElections: ["JP"],
  krElections: ["KR"],
  mxElections: ["MX"],
  plElections: ["PL"],
  roElections: ["RO"],
  ruElections: ["RU"],
  trElections: ["TR"],
  twElections: ["TW"],
  ukElections: ["UK"],
  ukrElections: ["UKR"],
  usElections: ["US"],
} as const satisfies Record<string, readonly CountryId[]>;
