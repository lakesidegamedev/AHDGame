import type { RegionalRatificationModel } from "@/lib/constitution/upperChamberAmendment";
import { CA_UPPER_CHAMBER_RATIFICATION_MODEL } from "@/lib/countries/ca/upperChamberRatification";
import { US_UPPER_CHAMBER_RATIFICATION_MODEL } from "@/lib/countries/us/upperChamberRatification";

/** Countries whose upper-chamber amendments ratify by a named regional model. */
export const UPPER_CHAMBER_RATIFICATION_MODELS: Readonly<
  Record<string, RegionalRatificationModel>
> = {
  US: US_UPPER_CHAMBER_RATIFICATION_MODEL,
  CA: CA_UPPER_CHAMBER_RATIFICATION_MODEL,
};
