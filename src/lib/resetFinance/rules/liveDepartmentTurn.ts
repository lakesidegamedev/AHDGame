/** Portable Cabinet account settlement for an already-paid sovereign authority share. */
import { includedAuthorityPerTurn } from "@/lib/governmentFinance/rules/appropriation";
import { settleDepartmentAccount } from "@/lib/governmentFinance/rules/departmentSettlement";
import type {
  DepartmentAccountSettlement,
  DepartmentProgramClaimInput,
} from "@/lib/governmentFinance/rules/types";
import type { ResetDepartmentAccountSnapshot } from "./liveDepartmentAccount";
import {
  openingLawFundingControl,
  type LawFundingControl,
} from "@/lib/resetLegislation/rules/fundingControl";
import { annualProgramFundingRequest, programFundingRequestPerTurn } from "./programRequest";

function integerAmount(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}

export interface LiveDepartmentTurnResult {
  next: ResetDepartmentAccountSnapshot;
  scheduledAuthority: number;
  settlement: DepartmentAccountSettlement | null;
  /** Opening 1991 claims assume existing administrative capacity until measured. */
  capacityBasis: "1991-existing-service-proxy" | "externally-settled";
}

/**
 * Treasury pays first. This rule can only allocate the share actually paid to
 * an ordinary department. Defense and intelligence keep their existing shells.
 */
