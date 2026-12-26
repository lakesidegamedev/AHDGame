import type { State } from "@/lib/db/types/state";

/**
 * Brazil 2007 IBGE macro-regions: Contas Regionais SIDRA 5938 state GDP (BRL millions, 2010 reference) and Contagem da População 2007 SIDRA 793 resident population.
 */
export const brRegions2007: State[] = [
  {
    _id: "NORTE",
    countryId: "BR",
    regionType: "state",
    name: "Norte",
    population: 14623316,
    gdp: 135632,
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
    population: 51534406,
    gdp: 354392,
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
    population: 13222854,
    gdp: 232927,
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
    population: 77873120,
    gdp: 1560365,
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
    population: 26733595,
    gdp: 436947,
    houseDistricts: 77,
    stateSenateSeats: 9,
    region: "Sul",
    votingSystem: "fptp",
  },
];

export default brRegions2007;
