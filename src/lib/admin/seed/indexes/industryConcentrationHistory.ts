import type { Db } from "mongodb";
import { INDUSTRY_CONCENTRATION_HISTORY } from "@/lib/mechanicalLaws/concentrationHistory";
import { ensureIndex } from "./helpers";

export async function seedIndustryConcentrationHistoryIndexes(db: Db, log: (msg: string) => void) {
  log("Industry concentration history indexes:");

  await ensureIndex(
    db,
    INDUSTRY_CONCENTRATION_HISTORY,
    { turn: 1, countryId: 1, sectorType: 1 },
    { unique: true, background: true, name: "industryConcentrationHistory_turn_country_sector" },
    log
  );

  await ensureIndex(
    db,
    INDUSTRY_CONCENTRATION_HISTORY,
    { countryId: 1, turn: -1 },
    { background: true, name: "industryConcentrationHistory_country_turn" },
    log
  );

  log("Industry concentration history indexes ensured");
}
