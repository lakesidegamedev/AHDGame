import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { DISASTER_INTERACTIONS_PART_1 } from "./disasterInteractionsPart1";
import { DISASTER_INTERACTIONS_PART_2 } from "./disasterInteractionsPart2";

export const DISASTER_INTERACTIONS: Record<
  string,
  NonNullable<CrisisTemplate["interactionDefinition"]>
> = {
  ...DISASTER_INTERACTIONS_PART_1,
  ...DISASTER_INTERACTIONS_PART_2,
};
