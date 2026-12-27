import type { CountryInstitutions } from "../contract";
import {
  TW_CABINET_SEAT_IDS,
  TW_CONFIG,
  TW_MILITARY_BRANCHES,
  TW_MILITARY_SCALE,
  TW_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const TW_INSTITUTIONS: CountryInstitutions = {
  config: TW_CONFIG,
  positions: TW_CABINET_SEAT_IDS,
  military: {
    branches: TW_MILITARY_BRANCHES,
    scale: TW_MILITARY_SCALE,
    ordersOfBattle: TW_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
