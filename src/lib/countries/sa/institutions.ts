import type { CountryInstitutions } from "../contract";
import {
  SA_CABINET_SEAT_IDS,
  SA_CONFIG,
  SA_MILITARY_BRANCHES,
  SA_MILITARY_SCALE,
  SA_ORDERS_OF_BATTLE,
} from "./institutionsFacts";

export const SA_INSTITUTIONS: CountryInstitutions = {
  config: SA_CONFIG,
  positions: SA_CABINET_SEAT_IDS,
  military: {
    branches: SA_MILITARY_BRANCHES,
    scale: SA_MILITARY_SCALE,
    ordersOfBattle: SA_ORDERS_OF_BATTLE,
  },
  cabinet: {},
};
