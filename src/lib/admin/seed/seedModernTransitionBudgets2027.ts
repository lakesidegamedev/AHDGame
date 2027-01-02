import type { Db } from "mongodb";
import {
  getInitialNationalBudgetsForPreset,
  getNationalBudgetSeedConfigsForPreset,
} from "@/lib/seeds/reference/budgets";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statesCollection } from "@/lib/db/repositories/states";
import { generateStateBudgets } from "@/lib/seeds/reference/budgets";

const COUNTRY_IDS = ["HU", "PL", "RO", "BG", "RU"] as const;

/** Russia's regions get their budgets from its own seeder. */
const REGIONAL_COUNTRY_IDS = ["HU", "PL", "RO", "BG"] as const;

/** Persist only authored 2027 fiscal rows for the included transition countries, and their regions' budgets. */
export async function seedModernTransitionBudgets2027(
  db: Db,
  reset: boolean,
  preset: string,
  log: (message: string) => void
): Promise<void> {
  if (preset !== "2027-default") return;

  const authored = new Set<string>(
    getNationalBudgetSeedConfigsForPreset(preset)
      .filter((config) => (COUNTRY_IDS as readonly string[]).includes(config.countryId))
      .filter((config) => config.fiscalYear === 2027)
      .map((config) => config.countryId)
  );
  const budgets = getInitialNationalBudgetsForPreset(preset).filter((budget) =>
    authored.has(budget.countryId)
  );

  if (reset) {
    await federalBudgetCollection(db).deleteMany({ countryId: { $in: [...COUNTRY_IDS] } });
  }
  const now = new Date();
  for (const { _id, ...budget } of budgets) {
    await federalBudgetCollection(db).updateOne(
      { _id },
      { $set: { ...budget, updatedAt: now } },
      { upsert: true }
    );
  }
  const regions = await statesCollection(db)
    .find(
      { countryId: { $in: [...REGIONAL_COUNTRY_IDS] } },
      { projection: { population: 1, gdp: 1, countryId: 1 } }
    )
    .toArray();
  const stateBudgets = generateStateBudgets(
    regions.map((region) => ({
      id: region._id,
      population: region.population,
      gdp: region.gdp,
      countryId: region.countryId,
    })),
    2027
  );
  if (stateBudgets.length > 0) {
    await stateBudgetsCollection(db).bulkWrite(
      stateBudgets.map(({ _id, ...budget }) => ({
        updateOne: { filter: { _id }, update: { $set: budget }, upsert: true },
      }))
    );
  }
  log(
    `Seeded ${budgets.length} authored 2027 transition national budget(s) ` +
      `and ${stateBudgets.length} regional budget(s)`
  );
}
