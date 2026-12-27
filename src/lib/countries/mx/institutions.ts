import type { CountryInstitutions } from "../contract";
import {
  MX_CABINET_SEAT_IDS,
  MX_CONFIG,
  MX_MILITARY_BRANCHES,
  MX_MILITARY_SCALE,
  MX_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const MX_INSTITUTIONS: CountryInstitutions = {
  config: MX_CONFIG,
  positions: MX_CABINET_SEAT_IDS,
  military: {
    branches: MX_MILITARY_BRANCHES,
    scale: MX_MILITARY_SCALE,
    ordersOfBattle: MX_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
