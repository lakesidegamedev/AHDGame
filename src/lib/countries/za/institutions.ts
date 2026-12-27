import type { CountryInstitutions } from "../contract";
import {
  ZA_CABINET_SEAT_IDS,
  ZA_CONFIG,
  ZA_MILITARY_BRANCHES,
  ZA_MILITARY_SCALE,
  ZA_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const ZA_INSTITUTIONS: CountryInstitutions = {
  config: ZA_CONFIG,
  positions: ZA_CABINET_SEAT_IDS,
  military: {
    branches: ZA_MILITARY_BRANCHES,
    scale: ZA_MILITARY_SCALE,
    ordersOfBattle: ZA_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
