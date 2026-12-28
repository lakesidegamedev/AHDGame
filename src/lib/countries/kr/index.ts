import type { CountryFolder } from "../contract";
import { KR_IDENTITY } from "./identity";
import { KR_INSTITUTIONS } from "./institutions";
import { KR_ELECTIONS } from "./elections";
import { KR_ECONOMY } from "./economy";
import { KR_GEOGRAPHY } from "./geography";
import { KR_ERAS } from "./eras";

/**
 * South Korea's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const KR: CountryFolder<"KR"> = {
  id: "KR",
  identity: KR_IDENTITY,
  institutions: KR_INSTITUTIONS,
  elections: KR_ELECTIONS,
  economy: KR_ECONOMY,
  geography: KR_GEOGRAPHY,
  eras: KR_ERAS,
};

export { KR_IDENTITY } from "./identity";
export { KR_INSTITUTIONS } from "./institutions";
export { KR_ELECTIONS } from "./elections";
export { KR_ECONOMY } from "./economy";
export { KR_GEOGRAPHY } from "./geography";
export { KR_ERAS } from "./eras";
