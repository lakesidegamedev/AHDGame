import { readMetricEffectMultiplier } from "@/lib/appropriations/rules/effectStrength";
import type { DepartmentAccount } from "@/lib/db/types/budget";
import type { DeliveryMultiplierResolution } from "./deliveryMultiplier";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { DepartmentDefinition } from "./departmentCatalog";
import type { LawFundingControl } from "@/lib/resetLegislation/rules/fundingControl";

export interface DepartmentProgramReadModel {
  enabled: boolean;
  departmentName: string;
  programId?: string;
  programName: string;
  explanation: string;
  status: "not_started" | "authorized" | "operating" | "winding_down" | "closed";
  annualDemand?: number;
  authorityThisTurn?: number;
  availableBalance?: number;
  encumbered?: number;
  outlaid?: number;
  lastSettledTurn?: number;
  arrears?: number;
  allocationPercent?: number;
  fundingControl?: LawFundingControl;
  ratios?: {
    funding: number;
    capacity: number;
    coverage: number;
    ramp: number;
    implementation: number;
  };
  bindingConstraint?: "funding" | "capacity" | "coverage" | "ramp" | "none";
  capacity?: {
    availableThroughput: number;
    maintenanceDemand: number;
    workforce: number;
    facilities: number;
    systems: number;
    efficiency: number;
  };
  outcome?: {
    label: string;
    deliveredShare: number;
    reason?: DeliveryMultiplierResolution["reason"];
  };
}

export interface DepartmentFinanceReadModel {
  enabled: boolean;
  allocationMode?: "shares" | "demand";
  departmentId: string;
  departmentName: string;
  kind: DepartmentDefinition["kind"];
  accountPolicyId?: string;
  explanation: string;
  annualAuthority?: number;
  balance?: number;
  availableBalance?: number;
  encumbered?: number;
  arrears?: number;
  lastAllocationChangedTurn?: number;
  /** Treasury authority still owed; not a supplier liability or spendable cash. */
  unpaidAuthority?: number;
  lastAuthorityPaid?: number;
  programs: DepartmentProgramReadModel[];
}

function metricLabel(metricId: string): string {
  return metricId
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

export function buildDepartmentFinanceReadModel(input: {
  enabled: boolean;
  definition: DepartmentDefinition;
  departmentName: string;
  account?: DepartmentAccount;
  legislationTypes: LegislationType[];
}): DepartmentFinanceReadModel {
  const base = {
    enabled: input.enabled,
    departmentId: input.definition.id,
    departmentName: input.departmentName,
    kind: input.definition.kind,
    ...(input.definition.accountPolicyId
      ? { accountPolicyId: input.definition.accountPolicyId }
      : {}),
  };
  if (!input.enabled) {
    return {
      ...base,
      explanation: "Department finance is not enabled for this world.",
      programs: [],
    };
  }
  if (!input.account) {
    return {
      ...base,
      explanation: "The department has no settled appropriation account yet.",
      programs: [],
    };
  }

  const typeById = new Map(input.legislationTypes.map((type) => [type._id, type]));
  const programs = Object.values(input.account.programs)
    .sort((a, b) => a.programId.localeCompare(b.programId))
    .map((program): DepartmentProgramReadModel => {
      const type = typeById.get(program.legislationTypeId);
      const option = type?.policyOptions?.find(
        (candidate) => candidate.id === program.policyOptionId
      );
      const capacityType =
        option?.implementation?.capacityType ??
        Object.keys(option?.implementation?.capacityDemand ?? {})[0];
      const capacity = capacityType ? input.account?.capacityPools[capacityType] : undefined;
      const outcome = option?.implementation?.outcome;
      return {
        enabled: true,
        departmentName: input.departmentName,
        programId: program.programId,
        programName: option?.name ?? type?.name ?? program.programId,
        status: program.status,
        explanation:
          "Funding, operating capacity, coverage, and ramp determine this program's delivered share.",
        annualDemand: program.annualDemand,
        authorityThisTurn: program.authorityThisTurn,
        encumbered: program.encumbered ?? 0,
        outlaid: program.outlaid,
        arrears: program.arrears,
        ...(input.account?.programAllocationPercents?.[program.programId] !== undefined
          ? {
              allocationPercent: input.account.programAllocationPercents[program.programId],
            }
          : {}),
        ratios: {
          funding: program.fundingRatio,
          capacity: program.capacityRatio,
          coverage: program.coverageRatio,
          ramp: program.rampFactor,
          implementation: program.implementationFactor,
        },
        bindingConstraint: program.bindingConstraint,
        ...(capacity
          ? {
              capacity: {
                availableThroughput: capacity.availableThroughput,
                maintenanceDemand: capacity.maintenanceDemand,
                workforce: capacity.sourceBreakdown.workforce,
                facilities: capacity.sourceBreakdown.facilities,
                systems: capacity.sourceBreakdown.systems,
                efficiency: capacity.sourceBreakdown.efficiency,
              },
            }
          : {}),
        ...(outcome
          ? {
              outcome: {
                label: metricLabel(outcome.metricId),
                deliveredShare: readMetricEffectMultiplier(
                  program.implementationFactor,
                  program.metricEffectMultiplier
                ),
              },
            }
          : {}),
      };
    });

  return {
    ...base,
    explanation:
      "The account is a sub-ledger of enacted national spending. Public money remains with the institution when the officeholder changes.",
    annualAuthority: input.account.annualAuthority ?? 0,
    balance: input.account.balance,
    availableBalance: Math.max(0, input.account.balance - input.account.encumbered),
    encumbered: input.account.encumbered,
    arrears: input.account.arrears ?? 0,
    ...(input.account.lastAllocationChangedTurn !== undefined
      ? { lastAllocationChangedTurn: input.account.lastAllocationChangedTurn }
      : {}),
    programs,
  };
}
