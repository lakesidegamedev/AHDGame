/**
 * Australia cabinet mechanics.
 *
 * Starts from the shared ministry baseline. Australia's own settings replace
 * this when the country cabinet is written.
 */
import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";
import { FULL_MINISTRY_MECHANICS } from "@/lib/constants/econCountryCabinet";
import { AU_CABINET_POSITIONS } from "./positions";

export const AU_CABINET_MECHANICS: Record<string, CabinetPositionMechanics> = Object.fromEntries(
  AU_CABINET_POSITIONS.map((position) => [position.id, FULL_MINISTRY_MECHANICS[position.id]])
);
