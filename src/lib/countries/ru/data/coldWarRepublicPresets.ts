import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";
import { blrRegions1953 } from "@/lib/countries/blr/data/blrRegions1953";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { balRegions1953 } from "@/lib/countries/bal/data/balRegions1953";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";
import { aggregateColdWarRepublics, isUnionRepublicIn } from "./coldWarRepublicAggregation";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";

export type ColdWarRepublicPreset = "1953-default" | "1979-default";

function aggregateEveryRepublic(preset: ColdWarRepublicPreset) {
  const regions =
    preset === "1953-default"
      ? [...uaRegions1953, ...blrRegions1953, ...balRegions1953]
      : [...uaRegions, ...blrRegions, ...balRegions];
  return aggregateColdWarRepublics(regions, getStateResourceCapacity(preset));
}

/** Aggregate inputs for the republics this preset keeps inside the Union. */
export function buildColdWarRepublicPreset(preset: ColdWarRepublicPreset) {
  return aggregateEveryRepublic(preset).filter((row) =>
    isUnionRepublicIn(preset, row.sourceCountryId)
  );
}

/**
 * Separate Union and republic representation inputs, based on the authored split.
 * Seats are shared out over all five republics first, so a delegation keeps its
 * size whether or not another republic is a country of its own.
 */
export function buildColdWarRepublicRepresentation(preset: ColdWarRepublicPreset) {
  const republics = aggregateEveryRepublic(preset);
  const missingUnionSeats = preset === "1953-default" ? 182 : 191;
  const unionSeats = apportionSeats(
    missingUnionSeats,
    Object.fromEntries(republics.map(({ id, population }) => [id, population]))
  );
  return republics
    .filter((row) => isUnionRepublicIn(preset, row.sourceCountryId))
    .map(({ id, sourceHouseDistricts }) => ({
      id,
      unionSeats: unionSeats[id],
      nationalitiesSeats: 25,
      republicSeats: sourceHouseDistricts,
    }));
}
