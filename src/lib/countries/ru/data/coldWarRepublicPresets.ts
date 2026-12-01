import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";
import { blrRegions1953 } from "@/lib/countries/blr/data/blrRegions1953";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { balRegions1953 } from "@/lib/countries/bal/data/balRegions1953";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";
import { aggregateColdWarRepublics } from "./coldWarRepublicAggregation";

export type ColdWarRepublicPreset = "1953-default" | "1979-default";

/** Builds aggregate inputs for a future coordinated seed, without changing a world. */
export function buildColdWarRepublicPreset(preset: ColdWarRepublicPreset) {
  const regions =
    preset === "1953-default"
      ? [...uaRegions1953, ...blrRegions1953, ...balRegions1953]
      : [...uaRegions, ...blrRegions, ...balRegions];
  return aggregateColdWarRepublics(regions, getStateResourceCapacity(preset));
}
