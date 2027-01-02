import type { Db } from "mongodb";
import type { DepartmentAccount, EnactedLaw, FederalBudget } from "@/lib/db/types/budget";
import type { StateBudget } from "@/lib/db/types/budget";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";
import type { LegislationType } from "@/lib/db/types/legislation";
import { resolvePolicyOptionJurisdiction } from "@/lib/legislature/jurisdiction";
import { isSelfSettledPortfolio } from "./departmentCatalog";
import { withLawAdministration } from "./lawAdministrationCatalog";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import {
  clampMetricEffectStrength,
  readMetricEffectMultiplier,
} from "@/lib/appropriations/rules/effectStrength";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";

export interface DepartmentDeliveryMultiplierInput {
  currentTurn: number;
  accounts: Record<string, DepartmentAccount>;
  /** Active administered laws that must fail closed when no current program exists. */
  expectedLawIds?: ReadonlySet<string>;
  /** Laws paid through the defence or intelligence account, which opens no program to read. */
  selfSettledLawIds?: ReadonlySet<string>;
  /** Laws whose selected responsibility model excludes a national program. */
  nationalDeliveryExcludedLawIds?: ReadonlySet<string>;
  treasuryEffects?: NonNullable<FederalBudget["treasuryAccrual"]>["programMetricEffects"];
}

/**
 * Convert current department settlements into the law contribution factors
 * consumed by the political outcome engine. A stale or invalid settlement is
 * deliberately worth zero; the rules shell must settle delivery every turn.
 */
export function resolveDepartmentDeliveryMultipliers(
  input: DepartmentDeliveryMultiplierInput
): Map<string, number> {
  const multipliers = new Map<string, number>(
    [...(input.expectedLawIds ?? [])].map((lawId) => [lawId, 0] as const)
  );
  for (const account of Object.values(input.accounts)) {
    for (const program of Object.values(account.programs)) {
      const multiplier =
        program.lastSettledTurn === input.currentTurn &&
        Number.isFinite(program.implementationFactor)
          ? readMetricEffectMultiplier(program.implementationFactor, program.metricEffectMultiplier)
          : 0;
      // One enacted option should own one program. Max makes the resolver safe
      // during migrations where an old department account may still coexist.
      const lawId = program.legislationTypeId;
      multipliers.set(lawId, Math.max(multipliers.get(lawId) ?? 0, multiplier));
    }
  }
  for (const lawId of input.nationalDeliveryExcludedLawIds ?? []) multipliers.set(lawId, 0);
  for (const { programId, multiplier } of input.treasuryEffects ?? []) {
    if (!multipliers.has(programId))
      multipliers.set(programId, clampMetricEffectStrength(multiplier));
  }
  for (const lawId of input.selfSettledLawIds ?? [])
    if (!multipliers.has(lawId)) multipliers.set(lawId, 1);
  return multipliers;
}

interface DepartmentDeliveryExpectations {
  expectedByCountry: Map<string, Set<string>>;
  excludedByCountry: Map<string, Set<string>>;
  selfSettledByCountry: Map<string, Set<string>>;
}

function addToCountryMap(map: Map<string, Set<string>>, countryId: string, lawId: string): void {
  const ids = map.get(countryId) ?? new Set<string>();
  ids.add(lawId);
  map.set(countryId, ids);
}

export function resolveDepartmentDeliveryExpectations(
  activeLaws: ReadonlyArray<
    Pick<EnactedLaw, "countryId" | "legislationTypeId" | "policyOptionIndex" | "jurisdictionMode">
  >,
  legislationTypes: ReadonlyArray<Pick<LegislationType, "_id" | "administration" | "policyOptions">>
): DepartmentDeliveryExpectations {
  const typeById = new Map(legislationTypes.map((type) => [type._id, type]));
  const expectedByCountry = new Map<string, Set<string>>();
  const excludedByCountry = new Map<string, Set<string>>();
  const selfSettledByCountry = new Map<string, Set<string>>();
  for (const law of activeLaws) {
    const type = typeById.get(law.legislationTypeId);
    const option = type?.policyOptions?.[law.policyOptionIndex ?? -1];
    if (!type?.administration || !option?.implementation) continue;
    const countryId = law.countryId ?? "US";
    addToCountryMap(
      isSelfSettledPortfolio(countryId, type.administration.primaryPortfolioId)
        ? selfSettledByCountry
        : expectedByCountry,
      countryId,
      law.legislationTypeId
    );
    const jurisdictionMode = resolvePolicyOptionJurisdiction(type, option, law.jurisdictionMode);
    if (jurisdictionMode === "regional_discretion") {
      addToCountryMap(excludedByCountry, countryId, law.legislationTypeId);
    }
  }
  return { expectedByCountry, excludedByCountry, selfSettledByCountry };
}

