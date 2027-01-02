import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshPlantsGameConfigUpdate, RETIRED_GAME_CONFIG_UNSET } from "./freshWorldConfig";

/** Every place a switch has to appear before a world can store it or a turn can read it. */
const SWITCH_SURFACES = [
  "src/lib/db/types/gameConfig.ts",
  "src/lib/db/types/producerGameConfig.ts",
  "src/lib/seeds/reference/gameConfig.ts",
  "src/lib/seeds/reference/featureFlagDefaults.ts",
  "src/lib/turn/corporation/gameConfigProjection.ts",
  "src/lib/turn/corporation/producerStageEnv.ts",
  "src/lib/turn/commodityPriceTurn.ts",
  "src/lib/turn/treasuryTurn.ts",
  "src/lib/turn/nppCorporationBehavior.ts",
  "src/lib/corporations/commands/sectorOperations/capacityBuildBatchContext.ts",
  "src/lib/api/commands/admin/config/market/handlers.ts",
];

describe("retired economy switches", () => {
  const retired = Object.keys(RETIRED_GAME_CONFIG_UNSET);

  it.each(SWITCH_SURFACES)("stay out of %s", (file) => {
    const source = readFileSync(path.resolve(process.cwd(), file), "utf8");
    expect(retired.filter((name) => source.includes(name))).toEqual([]);
  });

  it("are cleared from a world when its economy is reset", () => {
    expect(Object.keys(freshPlantsGameConfigUpdate().$unset ?? {})).toEqual(
      expect.arrayContaining(retired)
    );
  });
});
