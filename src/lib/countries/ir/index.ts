import type { CountryFolder } from "../contract";
import { IR_IDENTITY } from "./identity";
import { IR_INSTITUTIONS } from "./institutions";
import { IR_ELECTIONS } from "./elections";
import { IR_ECONOMY } from "./economy";
import { IR_GEOGRAPHY } from "./geography";
import { IR_ERAS } from "./eras";

/**
 * Iran's country folder (2027-default full-sim NPP).
 * SERVER-SIDE CONSUMERS ONLY.
 */
export const IR: CountryFolder<"IR"> = {
  id: "IR",
  identity: IR_IDENTITY,
  institutions: IR_INSTITUTIONS,
  elections: IR_ELECTIONS,
  economy: IR_ECONOMY,
  geography: IR_GEOGRAPHY,
  eras: IR_ERAS,
};

export { IR_IDENTITY } from "./identity";
export { IR_INSTITUTIONS } from "./institutions";
export { IR_ELECTIONS } from "./elections";
export { IR_ECONOMY } from "./economy";
export { IR_GEOGRAPHY } from "./geography";
export { IR_ERAS } from "./eras";
