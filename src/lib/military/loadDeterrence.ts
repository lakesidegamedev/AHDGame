import type { Db } from "mongodb";
import { getNuclearProgramsCollection } from "@/lib/db/collections/nuclearPrograms";
import { deterrenceScore } from "./nuclearProgram";

/** Nuclear deterrence score by country, for every country that has a usable arsenal. */
export async function loadDeterrence(db: Db): Promise<Map<string, number>> {
  const programs = await getNuclearProgramsCollection(db)
    .find({ warheads: { $gt: 0 } }, { projection: { countryId: 1, adopted: 1, warheads: 1 } })
    .toArray();
  const out = new Map<string, number>();
  for (const program of programs) {
    const score = deterrenceScore(program.adopted ?? {}, program.warheads);
    if (score > 0) out.set(String(program.countryId), score);
  }
  return out;
}
