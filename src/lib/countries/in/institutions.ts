import type { CountryInstitutions } from "../contract";
import {
  IN_CABINET_SEAT_IDS,
  IN_CONFIG,
  IN_MILITARY_BRANCHES,
  IN_MILITARY_SCALE,
  IN_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const IN_INSTITUTIONS: CountryInstitutions = {
  config: IN_CONFIG,
  positions: IN_CABINET_SEAT_IDS,
  military: {
    branches: IN_MILITARY_BRANCHES,
    scale: IN_MILITARY_SCALE,
    ordersOfBattle: IN_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
