import type { State } from "@/lib/db/types/state";

/**
 * Brazil 1999 IBGE macro-regions: Contas Regionais do Brasil 1999 state GDP (BRL millions, 1985 base) and IBGE 1999 population estimates. Seat counts preserve the 513-seat Chamber.
 */
export const brRegions1999: State[] = [
  {
    _id: "NORTE",
    countryId: "BR",
    regionType: "state",
    name: "Norte",
    population: 12682160,
    gdp: 42868,
    houseDistricts: 65,
    stateSenateSeats: 21,
    region: "Norte",
    votingSystem: "fptp",
  },
  {
    _id: "NORDESTE",
    countryId: "BR",
    regionType: "state",
    name: "Nordeste",
    population: 47309608,
    gdp: 126365,
    houseDistricts: 151,
    stateSenateSeats: 27,
    region: "Nordeste",
    votingSystem: "fptp",
  },
  {
    _id: "CENTRO_OESTE",
    countryId: "BR",
    regionType: "state",
    name: "Centro-Oeste",
    population: 11455101,
    gdp: 62099,
    houseDistricts: 41,
    stateSenateSeats: 12,
    region: "Centro-Oeste",
    votingSystem: "fptp",
  },
  {
    _id: "SUDESTE",
    countryId: "BR",
    regionType: "state",
    name: "Sudeste",
    population: 71591679,
    gdp: 561468,
    houseDistricts: 179,
    stateSenateSeats: 12,
    region: "Sudeste",
    votingSystem: "fptp",
  },
  {
    _id: "SUL",
    countryId: "BR",
    regionType: "state",
    name: "Sul",
    population: 24871190,
    gdp: 171067,
    houseDistricts: 77,
    stateSenateSeats: 9,
    region: "Sul",
    votingSystem: "fptp",
  },
];

export default brRegions1999;
