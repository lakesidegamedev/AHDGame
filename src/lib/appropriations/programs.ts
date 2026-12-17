import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { statesCollection } from "@/lib/db/repositories/states";
import { latestRegionalPoliciesByType } from "@/lib/governmentFinance/regionalProgramClaims";
import { computeRegionalSpendingByCategory } from "@/lib/budget/regionalSpending";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { resetRegionalOpeningBoardsCollection } from "@/lib/db/repositories/resetRegionalOpeningBoards";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import type { ResetLawOpeningBoard } from "@/lib/resetLegislation/rules/openingBoard";
import type { ResetDepartmentAccountSnapshot } from "@/lib/resetFinance/rules/liveDepartmentAccount";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import {
  activeDepartmentProgramFamilyIds,
  activeDepartmentProgramFundingControl,
} from "@/lib/resetCabinet/rules/programRoster";
import {
  enactedLawFundingControl,
  openingLawFundingControl,
} from "@/lib/resetLegislation/rules/fundingControl";
import {
  isResetV2Country,
  resetSystemVersionsForCountry,
  type ResetV2Country,
} from "@/lib/resetVersions/rules";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  externalSupplyProgram,
  legacyProgramProtected,
  regionalSupplyLine,
  residualSupplyCategories,
  standingSupplyCategory,
  type SupplyBudgetLine,
} from "./rules/programFunding";
import type { SupplyProgram } from "./rules";
import { nationalAnnualSecurityProgram } from "@/lib/countries/us/appropriations";
import { usesNationalOmnibus } from "./rules/countryBudgetProfile";

export interface SupplyScope {
  countryId: CountryId;
  stateId?: string;
}
export interface DocketProgram extends SupplyProgram {
  title: string;
}

async function legacyPrograms(db: Db, scope: SupplyScope): Promise<DocketProgram[]> {
  const country =
    scope.countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryId: "US" }, { countryId: { $exists: false } }] }
      : { countryId: scope.countryId };
  const laws = await enactedLawsCollection(db)
    .find(
      {
        ...country,
        scope: scope.stateId ? "state" : "national",
        ...(scope.stateId ? { stateId: scope.stateId } : {}),
        repealedAt: { $exists: false },
      },
      {
        projection: {
          legislationTypeId: 1,
          title: 1,
          budgetCategory: 1,
          budgetCost: 1,
          isGrant: 1,
          annualCostUsd: 1,
          gdpPerCapitaMultiplier: 1,
          annualCostPerCapita: 1,
          gdpCostFraction: 1,
          incomeCostFraction: 1,
          costModelV2: 1,
          policyOptionIndex: 1,
          enactedAt: 1,
        },
      }
    )
    .sort({ enactedAt: -1 })
    .toArray();
  const policies = scope.stateId
    ? latestRegionalPoliciesByType(
        await statePoliciesCollection(db)
          .find(
            {
              stateId: scope.stateId,
              scope: { $ne: "national" },
              $or: [{ countryId: scope.countryId }, { countryId: { $exists: false } }],
            },
            {
              projection: {
                countryId: 1,
                legislationTypeId: 1,
                policyOptionIndex: 1,
                policyOptionId: 1,
                enactedTurn: 1,
                enactedAt: 1,
              },
            }
          )
          .toArray()
      )
    : [];
  const types = await legislationTypesCollection(db)
    .find(
      {
        _id: {
          $in: [
            ...laws.map((l) => l.legislationTypeId),
            ...policies.map((p) => p.legislationTypeId),
          ],
        },
      },
      {
        projection: {
          budgetCategory: 1,
          policyDomain: 1,
          name: 1,
          countryScope: 1,
          isGrant: 1,
          "policyOptions.id": 1,
          "policyOptions.name": 1,
          "policyOptions.annualCostPerCapita": 1,
          "policyOptions.costModelV2": 1,
          "policyOptions.implementation.fundingSemantics": 1,
          "administration.fundingSemantics": 1,
        },
      }
    )
    .toArray();
  const byId = new Map(types.map((type) => [type._id, type]));
  const programs = new Map<string, DocketProgram>();
  const seen = new Set<string>();
  const grants = new Set<string>();
  for (const law of laws) {
    if (seen.has(law.legislationTypeId)) continue;
    seen.add(law.legislationTypeId);
    if (law.isGrant || byId.get(law.legislationTypeId)?.isGrant) {
      grants.add(law.legislationTypeId);
      continue;
    }
    const cost = [
      law.annualCostUsd,
      law.budgetCost,
      law.annualCostPerCapita,
      law.gdpPerCapitaMultiplier,
      law.gdpCostFraction,
      law.incomeCostFraction,
      law.costModelV2?.gdpCostFraction,
      law.costModelV2?.incomeCostFraction,
    ];
    if (!cost.some((value) => typeof value === "number" && value > 0)) continue;
    const type = byId.get(law.legislationTypeId);
    const nationalAnnual =
      usesNationalOmnibus(scope) &&
      nationalAnnualSecurityProgram(law.legislationTypeId, scope.countryId);
    if (
      !nationalAnnual &&
      externalSupplyProgram(law.legislationTypeId, law.budgetCategory ?? type?.budgetCategory)
    )
      continue;
    const semantics =
      type?.policyOptions?.[law.policyOptionIndex ?? -1]?.implementation?.fundingSemantics ??
      type?.administration?.fundingSemantics;
    programs.set(law.legislationTypeId, {
      programId: law.legislationTypeId,
      title: law.title,
      protected:
        !nationalAnnual &&
        legacyProgramProtected(
          law.legislationTypeId,
          law.budgetCategory ?? type?.budgetCategory,
          semantics
        ),
    });
  }
  if (scope.stateId && policies.length) {
    const region = await statesCollection(db).findOne(
      { _id: scope.stateId, countryId: scope.countryId },
      { projection: { gdp: 1, population: 1 } }
    );
    for (const policy of policies) {
      const id = policy.legislationTypeId;
      const type = byId.get(id);
      const law = getLaw(id);
      const policyCountry = policy.countryId ?? type?.countryScope ?? law?.countryId;
      if (String(policyCountry ?? "").toUpperCase() !== scope.countryId) continue;
      if (grants.has(id) || type?.isGrant) continue;
      const category = type?.budgetCategory ?? type?.policyDomain;
      if (!region) continue;
      programs.delete(id);
      if (externalSupplyProgram(id, category)) continue;
      const cost = computeRegionalSpendingByCategory({
        policies: [policy],
        legTypes: type ? [type] : [],
        countryId: scope.countryId,
        regionGdp: (region.gdp ?? 0) * 1e6,
        regionPopulation: region.population ?? 0,
      });
      if (!Object.values(cost).some((amount) => amount > 0)) continue;
      const option =
        type?.policyOptions?.find((o) => o.id === policy.policyOptionId) ??
        type?.policyOptions?.[policy.policyOptionIndex];
      programs.set(id, {
        programId: id,
        title: type?.name ?? law?.title ?? id,
        protected: legacyProgramProtected(
          id,
          category,
          option?.implementation?.fundingSemantics ?? type?.administration?.fundingSemantics
        ),
      });
    }
  }
  return [...programs.values()];
}