export function settleLiveDepartmentTurn(input: {
  account: ResetDepartmentAccountSnapshot;
  turn: number;
  authorityPaid: number;
  fundingControls?: Readonly<Record<string, LawFundingControl>>;
  activeFamilyIds?: readonly string[];
  supplyByFamily?: Readonly<Record<string, number>>;
  appropriatedDemand?: Readonly<Record<string, number>>;
  /** What the treasury already booked as due for this turn. Set only when delivering a past receipt. */
  receiptedAuthority?: number;
  /** Administrative capacity in whole percent; below 100 when nobody runs the ministry. */
  capacityPercent?: number;
}): LiveDepartmentTurnResult {
  const { account, turn, capacityPercent = 100 } = input;
  if (!Number.isSafeInteger(turn) || turn <= account.sourceTurn) {
    throw new Error("Cabinet turn must follow its world opening");
  }
  // Family schedules, rather than an independently rounded account total,
  // keep per-turn requests and paid authority aligned to the unit.
  // When an annual appropriation schedule is in force, it is the sole ceiling.
  const currentSchedule = input.appropriatedDemand
    ? Object.values(input.appropriatedDemand).reduce(
        (sum, amount) => sum + includedAuthorityPerTurn(amount, turn),
        0
      )
    : Object.entries(account.familyAnnualDemand).reduce(
        (sum, [id, amount]) =>
          sum + programFundingRequestPerTurn(amount, input.supplyByFamily?.[id] ?? 100, turn),
        0
      );
  // A budget voted after the receipt must not change what was due that turn.
  const scheduledAuthority =
    input.receiptedAuthority === undefined
      ? currentSchedule
      : integerAmount(input.receiptedAuthority, "receipted Cabinet authority");
  const authorityPaid = integerAmount(input.authorityPaid, "paid Cabinet authority");
  const replaying = account.accruedThroughTurn === turn;
  const unpaidAuthority = integerAmount(account.unpaidAuthority ?? 0, "unpaid authority");
  if (!replaying && authorityPaid > scheduledAuthority + unpaidAuthority) {
    throw new Error("Cabinet account cannot receive authority the treasury did not schedule");
  }
  if (account.externallySettled) {
    if (authorityPaid !== 0) {
      throw new Error("Specialized department authority belongs to its existing account shell");
    }
    return {
      next: account,
      scheduledAuthority,
      settlement: null,
      capacityBasis: "externally-settled",
    };
  }
  if (account.accruedThroughTurn !== turn - 1 && account.accruedThroughTurn !== turn) {
    throw new Error("Cabinet account turn must advance once or replay");
  }
  if (account.accruedThroughTurn === turn && authorityPaid !== account.lastAuthorityPaid) {
    throw new Error("Cabinet replay differs from paid authority");
  }
  const activeFamilyIds = input.activeFamilyIds
    ? new Set(input.activeFamilyIds)
    : new Set(Object.keys(account.familyAnnualDemand));
  if (activeFamilyIds.size !== (input.activeFamilyIds?.length ?? activeFamilyIds.size)) {
    throw new Error("Cabinet active family roster contains duplicates");
  }
  const unknownActiveFamily = [...activeFamilyIds].find(
    (familyId) => account.familyAnnualDemand[familyId] === undefined
  );
  if (unknownActiveFamily) {
    throw new Error(`Unknown active Cabinet family ${unknownActiveFamily}`);
  }
  const inactiveAuthority = Object.entries(account.familyAnnualDemand).find(
    ([familyId, amount]) => !activeFamilyIds.has(familyId) && amount !== 0
  );
  if (inactiveAuthority) {
    throw new Error(`Inactive Cabinet family retains authority ${inactiveAuthority[0]}`);
  }
  const familyEntries = Object.entries(account.familyAnnualDemand)
    .filter(([familyId]) => activeFamilyIds.has(familyId))
    .sort(([a], [b]) => a.localeCompare(b));
  if (
    familyEntries.reduce((sum, [, amount]) => sum + integerAmount(amount, "family demand"), 0) !==
    account.annualAuthority
  ) {
    throw new Error("Cabinet family demands do not equal department authority");
  }
  const unknownAllocation = Object.keys(account.programAllocationPercents).find(
    (familyId) => account.familyAnnualDemand[familyId] === undefined
  );
  if (unknownAllocation) throw new Error(`Unknown Cabinet family allocation ${unknownAllocation}`);
  const programs: DepartmentProgramClaimInput[] = familyEntries.map(([familyId, baseAnnual]) => {
    const fundingControl =
      input.fundingControls?.[familyId] ??
      openingLawFundingControl({
        country: account.countryId,
        familyId,
        annualAllocation: baseAnnual,
      });
    const percent =
      fundingControl === "adjustable" ? (account.programAllocationPercents[familyId] ?? 100) : 100;
    const limit = input.appropriatedDemand?.[familyId];
    const votedSupply =
      input.appropriatedDemand === undefined ? input.supplyByFamily?.[familyId] : undefined;
    const supply = votedSupply ?? 100;
    const suppliedAnnual = annualProgramFundingRequest(baseAnnual, supply);
    const request = annualProgramFundingRequest(
      suppliedAnnual,
      supply !== 100 ? Math.min(100, percent) : percent
    );
    const requestedAnnual = limit === undefined ? request : Math.min(limit, request);
    const basePeriod = includedAuthorityPerTurn(baseAnnual, turn);
    const requestedPeriod = includedAuthorityPerTurn(requestedAnnual, turn);
    return {
      programId: familyId,
      legislationTypeId: familyId,
      policyOptionId: "1991-opening-service",
      status: "operating",
      priority: 5,
      // Required programs settle first. Adjustable programs then settle from
      // the lowest authored percentage to the highest, with equal percentages
      // sharing the same order group.
      allocationOrder: fundingControl === "required" ? 0 : percent + 1,
      annualDemand: requestedAnnual,
      periodDemand: requestedPeriod,
      requestedOutlay: requestedPeriod,
      requestedEncumbrance: 0,
      ...(fundingControl === "adjustable" &&
      votedSupply !== undefined &&
      votedSupply > 0 &&
      basePeriod > 0
        ? { metricFundingBaseline: basePeriod, metricFundingLimit: votedSupply / 100 }
        : {}),
      capacity: {
        capacityType: "1991-existing-service-proxy",
        maintenanceDemand: 0,
        programDemand: 100,
        sourceBreakdown: { workforce: capacityPercent, facilities: 0, systems: 0, efficiency: 0 },
      },
      coverageRatio:
        basePeriod === 0 ? Math.min(1, supply / 100) : Math.min(1, requestedPeriod / basePeriod),
      rampFactor: 1,
      createsArrearsOnShortfall: false,
    };
  });
  const settlement = settleDepartmentAccount({
    departmentId: account.departmentId,
    turn,
    accruedThroughTurn: account.accruedThroughTurn,
    openingBalance: account.balance,
    openingEncumbered: account.encumbered,
    openingArrears: account.arrears,
    authority: authorityPaid,
    policy: { canOverdraft: false, usesEncumbrance: true, arrearsMode: "record" },
    programs,
  });
  return {
    next: settlement.replayed
      ? account
      : {
          ...account,
          accruedThroughTurn: turn,
          lastAuthorityPaid: authorityPaid,
          lastCapacityPercent: capacityPercent,
          unpaidAuthority: scheduledAuthority + unpaidAuthority - authorityPaid,
          balance: settlement.closingBalance,
          encumbered: settlement.closingEncumbered,
          arrears: settlement.closingArrears,
          lastProgramDelivery: Object.fromEntries(
            settlement.programs.map((program) => [
              program.programId,
              {
                requested: program.requested,
                outlaid: program.outlaid,
                implementationFactor: program.implementation.implementationFactor,
                ...(program.implementation.metricEffectMultiplier !== undefined && {
                  metricEffectMultiplier: program.implementation.metricEffectMultiplier,
                }),
              },
            ])
          ),
        },
    scheduledAuthority,
    settlement,
    capacityBasis: "1991-existing-service-proxy",
  };
}
