import type { CountryInstitutions } from "../contract";
import {
  IR_CABINET_SEAT_IDS,
  IR_CONFIG,
  IR_MILITARY_BRANCHES,
  IR_MILITARY_SCALE,
  IR_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const IR_INSTITUTIONS: CountryInstitutions = {
  config: IR_CONFIG,
  positions: IR_CABINET_SEAT_IDS,
  military: {
    branches: IR_MILITARY_BRANCHES,
    scale: IR_MILITARY_SCALE,
    ordersOfBattle: IR_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