async function reviewedPrograms(
  db: Db,
  scope: SupplyScope & { countryId: ResetV2Country },
  worldId: string,
  turn: number,
  useDepartmentAccounts: boolean
): Promise<DocketProgram[]> {
  const { countryId, stateId } = scope;
  const laws = await resetLawProgramsCollection<ResetLawProgramDocument>(db)
    .find(
      {
        worldId,
        country: countryId,
        scope: stateId ? "regional" : "national",
        ...(stateId ? { regionId: stateId } : {}),
        effectiveTurn: { $lte: turn },
      },
      {
        projection: {
          country: 1,
          scope: 1,
          familyId: 1,
          choice: 1,
          fundingAccountId: 1,
          annualAgencyAllocation: 1,
          titleSnapshot: 1,
        },
      }
    )
    .toArray();
  const rows = new Map<string, DocketProgram>();
  function add(id: string, title: string | undefined, control: string) {
    if (control === "required" || control === "adjustable")
      rows.set(id, {
        programId: id,
        title: title ?? resetLawFamilyById(id)?.title ?? id,
        protected: control === "required",
      });
  }
  const byFamily = new Map(laws.map((law) => [law.familyId, law]));
  if (stateId) {
    const board = await resetRegionalOpeningBoardsCollection<ResetRegionalOpeningBoard>(db).findOne(
      { worldId, countryId, regionId: stateId },
      { projection: { countryId: 1, allocatedClaims: 1 } }
    );
    for (const claim of board?.allocatedClaims ?? [])
      if (board && !byFamily.has(claim.familyId))
        add(
          claim.familyId,
          undefined,
          openingLawFundingControl({
            country: board.countryId,
            familyId: claim.familyId,
            annualAllocation: Math.round(claim.annualBooked),
          })
        );
  } else if (!useDepartmentAccounts) {
    const board = await resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db).findOne(
      { worldId, countryId, scope: "national" },
      { projection: { references: 1 } }
    );
    for (const [id, reference] of Object.entries(board?.references ?? {})) {
      if (byFamily.has(id)) continue;
      const charged = reference.sourceComponents.filter(
        (source) => source.fiscalRole === "single-booked-owner" && source.annualBooked > 0
      );
      const annualAllocation = Math.round(
        charged.reduce((total, source) => total + source.annualBooked, 0)
      );
      const control = openingLawFundingControl({
        country: countryId,
        familyId: id,
        annualAllocation,
      });
      const protectedTransfer =
        charged.length > 0 &&
        charged.every((source) => source.replacementRestriction === "protected-transfer");
      add(id, undefined, protectedTransfer && control === "adjustable" ? "required" : control);
    }
  } else {
    const accounts = await resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db)
      .find(
        { worldId, countryId, externallySettled: { $ne: true } },
        { projection: { countryId: 1, familyAnnualDemand: 1 } }
      )
      .toArray();
    for (const account of accounts)
      for (const id of activeDepartmentProgramFamilyIds(account, laws))
        add(
          id,
          byFamily.get(id)?.titleSnapshot,
          activeDepartmentProgramFundingControl(account, id, laws)
        );
  }
  if (stateId || !useDepartmentAccounts) {
    for (const law of laws) {
      add(
        law.familyId,
        law.titleSnapshot,
        enactedLawFundingControl({
          familyId: law.familyId,
          choice: law.choice,
          annualAllocation: law.annualAgencyAllocation,
        })
      );
    }
  }
  return [...rows.values()];
}

