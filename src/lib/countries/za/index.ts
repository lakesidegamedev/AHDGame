import type { CountryFolder } from "../contract";
import { ZA_IDENTITY } from "./identity";
import { ZA_INSTITUTIONS } from "./institutions";
import { ZA_ELECTIONS } from "./elections";
import { ZA_ECONOMY } from "./economy";
import { ZA_GEOGRAPHY } from "./geography";
import { ZA_ERAS } from "./eras";

/**
 * South Africa's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const ZA: CountryFolder<"ZA"> = {
  id: "ZA",
  identity: ZA_IDENTITY,
  institutions: ZA_INSTITUTIONS,
  elections: ZA_ELECTIONS,
  economy: ZA_ECONOMY,
  geography: ZA_GEOGRAPHY,
  eras: ZA_ERAS,
};

export { ZA_IDENTITY } from "./identity";
export { ZA_INSTITUTIONS } from "./institutions";
export { ZA_ELECTIONS } from "./elections";
export { ZA_ECONOMY } from "./economy";
export { ZA_GEOGRAPHY } from "./geography";
export { ZA_ERAS } from "./eras";
