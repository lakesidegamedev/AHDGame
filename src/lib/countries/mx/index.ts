import type { CountryFolder } from "../contract";
import { MX_IDENTITY } from "./identity";
import { MX_INSTITUTIONS } from "./institutions";
import { MX_ELECTIONS } from "./elections";
import { MX_ECONOMY } from "./economy";
import { MX_GEOGRAPHY } from "./geography";
import { MX_ERAS } from "./eras";

/**
 * Mexico's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const MX: CountryFolder<"MX"> = {
  id: "MX",
  identity: MX_IDENTITY,
  institutions: MX_INSTITUTIONS,
  elections: MX_ELECTIONS,
  economy: MX_ECONOMY,
  geography: MX_GEOGRAPHY,
  eras: MX_ERAS,
};

export { MX_IDENTITY } from "./identity";
export { MX_INSTITUTIONS } from "./institutions";
export { MX_ELECTIONS } from "./elections";
export { MX_ECONOMY } from "./economy";
export { MX_GEOGRAPHY } from "./geography";
export { MX_ERAS } from "./eras";
