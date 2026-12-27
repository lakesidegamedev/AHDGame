import type { CountryFolder } from "../contract";
import { AU_IDENTITY } from "./identity";
import { AU_INSTITUTIONS } from "./institutions";
import { AU_ELECTIONS } from "./elections";
import { AU_ECONOMY } from "./economy";
import { AU_GEOGRAPHY } from "./geography";
import { AU_ERAS } from "./eras";

/**
 * Australia's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const AU: CountryFolder<"AU"> = {
  id: "AU",
  identity: AU_IDENTITY,
  institutions: AU_INSTITUTIONS,
  elections: AU_ELECTIONS,
  economy: AU_ECONOMY,
  geography: AU_GEOGRAPHY,
  eras: AU_ERAS,
};

export { AU_IDENTITY } from "./identity";
export { AU_INSTITUTIONS } from "./institutions";
export { AU_ELECTIONS } from "./elections";
export { AU_ECONOMY } from "./economy";
export { AU_GEOGRAPHY } from "./geography";
export { AU_ERAS } from "./eras";
