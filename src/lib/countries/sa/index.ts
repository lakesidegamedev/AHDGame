import type { CountryFolder } from "../contract";
import { SA_IDENTITY } from "./identity";
import { SA_INSTITUTIONS } from "./institutions";
import { SA_ELECTIONS } from "./elections";
import { SA_ECONOMY } from "./economy";
import { SA_GEOGRAPHY } from "./geography";
import { SA_ERAS } from "./eras";

/**
 * Saudi Arabia's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const SA: CountryFolder<"SA"> = {
  id: "SA",
  identity: SA_IDENTITY,
  institutions: SA_INSTITUTIONS,
  elections: SA_ELECTIONS,
  economy: SA_ECONOMY,
  geography: SA_GEOGRAPHY,
  eras: SA_ERAS,
};

export { SA_IDENTITY } from "./identity";
export { SA_INSTITUTIONS } from "./institutions";
export { SA_ELECTIONS } from "./elections";
export { SA_ECONOMY } from "./economy";
export { SA_GEOGRAPHY } from "./geography";
export { SA_ERAS } from "./eras";
