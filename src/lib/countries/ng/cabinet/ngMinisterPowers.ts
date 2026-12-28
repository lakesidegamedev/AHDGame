import { NG_BASE_CABINET_MECHANICS } from "./ngCabinetMechanics";
import { withSharedPowers } from "@/lib/cabinet/rules/sharedPowers";

/** Nigeria's ministers with the powers every country shares for the same portfolio. */
export const NG_CABINET_MECHANICS = withSharedPowers(NG_BASE_CABINET_MECHANICS);
