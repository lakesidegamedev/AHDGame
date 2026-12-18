import type { Db } from "mongodb";
import type { LegislationType } from "@/lib/db/types/legislation";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetRegionalOpeningBoardsCollection } from "@/lib/db/repositories/resetRegionalOpeningBoards";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { resetLawFamilies } from "@/lib/resetLegislation/catalog";
import type { ResetLawOpeningBoard } from "@/lib/resetLegislation/rules/openingBoard";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import {
  enactedLawFundingControl,
  openingLawFundingControl,
} from "@/lib/resetLegislation/rules/fundingControl";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  fundedProgramCategory,
  externalSupplyProgram,
  type SupplyBudgetLine,
} from "./rules/programFunding";
import { resolveAppropriationsStartTurn } from "./runtimeFlag";

type Owner = { programId: string; protected: boolean };
export interface SupplySources {
  owners: Map<string, Map<string, Owner>>;
  types: Map<string, LegislationType>;
  newPrograms: Map<string, SupplyBudgetLine[]>;
  superseded: Map<string, Set<string>>;
  appropriationsActive?: boolean;
}

export interface LoadSupplySourcesOptions {
  /** Also load v2 replacement allocations & superseded sources when appropriations are off. */
  includeV2Programs?: boolean;
}

/** Resolve the fiscal owner of each legacy charge once for all budgets in a turn pass. */
export async function loadSupplySources(
  db: Db,
  scope: "national" | "regional",
  options?: LoadSupplySourcesOptions
): Promise<SupplySources | null> {
  const appropriationsActive = (await resolveAppropriationsStartTurn(db)) !== null;
  if (!appropriationsActive && (!options?.includeV2Programs || scope !== "national")) {
    return null;
  }
  const [world, types] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          resetWorldId: 1,
          preset: 1,
          legislationSystemVersion: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
          currentTurn: 1,
        },
      }
    ),
    appropriationsActive
      ? legislationTypesCollection(db)
          .find(
            {},
            {
              projection: {
                budgetCategory: 1,
                "administration.fundingSemantics": 1,
                "policyOptions.id": 1,
                "policyOptions.implementation.fundingSemantics": 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const sources: SupplySources = {
    owners: new Map(),
    newPrograms: new Map(),
    superseded: new Map(),
    types: new Map(types.map((type) => [type._id, type])),
    appropriationsActive,
  };
  const countryIds = RESET_V2_COUNTRIES.filter((c) => {
    const version = resetSystemVersionsForCountry(world, RESET_V2_READY, c);
    return version.legislation === "v2" || (scope === "national" && version.cabinet === "v2");
  });
  if (!world?.resetWorldId || !countryIds.length) {
    return appropriationsActive ? sources : null;
  }
  const filter = { worldId: world.resetWorldId, countryId: { $in: countryIds } };
  const [national, regional, programs] = await Promise.all([
    appropriationsActive && scope === "national"
      ? resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db)
          .find(
            { ...filter, scope },
            {
              projection: {
                countryId: 1,
                ...Object.fromEntries(
                  resetLawFamilies.flatMap((family) =>
                    ["sourceId", "fiscalRole", "annualBooked", "replacementRestriction"].map(
                      (key) => [`references.${family.id}.sourceComponents.${key}`, 1]
                    )
                  )
                ),
              },
            }
          )
          .toArray()
      : [],
    appropriationsActive && scope === "regional"
      ? resetRegionalOpeningBoardsCollection<ResetRegionalOpeningBoard>(db)
          .find(filter, {
            projection: {
              countryId: 1,
              regionId: 1,
              allocatedClaims: 1,
            },
          })
          .toArray()
      : [],
    resetLawProgramsCollection<ResetLawProgramDocument>(db)
      .find(
        {
          worldId: world.resetWorldId,
          country: { $in: countryIds },
          scope,
          effectiveTurn: { $lte: (world.currentTurn ?? 0) + 1 },
        },
        {
          projection: {
            country: 1,
            regionId: 1,
            familyId: 1,
            choice: 1,
            annualAgencyAllocation: 1,
            supersededSourceIds: 1,
          },
        }
      )
      .toArray(),
  ]);
  const replacements = new Map(
    programs.map((p) => [`${p.country}:${p.regionId ?? ""}:${p.familyId}`, p])
  );
  function record(
    country: ResetLawOpeningBoard["countryId"],
    region: string,
    sourceId: string,
    familyId: string,
    annualBooked: number,
    protectedTransfer = false
  ) {
    const current = replacements.get(`${country}:${region}:${familyId}`);
    const control = current
      ? enactedLawFundingControl({
          familyId,
          choice: current.choice,
          annualAllocation: current.annualAgencyAllocation,
        })
      : openingLawFundingControl({
          country,
          familyId,
          annualAllocation: Math.max(0, Math.round(annualBooked)),
        });
    const key = region ? `${country}:${region}` : country;
    const owners = sources.owners.get(key) ?? new Map<string, Owner>();
    owners.set(sourceId, {
      programId: familyId,
      protected: protectedTransfer || control === "required" || control === "externally_settled",
    });
    sources.owners.set(key, owners);
  }
  for (const board of national) {
    for (const [familyId, ref] of Object.entries(board.references ?? {})) {
      for (const source of ref.sourceComponents ?? []) {
        if (source.fiscalRole === "single-booked-owner")
          record(
            board.countryId,
            "",
            source.sourceId,
            familyId,
            source.annualBooked,
            source.replacementRestriction === "protected-transfer"
          );
      }
    }
  }
  for (const board of regional) {
    for (const claim of board.allocatedClaims)
      record(board.countryId, board.regionId, claim.sourceId, claim.familyId, claim.annualBooked);
  }
  for (const program of programs) {
    if (scope !== "national" || externalSupplyProgram(program.familyId)) continue;
    const control = enactedLawFundingControl({
      familyId: program.familyId,
      choice: program.choice,
      annualAllocation: program.annualAgencyAllocation,
    });
    const superseded = sources.superseded.get(program.country) ?? new Set<string>();
    for (const id of program.supersededSourceIds ?? []) superseded.add(id);
    sources.superseded.set(program.country, superseded);
    if (control === "no_separate_allocation" || !program.annualAgencyAllocation) continue;
    const lines = sources.newPrograms.get(program.country) ?? [];
    lines.push({
      programId: program.familyId,
      category: fundedProgramCategory(program.familyId),
      protected: control !== "adjustable",
      annual: program.annualAgencyAllocation,
    });
    sources.newPrograms.set(program.country, lines);
  }
  return sources;
}
