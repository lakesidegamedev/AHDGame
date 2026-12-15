import { connectDb, closeDb } from "../utils/db";
import {
  getInitialNationalBudgetsForPreset,
  generateCountryOwnedSeedData,
  generateStateBudgets,
} from "../seeds/budgets";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { Counter } from "@/lib/db/types/counter";
import type { State } from "@/lib/db/types/state";
import type { FederalBudget, StateBudget } from "../../src/lib/db/types/budget";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { isKnownPreset } from "@/lib/seeds/presetSelector";

function validatePreset(preset: string): string {
  if (!isKnownPreset(preset)) throw new Error(`Unknown seed preset "${preset}"`);
  return preset;
}

export async function seedBudgets(override = process.env.SEED_PRESET) {
  const explicitPreset = override === undefined ? undefined : validatePreset(override);
  const db = await connectDb();

  try {
    const preset = explicitPreset ?? validatePreset(await getGameStatePresetOrDefault(db));
    const nationalBudgets = getInitialNationalBudgetsForPreset(preset);

    // Seed national budgets
    for (const { _id, ...budget } of nationalBudgets) {
      await db
        .collection<FederalBudget>("federalBudget")
        .updateOne({ _id }, { $set: { ...budget, updatedAt: new Date() } }, { upsert: true });
    }
    console.log(`${nationalBudgets.length} national budgets seeded`);

    // Get states for state budget seeding
    const states = await db.collection<State>("states").find({}).toArray();
    if (states.length === 0) {
      console.log("No states found - skipping state budgets. Run state seeding first.");
    } else {
      const stateData = states.map((s) => ({
        id: String(s._id),
        population: s.population || 1000000,
        gdp: s.gdp || (s.population || 1000000) * 50000 * 2.5,
        countryId: s.countryId,
      }));

      const countryFiscalYears = new Map(
        nationalBudgets.map(({ countryId, fiscalYear }) => [countryId, fiscalYear])
      );
      const fallbackFiscalYear = getStartingYearForPreset(preset);
      const statesByFiscalYear = new Map<number, typeof stateData>();
      for (const state of stateData) {
        const fiscalYear = countryFiscalYears.get(state.countryId ?? "US") ?? fallbackFiscalYear;
        const group = statesByFiscalYear.get(fiscalYear);
        if (group) group.push(state);
        else statesByFiscalYear.set(fiscalYear, [state]);
      }

      const stateBudgets = [...statesByFiscalYear].flatMap(([fiscalYear, group]) =>
        generateStateBudgets(group, fiscalYear)
      );
      for (const { _id, ...budget } of stateBudgets) {
        await db
          .collection<StateBudget>("stateBudgets")
          .updateOne({ _id }, { $set: budget }, { upsert: true });
      }
      console.log(`${stateBudgets.length} state budgets seeded`);

      const countryOwnedSeedData = generateCountryOwnedSeedData(stateData, preset);
      for (const entry of countryOwnedSeedData) {
        const { _id: corporationId, ...corporation } = entry.corporation;
        await db
          .collection<Corporation>("corporations")
          .updateOne({ _id: corporationId }, { $set: corporation }, { upsert: true });

        for (const { _id, ...sector } of entry.sectors) {
          await db.collection<CorporateSector>("corporateSectors").updateOne(
            {
              corporationId,
              stateId: sector.stateId,
              sectorType: sector.sectorType,
            },
            { $set: sector, $setOnInsert: { _id } },
            { upsert: true }
          );
        }
      }
      if (countryOwnedSeedData.length > 0) {
        console.log(`${countryOwnedSeedData.length} country-owned public corporations seeded`);
        // Ensure player-created corporations get sequential IDs above reserved public corp range
        await db
          .collection<Counter>("counters")
          .updateOne({ _id: "corporation" }, { $max: { seq: 900_002 } }, { upsert: true });
      }
    }

    // Create indexes
    await db
      .collection("enactedLaws")
      .createIndex({ scope: 1, stateId: 1, repealedAt: 1 })
      .catch(() => {});
    await db
      .collection("stateBudgets")
      .createIndex({ stateId: 1 })
      .catch(() => {});
    console.log("Indexes created");

    console.log("Budget seeding complete!");
  } finally {
    await closeDb();
  }
}

if (require.main === module) {
  seedBudgets().catch((err) => {
    console.error("Seeding failed:", err);
    process.exit(1);
  });
}
