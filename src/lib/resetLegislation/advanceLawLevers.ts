/**
 * Walk each country's and region's law levers one turn toward its enacted laws
 * and store them on the national or state budget, where the market, company,
 * and army steps read them. A jurisdiction with no such law and no stored lever
 * is never written.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import type { ResetLawProgramDocument } from "./program";
import type { ResetLawOpeningBoard } from "./rules/openingBoard";
import {
  LAW_LEVER_FAMILY_IDS,
  lawLeverTargets,
  stepLawLevers,
  type LawLevers,
} from "./rules/lawLevers";
import { openingChoice1991 } from "./rules/reviewCatalog";

const referenceProjection = Object.fromEntries(
  LAW_LEVER_FAMILY_IDS.map((familyId) => [`references.${familyId}`, 1])
);

function openingChoicesFromBoard(
  board: Pick<ResetLawOpeningBoard, "references"> | undefined
): Record<string, string | undefined> {
  const references = board?.references ?? {};
  return Object.fromEntries(
    LAW_LEVER_FAMILY_IDS.map((familyId) => [
      familyId,
      references[familyId] ? openingChoice1991(references[familyId]) : undefined,
    ])
  );
}

export async function advanceLawLevers(
  db: Db,
  worldId: string | null | undefined,
  turn: number,
  options?: {
    onLeversResolved?: (resolved: {
      byCountry: Map<string, Partial<LawLevers>>;
      byState: Map<string, Partial<LawLevers>>;
    }) => void;
  }
): Promise<{ countries: number; regions: number }> {
  if (!worldId) return { countries: 0, regions: 0 };
  const programs = await resetLawProgramsCollection<ResetLawProgramDocument>(db)
    .find(
      {
        worldId,
        scope: { $in: ["national", "regional"] },
        familyId: { $in: [...LAW_LEVER_FAMILY_IDS] },
        effectiveTurn: { $lte: turn },
      },
      { projection: { country: 1, scope: 1, regionId: 1, familyId: 1, choice: 1 } }
    )
    .toArray();
  const nationalPrograms = programs.filter((program) => program.scope !== "regional");
  const regionalPrograms = programs.filter(
    (program): program is ResetLawProgramDocument & { regionId: string } =>
      program.scope === "regional" && Boolean(program.regionId)
  );
  const countries = [...new Set(nationalPrograms.map((program) => program.country))];
  const regionIds = [...new Set(regionalPrograms.map((program) => program.regionId))];
  const boardFilters = [
    ...(countries.length ? [{ scope: "national" as const, countryId: { $in: countries } }] : []),
    ...(regionIds.length ? [{ scope: "regional" as const, regionId: { $in: regionIds } }] : []),
  ];
  const stateBudgetFilter = regionIds.length
    ? { $or: [{ _id: { $in: regionIds } }, { lawLevers: { $exists: true } }] }
    : { lawLevers: { $exists: true } };

  const [boards, federalBudgets, stateBudgets] = await Promise.all([
    boardFilters.length
      ? resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db)
          .find(
            { worldId, $or: boardFilters },
            { projection: { countryId: 1, scope: 1, regionId: 1, ...referenceProjection } }
          )
          .toArray()
      : [],
    federalBudgetCollection(db)
      .find(
        { $or: [nationalBudgetCountryFilter(countries), { lawLevers: { $exists: true } }] },
        { projection: { countryId: 1, lawLevers: 1 } }
      )
      .toArray(),
    stateBudgetsCollection(db)
      .find(stateBudgetFilter, { projection: { _id: 1, stateId: 1, countryId: 1, lawLevers: 1 } })
      .toArray(),
  ]);

  const nationalBoardByCountry = new Map<string, ResetLawOpeningBoard>();
  const regionalBoardByKey = new Map<string, ResetLawOpeningBoard>();
  for (const board of boards) {
    if (board.scope === "regional" && board.regionId) {
      regionalBoardByKey.set(`${board.countryId}:${board.regionId}`, board);
    } else {
      nationalBoardByCountry.set(board.countryId, board);
    }
  }

  const nationalByCountry = new Map<string, ResetLawProgramDocument[]>();
  for (const program of nationalPrograms) {
    const list = nationalByCountry.get(program.country) ?? [];
    list.push(program);
    nationalByCountry.set(program.country, list);
  }
  const regionalByKey = new Map<string, ResetLawProgramDocument[]>();
  for (const program of regionalPrograms) {
    const key = `${program.country}:${program.regionId}`;
    const list = regionalByKey.get(key) ?? [];
    list.push(program);
    regionalByKey.set(key, list);
  }

  const resolvedByCountry = new Map<string, Partial<LawLevers>>();
  const federalOps: AnyBulkWriteOperation<FederalBudget>[] = [];
  for (const stored of federalBudgets) {
    const { countryId } = withNationalBudgetCountry(stored);
    // A re-run of the same turn must not take a second step.
    if ((stored.lawLevers?.turn ?? -1) >= turn) {
      if (stored.lawLevers) resolvedByCountry.set(countryId, stored.lawLevers);
      continue;
    }
    const countryPrograms = nationalByCountry.get(countryId) ?? [];
    const targets = lawLeverTargets({
      enacted: Object.fromEntries(countryPrograms.map((p) => [p.familyId, p.choice])),
      opening: openingChoicesFromBoard(nationalBoardByCountry.get(countryId)),
    });
    const nextLevers = stepLawLevers(stored.lawLevers ?? {}, targets);
    resolvedByCountry.set(countryId, nextLevers);
    federalOps.push({
      updateOne: {
        filter: { _id: stored._id },
        update: {
          $set: { lawLevers: { ...nextLevers, turn } },
        },
      },
    });
  }

  const resolvedByState = new Map<string, Partial<LawLevers>>();
  const stateOps: AnyBulkWriteOperation<StateBudget>[] = [];
  for (const stored of stateBudgets) {
    const regionId = stored.stateId ?? String(stored._id);
    if ((stored.lawLevers?.turn ?? -1) >= turn) {
      if (stored.lawLevers) resolvedByState.set(regionId, stored.lawLevers);
      continue;
    }
    const countryId = stored.countryId ?? "US";
    const key = `${countryId}:${regionId}`;
    const regionPrograms = regionalByKey.get(key) ?? [];
    if (regionPrograms.length === 0 && !stored.lawLevers) continue;
    const targets = lawLeverTargets({
      enacted: Object.fromEntries(regionPrograms.map((p) => [p.familyId, p.choice])),
      opening: openingChoicesFromBoard(regionalBoardByKey.get(key)),
    });
    const nextLevers = stepLawLevers(stored.lawLevers ?? {}, targets);
    resolvedByState.set(regionId, nextLevers);
    stateOps.push({
      updateOne: {
        filter: { _id: stored._id, ...(stored.countryId ? { countryId: stored.countryId } : {}) },
        update: {
          $set: { lawLevers: { ...nextLevers, turn } },
        },
      },
    });
  }

  await Promise.all([
    federalOps.length
      ? federalBudgetCollection(db).bulkWrite(federalOps, { ordered: false })
      : null,
    stateOps.length ? stateBudgetsCollection(db).bulkWrite(stateOps, { ordered: false }) : null,
  ]);
  options?.onLeversResolved?.({ byCountry: resolvedByCountry, byState: resolvedByState });
  return { countries: federalOps.length, regions: stateOps.length };
}
