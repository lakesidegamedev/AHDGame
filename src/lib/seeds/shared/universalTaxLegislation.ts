/**
 * Universal national tax suite legislation types for every non-US legislature.
 * The US defines its matching `us.tax.*` instruments in `usLawCatalog.json`;
 * this module supplies identical rate-slider bills (`<scope>.tax.<key>`) for
 * every other country scope so standalone tax legislation works globally,
 * independent of the appropriations toggle.
 */
import {
  UNIVERSAL_TAX_KEYS,
  UNIVERSAL_TAX_SPECS,
  universalTaxDescription,
  universalTaxDisplayLabel,
  type UniversalTaxKey,
} from "@/lib/budget/rules/universalTaxes";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { LegislationType } from "@/lib/db/types/legislation";

type CountryScope = NonNullable<LegislationType["countryScope"]>;

const NON_US_SCOPES: readonly { scope: Exclude<CountryScope, "us">; countryId: CountryId }[] = [
  { scope: "uk", countryId: "UK" },
  { scope: "jp", countryId: "JP" },
  { scope: "de", countryId: "DE" },
  { scope: "ie", countryId: "IE" },
  { scope: "br", countryId: "BR" },
  { scope: "cn", countryId: "CN" },
  { scope: "ng", countryId: "NG" },
  { scope: "hu", countryId: "HU" },
  { scope: "pl", countryId: "PL" },
  { scope: "ro", countryId: "RO" },
  { scope: "yu", countryId: "YU" },
  { scope: "bg", countryId: "BG" },
  { scope: "ukr", countryId: "UKR" },
  { scope: "blr", countryId: "BLR" },
  { scope: "cs", countryId: "CS" },
  { scope: "bal", countryId: "BAL" },
  { scope: "ru", countryId: "RU" },
  { scope: "fr", countryId: "FR" },
  { scope: "it", countryId: "IT" },
  { scope: "es", countryId: "ES" },
  { scope: "se", countryId: "SE" },
  { scope: "tr", countryId: "TR" },
  { scope: "gr", countryId: "GR" },
  { scope: "at", countryId: "AT" },
  { scope: "fi", countryId: "FI" },
  { scope: "dd", countryId: "DD" },
  { scope: "sco", countryId: "SCO" },
  { scope: "wls", countryId: "WAL" },
  { scope: "ca", countryId: "CA" },
  { scope: "qc", countryId: "QC" },
  { scope: "ab", countryId: "AB" },
  { scope: "rtx", countryId: "RTX" },
  { scope: "rca", countryId: "RCA" },
  { scope: "nen", countryId: "NEN" },
  { scope: "in", countryId: "IN" },
  { scope: "au", countryId: "AU" },
  { scope: "kr", countryId: "KR" },
  { scope: "tw", countryId: "TW" },
  { scope: "sa", countryId: "SA" },
  { scope: "ir", countryId: "IR" },
  { scope: "mx", countryId: "MX" },
  { scope: "za", countryId: "ZA" },
  { scope: "ar", countryId: "AR" },
];

function waypointsFor(key: UniversalTaxKey): Array<{ rate: number; label: string }> {
  const spec = UNIVERSAL_TAX_SPECS[key];
  const snap = (value: number) => Number((Math.round(value / spec.step) * spec.step).toFixed(4));
  const mid = snap((spec.minRate + spec.maxRate) * 0.4);
  return [
    { rate: spec.minRate, label: "None" },
    ...(mid > spec.minRate && mid < spec.maxRate ? [{ rate: mid, label: "Moderate" }] : []),
    { rate: spec.maxRate, label: "Maximum" },
  ];
}

function buildUniversalTaxType(
  scope: Exclude<CountryScope, "us">,
  countryId: CountryId,
  key: UniversalTaxKey
): LegislationType {
  const spec = UNIVERSAL_TAX_SPECS[key];
  const name = universalTaxDisplayLabel(countryId, key);
  return {
    _id: `${scope}.tax.${key}`,
    countryScope: scope,
    name,
    description: universalTaxDescription(key),
    policyDomain: "tax",
    subCategory: "tax",
    nationalOnly: true,
    allowedScope: "national",
    positions: [],
    politicalMetricTargets: [],
    taxSlider: {
      scope: "federal",
      taxType: key,
      minRate: spec.minRate,
      maxRate: spec.maxRate,
      step: spec.step,
      baselineRate: 0,
      waypoints: waypointsFor(key),
    },
    taxRateChange: {
      scope: "federal",
      taxType: key,
    },
    source: "seed",
  };
}

export const universalTaxLegislationTypes: LegislationType[] = NON_US_SCOPES.flatMap(
  ({ scope, countryId }) =>
    UNIVERSAL_TAX_KEYS.map((key) => buildUniversalTaxType(scope, countryId, key))
);

export const UNIVERSAL_TAX_LEGISLATION_IDS: readonly string[] = universalTaxLegislationTypes.map(
  (t) => t._id
);

export const UNIVERSAL_TAX_ERA_ENTRIES: Record<string, number | "always"> = Object.fromEntries(
  UNIVERSAL_TAX_LEGISLATION_IDS.map((id) => [
    id,
    id.endsWith(".tax.digitalServicesTax") ? 1998 : ("always" as const),
  ])
);
