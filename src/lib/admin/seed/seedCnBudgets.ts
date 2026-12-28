import type { Db } from "mongodb";
import { seedCountryBudgets } from "./seedCountryBudgets";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { upsertCountryOwnedCorpEntries } from "./upsertCountryOwnedCorps";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { rpRegionIdForSource } from "@/lib/world/rp/rpModeManifest";

export async function seedCnBudgets(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  return seedCountryBudgets(db, reset, log, preset, {
    countryId: "CN",
    fiscalYearFallback: 2023,
    legacyRegionalBudgetIds: [
      "NORTHEAST",
      "NORTH",
      "EAST",
      "CENTRAL",
      "SOUTH",
      "SOUTHWEST",
      "NORTHWEST",
    ],
    seedCorporations: async (statesForBudgets) => {
      const { generateCountryOwnedSeedData } = await import("@/lib/seeds/reference/budgets");
      // When commandEconomyEnabled is on AND CN is in its fully-command era,
      // the CN seed splits into one SOE per commanding-height sector.
      // Dual-track / market eras and flag-off are unaffected.
      const [gameConfig, gameState] = await Promise.all([
        gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { commandEconomyEnabled: 1 } }
        ),
        gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(db)
          .findOne({ _id: "current" }, { projection: { regionMode: 1 } })
          .catch(() => null),
      ]);
      const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;
      const isRpMode = gameState?.regionMode === "rp";

      const countryOwnedSeedData = generateCountryOwnedSeedData(
        statesForBudgets,
        preset,
        commandEconomyEnabled,
        log
      );
      const cnCorpData = countryOwnedSeedData
        .filter((entry) => countryHasFeature("cnAdmin", entry.corporation.countryOwnerId))
        .map((entry) => {
          if (!isRpMode) return entry;
          const ownerId = entry.corporation.countryOwnerId as string;
          const headquartersState =
            rpRegionIdForSource(ownerId, entry.corporation.headquartersState) ??
            entry.corporation.headquartersState;
          return {
            ...entry,
            corporation: { ...entry.corporation, headquartersState },
            sectors: entry.sectors.map((sector) => ({
              ...sector,
              stateId: rpRegionIdForSource(ownerId, sector.stateId) ?? sector.stateId,
            })),
          };
        });
      await upsertCountryOwnedCorpEntries(db, "CN", cnCorpData);
      if (cnCorpData.length > 0) {
        const cnSectorCount = cnCorpData.reduce((n, e) => n + e.sectors.length, 0);
        const cnSoeCount = cnCorpData.filter((e) => e.corporation.soe).length;
        log(
          cnSoeCount > 0
            ? `Seeded 1 CN sovereign issuer + ${cnSoeCount} state enterprise(s) with ${cnSectorCount} owned producing sector(s)`
            : `Seeded ${cnCorpData.length} CN sovereign issuer setup(s)`
        );
      }
    },
  });
}
