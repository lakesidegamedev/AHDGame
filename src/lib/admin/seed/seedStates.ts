import { statePopulationUpdate } from "./rules/statePopulationUpdate";
import type { Db } from "mongodb";
import { logWarning } from "@/lib/utils/errorLog";
import type { State } from "@/lib/db/types/state";
import { states } from "@/lib/countries/us/data/usStates";
import { states1953 } from "@/lib/countries/us/data/usStates1953";
import { states1979 } from "@/lib/countries/us/data/usStates1979";
import { states1991 } from "@/lib/countries/us/data/usStates1991";
import { states1999 } from "@/lib/countries/us/data/usStates1999";
import { states2007 } from "@/lib/countries/us/data/usStates2007";
import { states2023 } from "@/lib/countries/us/data/usStates2023";
import { states2027 } from "@/lib/countries/us/data/usStates2027";
import { selectPresetBundle } from "@/lib/seeds/presetSelector";
import type { SeedPresetId } from "@/lib/constants/turnTime";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";

/** US states per preset; also registered with the seed contract. */
export const US_STATES_BY_PRESET = {
  "1953-default": states1953,
  "1979-default": states1979,
  "1991-default": states1991,
  "1999-default": states1999,
  "2007-default": states2007,
  "2019-default": states,
  "2023-default": states2023,
  "2027-default": states2027,
} as const satisfies Record<SeedPresetId, State[]>;

/**
 * Era → US-states bundle. Shared by `runCoreSeed` (full core seed) and
 * `seedStates` (targeted admin "states" reseed) so both pick the same bundle.
 */
export function selectStatesBundleForPreset(preset: string): State[] {
  return selectPresetBundle(preset, US_STATES_BY_PRESET, "regions:US");
}

export async function seedStates(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset)
    await statesCollection<Document>(db)
      .drop()
      .catch((error) => {
        logWarning("Collection drop failed (may not exist)", {
          component: "AdminSeed",
          action: "drop collection",
          metadata: { error: String(error) },
        });
      });
  const bundle = selectStatesBundleForPreset(preset);
  const ops = bundle.map((state) => {
    const { _id, ...stateData } = state;
    const update = statePopulationUpdate(stateData, reset);
    return { updateOne: { filter: { _id }, update, upsert: true } };
  });
  if (ops.length > 0) await statesCollection(db).bulkWrite(ops, { ordered: false });
  log(`Seeded ${bundle.length} states (${preset})`);
}
