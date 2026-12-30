/**
 * Mexico cabinet mechanics.
 *
 * Starts from the shared ministry baseline. Mexico's own settings replace
 * this when the country cabinet is written.
 */
import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";
import { FULL_MINISTRY_MECHANICS } from "@/lib/constants/econCountryCabinet";
import { MX_CABINET_POSITIONS } from "./positions";

export const MX_CABINET_MECHANICS: Record<string, CabinetPositionMechanics> = Object.fromEntries(
  MX_CABINET_POSITIONS.map((position) => [position.id, FULL_MINISTRY_MECHANICS[position.id]])
);