/** One projected budget read for every country in the outcome pass. */
export async function loadDepartmentDeliveryMultipliersByCountry(
  db: Db,
  currentTurn: number,
  enabled: boolean,
  countryIds?: readonly string[],
  preloadedBudgets?: PromiseLike<
    readonly Pick<FederalBudget, "_id" | "countryId" | "departmentAccounts" | "treasuryAccrual">[]
  >
): Promise<Map<string, Map<string, number>>> {
  if (!enabled) return new Map();
  const start = await resolveAppropriationsStartTurn(db);
  const supplyActive = start !== null && currentTurn >= start;
  const countryFilter = countryIds?.length ? nationalBudgetCountryFilter(countryIds) : {};
  const lawCountryFilter = countryIds?.length
    ? {
        $or: [
          { countryId: { $in: [...countryIds] } },
          ...(countryIds.includes("US") ? [{ countryId: { $exists: false } }] : []),
        ],
      }
    : {};
  const [budgets, activeLaws] = await Promise.all([
    preloadedBudgets ??
      federalBudgetCollection(db)
        .find(countryFilter, {
          projection: {
            countryId: 1,
            departmentAccounts: 1,
            ...(supplyActive && {
              "treasuryAccrual.turn": 1,
              "treasuryAccrual.programMetricEffects": 1,
            }),
          },
        })
        .toArray(),
    enactedLawsCollection(db)
      .find(
        { scope: "national", repealedAt: { $exists: false }, ...lawCountryFilter },
        {
          projection: {
            countryId: 1,
            legislationTypeId: 1,
            policyOptionIndex: 1,
            jurisdictionMode: 1,
          },
        }
      )
      .toArray(),
  ]);
  const activeTypeIds = [...new Set(activeLaws.map((law) => law.legislationTypeId))];
  const types =
    activeTypeIds.length === 0
      ? []
      : await legislationTypesCollection(db)
          .find(
            { _id: { $in: activeTypeIds } },
            { projection: { _id: 1, countryScope: 1, administration: 1, policyOptions: 1 } }
          )
          .toArray();
  // Keep the outcome path compatible with worlds that enable the feature
  // before the metadata migration has materialized every legacy row. The
  // settlement shell uses the same in-memory fallback.
  const expectations = resolveDepartmentDeliveryExpectations(
    activeLaws,
    withLawAdministration(types)
  );
  const byCountry = new Map(
    budgets
      .map(withNationalBudgetCountry)
      .filter((budget) => !countryIds?.length || countryIds.includes(budget.countryId))
      .map((budget) => [
        budget.countryId,
        resolveDepartmentDeliveryMultipliers({
          currentTurn,
          accounts: budget.departmentAccounts ?? {},
          treasuryEffects:
            supplyActive && budget.treasuryAccrual?.turn === currentTurn
              ? budget.treasuryAccrual.programMetricEffects
              : undefined,
          expectedLawIds: expectations.expectedByCountry.get(budget.countryId),
          selfSettledLawIds: expectations.selfSettledByCountry.get(budget.countryId),
          nationalDeliveryExcludedLawIds: expectations.excludedByCountry.get(budget.countryId),
        }),
      ])
  );
  for (const [countryId, expectedLawIds] of expectations.expectedByCountry) {
    if (byCountry.has(countryId)) continue;
    byCountry.set(
      countryId,
      resolveDepartmentDeliveryMultipliers({
        currentTurn,
        accounts: {},
        expectedLawIds,
        selfSettledLawIds: expectations.selfSettledByCountry.get(countryId),
        nationalDeliveryExcludedLawIds: expectations.excludedByCountry.get(countryId),
      })
    );
  }
  return byCountry;
}

type RegionalSettlementMap = NonNullable<RegionalBudget["programSettlements"]>;

export function resolveRegionalDeliveryMultipliers(
  programs: RegionalSettlementMap | NonNullable<StateBudget["regionalProgramSettlements"]>,
  currentTurn: number
): Map<string, number> {
  const multipliers = new Map<string, number>();
  for (const program of Object.values(programs)) {
    const isCurrent =
      program.lastSettledTurn <= currentTurn &&
      currentTurn <= (program.validThroughTurn ?? program.lastSettledTurn);
    const multiplier =
      isCurrent && Number.isFinite(program.implementationFactor)
        ? readMetricEffectMultiplier(program.implementationFactor, program.metricEffectMultiplier)
        : 0;
    const lawId = program.legislationTypeId;
    multipliers.set(lawId, Math.max(multipliers.get(lawId) ?? 0, multiplier));
  }
  return multipliers;
}

/** Load the latest cabinet-free regional settlements from both budget models. */
export async function loadRegionalDeliveryMultipliersByRegion(
  db: Db,
  currentTurn: number,
  enabled: boolean,
  regionIds?: readonly string[],
  preloadedBudgets?: PromiseLike<
    readonly Pick<StateBudget, "_id" | "regionalProgramSettlements">[]
  >,
  preloadedRegions?: PromiseLike<readonly Pick<RegionalBudget, "_id" | "programSettlements">[]>
): Promise<Map<string, Map<string, number>>> {
  if (!enabled) return new Map();
  const filter = regionIds?.length ? { _id: { $in: [...regionIds] } } : {};
  const [regionalBudgets, stateBudgets] = await Promise.all([
    preloadedRegions ??
      regionalBudgetsCollection(db)
        .find(filter, { projection: { programSettlements: 1 } })
        .toArray(),
    preloadedBudgets ??
      stateBudgetsCollection(db)
        .find(filter, { projection: { regionalProgramSettlements: 1 } })
        .toArray(),
  ]);
  const start = await resolveAppropriationsStartTurn(db);
  const supplyActive = start !== null && currentTurn >= start;
  const byRegion = new Map<string, Map<string, number>>();
  for (const budget of regionalBudgets) {
    byRegion.set(
      String(budget._id),
      resolveRegionalDeliveryMultipliers(budget.programSettlements ?? {}, currentTurn)
    );
  }
  for (const budget of stateBudgets) {
    if (regionIds?.length && !regionIds.includes(String(budget._id))) continue;
    const regional = byRegion.get(String(budget._id));
    if (supplyActive && regional) continue;
    const existing = regional ?? new Map<string, number>();
    for (const [lawId, factor] of resolveRegionalDeliveryMultipliers(
      budget.regionalProgramSettlements ?? {},
      currentTurn
    )) {
      existing.set(lawId, Math.max(existing.get(lawId) ?? 0, factor));
    }
    byRegion.set(String(budget._id), existing);
  }
  return byRegion;
}
