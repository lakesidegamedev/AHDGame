import type { State } from "@/lib/db/types/state";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";

/**
 * Independent Ukraine regions for `2027-default` (wartime continuity
 * calibrations, NOT published 2027 census figures).
 *
 * Keeps the exact six macro-region `_id`s from `uaRegions.ts` so
 * `UKR_ADJACENCY_MAP`, `UKR_NPP_CAPITAL_STATE` (`UKR_KYI`), and Layer-1 census
 * keys all resolve without touching Cold-War `1953`/`1979` bundles.
 *
 * National continuity anchors:
 * - Population: 37,500,000 (reflects wartime displacement/contraction).
 * - Nominal GDP: 8,300,000 million UAH (~$200B USD at 41.5 UAH/USD).
 * - Verkhovna Rada: 450 seats apportioned by population (unicameral).
 */
const UKR_2027_POPULATION: Record<string, number> = {
  UKR_KYI: 8_200_000,
  UKR_WES: 8_400_000,
  UKR_POD: 3_100_000,
  UKR_DON: 4_800_000,
  UKR_DNI: 8_200_000,
  UKR_SOU: 4_800_000,
};

const UKR_2027_GDP_MUAH: Record<string, number> = {
  UKR_KYI: 2_650_000,
  UKR_WES: 1_520_000,
  UKR_POD: 540_000,
  UKR_DON: 710_000,
  UKR_DNI: 1_900_000,
  UKR_SOU: 980_000,
};

const UKR_2027_META: Record<string, { name: string; region: string }> = {
  UKR_KYI: { name: "Kyiv and the North", region: "Kyiv" },
  UKR_WES: { name: "Western Ukraine", region: "West" },
  UKR_POD: { name: "Podolia and Center", region: "Podolia" },
  UKR_DON: { name: "Donbas and Kharkivshchyna", region: "Donbas" },
  UKR_DNI: { name: "Dnipro Industrial Belt", region: "Dnipro" },
  UKR_SOU: { name: "Black Sea South", region: "South" },
};

const radaSeats = apportionSeats(450, UKR_2027_POPULATION);

export const ukrRegions2027: State[] = Object.keys(UKR_2027_POPULATION).map((id) => ({
  _id: id,
  countryId: "UKR",
  regionType: "state",
  name: UKR_2027_META[id].name,
  population: UKR_2027_POPULATION[id],
  gdp: UKR_2027_GDP_MUAH[id],
  houseDistricts: radaSeats[id],
  stateSenateSeats: 0,
  region: UKR_2027_META[id].region,
  votingSystem: "fptp",
}));

export default ukrRegions2027;