function servicesTitle(category: string) {
  const words = category.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words === "other" ? "Other existing public services" : `Existing ${words} services`;
}

async function addBudgetPrograms(
  db: Db,
  scope: SupplyScope,
  programs: DocketProgram[],
  fallbackSupplyPrograms?: readonly SupplyBudgetLine[]
) {
  const byId = new Map(programs.map((program) => [program.programId, program]));
  let byCategory: Record<string, number> = {};
  let lines: SupplyBudgetLine[] = [];
  if (scope.stateId) {
    const filter = { _id: scope.stateId, countryId: scope.countryId };
    const region = await regionalBudgetsCollection(db).findOne(filter, {
      projection: { enactedBillCosts: 1, programSettlements: 1 },
    });
    if (region) {
      lines = Object.values(region.programSettlements ?? {}).map(regionalSupplyLine);
      const assigned = lines.reduce((total, line) => total + line.annual, 0);
      if (Math.round(region.enactedBillCosts - assigned) > 0) {
        byId.set("regionalOperations", {
          programId: "regionalOperations",
          title: "Existing regional operations",
          protected: false,
        });
      }
    } else {
      const state = await stateBudgetsCollection(db).findOne(filter, {
        projection: {
          "authorizedSpending.byCategory": 1,
          "spending.byCategory": 1,
          regionalProgramSettlements: 1,
        },
      });
      byCategory = state?.authorizedSpending?.byCategory ?? state?.spending?.byCategory ?? {};
      lines = Object.values(state?.regionalProgramSettlements ?? {}).map(regionalSupplyLine);
    }
  } else {
    const budget = await federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(scope.countryId) },
      { projection: { "spending.byCategory": 1, "spending.supplyPrograms": 1 } }
    );
    byCategory = budget?.spending?.byCategory ?? {};
    lines =
      budget?.spending?.supplyPrograms && budget.spending.supplyPrograms.length > 0
        ? budget.spending.supplyPrograms
        : fallbackSupplyPrograms
          ? [...fallbackSupplyPrograms]
          : [];
  }
  for (const line of lines) {
    if (
      line.annual <= 0 ||
      byId.has(line.programId) ||
      externalSupplyProgram(line.programId, line.category)
    )
      continue;
    // Reviewed choices and statutory titles come from the current law, while opening services are booked directly.
    if (!line.programId.startsWith("opening-services:")) continue;
    byId.set(line.programId, {
      programId: line.programId,
      title: servicesTitle(line.category),
      protected: line.protected,
    });
  }
  // A stale budget may still carry a superseded law. Only offer the remainder that settlement actually funds.
  for (const [category, amount] of Object.entries(residualSupplyCategories(byCategory, lines))) {
    if (Math.round(amount) <= 0 || byId.has(category) || externalSupplyProgram(category, category))
      continue;
    byId.set(category, {
      programId: category,
      title: servicesTitle(category),
      protected: standingSupplyCategory(category),
    });
  }
  return [...byId.values()];
}

export async function loadSupplyPrograms(
  db: Db,
  scope: SupplyScope,
  turn: number,
  fallbackSupplyPrograms?: readonly SupplyBudgetLine[]
) {
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        resetWorldId: 1,
        metricsSystemVersion: 1,
        legislationSystemVersion: 1,
        cabinetSystemVersion: 1,
        resetVersionSeeds: 1,
        preset: 1,
      },
    }
  );
  const versions = resetSystemVersionsForCountry(game, RESET_V2_READY, scope.countryId);
  const programs =
    game?.resetWorldId &&
    isResetV2Country(scope.countryId) &&
    (versions.legislation === "v2" || (!scope.stateId && versions.cabinet === "v2"))
      ? await reviewedPrograms(
          db,
          { ...scope, countryId: scope.countryId },
          game.resetWorldId,
          turn,
          versions.cabinet === "v2"
        )
      : await legacyPrograms(db, scope);
  const docket =
    !scope.stateId && versions.cabinet === "v2"
      ? programs
      : await addBudgetPrograms(db, scope, programs, fallbackSupplyPrograms);
  return docket.sort(
    (a, b) => a.title.localeCompare(b.title) || a.programId.localeCompare(b.programId)
  );
}
