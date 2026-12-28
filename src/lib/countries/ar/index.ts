import type { CountryFolder } from "../contract";
import { AR_IDENTITY } from "./identity";
import { AR_INSTITUTIONS } from "./institutions";
import { AR_ELECTIONS } from "./elections";
import { AR_ECONOMY } from "./economy";
import { AR_GEOGRAPHY } from "./geography";
import { AR_ERAS } from "./eras";

/**
 * Argentina's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const AR: CountryFolder<"AR"> = {
  id: "AR",
  identity: AR_IDENTITY,
  institutions: AR_INSTITUTIONS,
  elections: AR_ELECTIONS,
  economy: AR_ECONOMY,
  geography: AR_GEOGRAPHY,
  eras: AR_ERAS,
};

export { AR_IDENTITY } from "./identity";
export { AR_INSTITUTIONS } from "./institutions";
export { AR_ELECTIONS } from "./elections";
export { AR_ECONOMY } from "./economy";
export { AR_GEOGRAPHY } from "./geography";
export { AR_ERAS } from "./eras";
