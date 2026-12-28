import type { CountryFolder } from "../contract";
import { TW_IDENTITY } from "./identity";
import { TW_INSTITUTIONS } from "./institutions";
import { TW_ELECTIONS } from "./elections";
import { TW_ECONOMY } from "./economy";
import { TW_GEOGRAPHY } from "./geography";
import { TW_ERAS } from "./eras";

/**
 * Taiwan's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const TW: CountryFolder<"TW"> = {
  id: "TW",
  identity: TW_IDENTITY,
  institutions: TW_INSTITUTIONS,
  elections: TW_ELECTIONS,
  economy: TW_ECONOMY,
  geography: TW_GEOGRAPHY,
  eras: TW_ERAS,
};

export { TW_IDENTITY } from "./identity";
export { TW_INSTITUTIONS } from "./institutions";
export { TW_ELECTIONS } from "./elections";
export { TW_ECONOMY } from "./economy";
export { TW_GEOGRAPHY } from "./geography";
export { TW_ERAS } from "./eras";
