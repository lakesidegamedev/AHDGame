import type { CountryInstitutions } from "../contract";
import {
  AU_CABINET_SEAT_IDS,
  AU_CONFIG,
  AU_MILITARY_BRANCHES,
  AU_MILITARY_SCALE,
  AU_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const AU_INSTITUTIONS: CountryInstitutions = {
  config: AU_CONFIG,
  positions: AU_CABINET_SEAT_IDS,
  military: {
    branches: AU_MILITARY_BRANCHES,
    scale: AU_MILITARY_SCALE,
    ordersOfBattle: AU_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
