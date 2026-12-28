import type { CountryInstitutions } from "../contract";
import {
  KR_CABINET_SEAT_IDS,
  KR_CONFIG,
  KR_MILITARY_BRANCHES,
  KR_MILITARY_SCALE,
  KR_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const KR_INSTITUTIONS: CountryInstitutions = {
  config: KR_CONFIG,
  positions: KR_CABINET_SEAT_IDS,
  military: {
    branches: KR_MILITARY_BRANCHES,
    scale: KR_MILITARY_SCALE,
    ordersOfBattle: KR_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
