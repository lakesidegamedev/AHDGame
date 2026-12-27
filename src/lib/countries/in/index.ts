import type { CountryFolder } from "../contract";
import { IN_IDENTITY } from "./identity";
import { IN_INSTITUTIONS } from "./institutions";
import { IN_ELECTIONS } from "./elections";
import { IN_ECONOMY } from "./economy";
import { IN_GEOGRAPHY } from "./geography";
import { IN_ERAS } from "./eras";

/**
 * India's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const IN: CountryFolder<"IN"> = {
  id: "IN",
  identity: IN_IDENTITY,
  institutions: IN_INSTITUTIONS,
  elections: IN_ELECTIONS,
  economy: IN_ECONOMY,
  geography: IN_GEOGRAPHY,
  eras: IN_ERAS,
};

export { IN_IDENTITY } from "./identity";
export { IN_INSTITUTIONS } from "./institutions";
export { IN_ELECTIONS } from "./elections";
export { IN_ECONOMY } from "./economy";
export { IN_GEOGRAPHY } from "./geography";
export { IN_ERAS } from "./eras";
