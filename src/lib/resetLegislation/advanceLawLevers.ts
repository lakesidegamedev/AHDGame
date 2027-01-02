/**
 * Walk each country's law levers one turn toward its national laws and store
 * them on the national budget, where the market, company and army steps read
 * them. A country with no such law and no stored lever is never written.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import type { ResetLawProgramDocument } from "./program";
import type { ResetLawOpeningBoard } from "./rules/openingBoard";
import { LAW_LEVER_FAMILY_IDS, lawLeverTargets, stepLawLevers } from "./rules/lawLevers";
import { openingChoice1991 } from "./rules/reviewCatalog";

export async function advanceLawLevers(
  db: Db,
  worldId: string | null | undefined,
  turn: number
): Promise<{ countries: number }> {
  if (!worldId) return { countries: 0 };
  const programs = await resetLawProgramsCollection<ResetLawProgramDocument>(db)
    .find(
      {
        worldId,
        scope: "national",
        familyId: { $in: [...LAW_LEVER_FAMILY_IDS] },
        effectiveTurn: { $lte: turn },
      },
      { projection: { country: 1, familyId: 1, choice: 1 } }
    )
    .toArray();
  const countries = [...new Set(programs.map((program) => program.country))];
  const [boards, budgets] = await Promise.all([
    countries.length
      ? resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db)
          .find(
            { worldId, scope: "national", countryId: { $in: countries } },
            {
              projection: {
                countryId: 1,
                ...Object.fromEntries(
                  LAW_LEVER_FAMILY_IDS.map((familyId) => [`references.${familyId}`, 1])
                ),
              },
            }
          )
          .toArray()
      : [],
    federalBudgetCollection(db)
      .find(
        { $or: [nationalBudgetCountryFilter(countries), { lawLevers: { $exists: true } }] },
        { projection: { countryId: 1, lawLevers: 1 } }
      )
      .toArray(),
  ]);
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  for (const stored of budgets) {
    const { countryId } = withNationalBudgetCountry(stored);
    // A re-run of the same turn must not take a second step.
    if ((stored.lawLevers?.turn ?? -1) >= turn) continue;
    const references = boards.find((board) => board.countryId === countryId)?.references ?? {};
    const targets = lawLeverTargets({
      enacted: Object.fromEntries(
        programs
          .filter((program) => program.country === countryId)
          .map((program) => [program.familyId, program.choice])
      ),
      opening: Object.fromEntries(
        LAW_LEVER_FAMILY_IDS.map((familyId) => [
          familyId,
          references[familyId] ? openingChoice1991(references[familyId]) : undefined,
        ])
      ),
    });
    ops.push({
      updateOne: {
        filter: { _id: stored._id },
        update: {
          $set: { lawLevers: { ...stepLawLevers(stored.lawLevers ?? {}, targets), turn } },
        },
      },
    });
  }
  if (ops.length) await federalBudgetCollection(db).bulkWrite(ops, { ordered: false });
  return { countries: ops.length };
}
