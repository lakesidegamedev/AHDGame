import type { CountryInstitutions } from "../contract";
import {
  AR_CABINET_SEAT_IDS,
  AR_CONFIG,
  AR_MILITARY_BRANCHES,
  AR_MILITARY_SCALE,
  AR_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const AR_INSTITUTIONS: CountryInstitutions = {
  config: AR_CONFIG,
  positions: AR_CABINET_SEAT_IDS,
  military: {
    branches: AR_MILITARY_BRANCHES,
    scale: AR_MILITARY_SCALE,
    ordersOfBattle: AR_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
