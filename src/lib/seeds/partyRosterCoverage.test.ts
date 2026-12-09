import { describe, expect, it } from "vitest";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import { selectPartyRosterForPreset } from "./ensureDefaultParties";
import { frParties } from "../countries/fr/data/frParties";
import { itParties } from "../countries/it/data/itParties";
import { esParties } from "../countries/es/data/esParties";
import { seParties } from "../countries/se/data/seParties";
import { trParties } from "../countries/tr/data/trParties";
import { grParties } from "../countries/gr/data/grParties";
import { atParties } from "@/lib/countries/at/data/atParties";
import { fiParties } from "../countries/fi/data/fiParties";
import { ngParties } from "../countries/ng/data/ngParties";
import { brParties } from "../countries/br/data/brParties";

const PRESETS = [
  "1953-default",
  "1979-default",
  "1991-default",
  "1999-default",
  "2007-default",
  "2019-default",
  "2023-default",
  "2027-default",
];

const ROSTERS: Array<[string, PartySeed[]]> = [
  ["FR", frParties],
  ["IT", itParties],
  ["ES", esParties],
  ["SE", seParties],
  ["TR", trParties],
  ["GR", grParties],
  ["AT", atParties],
  ["FI", fiParties],
  ["NG", ngParties],
  ["BR", brParties],
];

describe("party roster seed coverage", () => {
  it("never boots a supported country/preset with zero parties", () => {
    for (const preset of PRESETS) {
      for (const [countryId, seeds] of ROSTERS) {
        expect(
          selectPartyRosterForPreset(seeds, preset).length,
          `${preset} has no ${countryId} party roster`
        ).toBeGreaterThan(0);
      }
    }
  });

  it("prefers an explicitly authored roster over an inherited one", () => {
    expect(selectPartyRosterForPreset(ngParties, "2019-default")).toEqual(
      ngParties.filter((party) => party.validForPresets?.includes("2019-default"))
    );
  });
});
