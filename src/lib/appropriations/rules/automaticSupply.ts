import type { CountryConfig } from "@/lib/constants/countries";
import { resolveCountryOfficeLayout } from "@/lib/countries/rules/officeLayout";
import type { USAppropriationId } from "@/lib/countries/us/appropriations";
import { OMNIBUS_YEARS, fiscalPeriod, grantSupply, supplyStatus, type SupplyState } from "../rules";

export function supplyOfficeRole(
  config: CountryConfig,
  officeType: string,
  regionalExecutive: string
): { level: "national" | "regional"; role: "legislator" | "executive" } | undefined {
  if (config.subNationalChamber?.key === officeType)
    return { level: "regional", role: "legislator" };
  if (officeType === regionalExecutive) return { level: "regional", role: "executive" };
  const layout = resolveCountryOfficeLayout(config);
  if (layout.jointSittingOfficeTypes.includes(officeType))
    return { level: "national", role: "legislator" };
  if (
    [
      layout.headOfGovernmentOfficeKey,
      layout.executiveOfficeKey,
      layout.headOfStateOfficeType,
    ].includes(officeType)
  )
    return { level: "national", role: "executive" };
}

export interface AutomaticSupplyInput {
  state?: SupplyState;
  turn: number;
  activation: number;
  fiscalStart: number;
  humanGovernment: boolean;
  eligible: boolean;
  packageId?: USAppropriationId;
  omnibus?: boolean;
  durationYears?: number;
  presidentialAnchorTurn?: number;
  electionCycleTurns?: number;
  pendingPeriods: ReadonlySet<number>;
  jurisdiction: string;
}

/** Give an elected executive or legislature a baseline bill when a funding window opens. */
export function baselineBillPeriod(input: AutomaticSupplyInput): number | undefined {
  if (input.turn < input.activation || !input.eligible) return;
  const { periodStart, nextPeriodStart, status } = supplyStatus(
    input.state,
    input.turn,
    input.activation,
    input.fiscalStart,
    input.packageId,
    input.presidentialAnchorTurn,
    input.electionCycleTurns
  );
  if (
    (status === "shutdown" || status === "continuation" || status === "transition") &&
    !input.pendingPeriods.has(periodStart)
  )
    return periodStart;
  if (input.pendingPeriods.has(nextPeriodStart)) return;
  if (
    supplyStatus(
      input.state,
      nextPeriodStart,
      input.activation,
      input.fiscalStart,
      input.packageId,
      input.presidentialAnchorTurn,
      input.electionCycleTurns
    ).status !== "funded"
  )
    return nextPeriodStart;
}

export function automaticSupply(input: AutomaticSupplyInput): SupplyState | undefined {
  const {
    state,
    turn,
    activation,
    fiscalStart,
    packageId,
    omnibus,
    durationYears,
    presidentialAnchorTurn,
    electionCycleTurns,
  } = input;
  if (turn < activation || input.humanGovernment || !input.eligible) return state;
  const period = fiscalPeriod(turn, fiscalStart);
  const current = supplyStatus(
    state,
    turn,
    activation,
    fiscalStart,
    packageId,
    presidentialAnchorTurn,
    electionCycleTurns
  );
  const target =
    current.status === "shutdown" ||
    current.status === "transition" ||
    ((packageId || omnibus) && current.status === "continuation")
      ? period.periodStart
      : turn === period.nextPeriodStart - 1
        ? period.nextPeriodStart
        : null;
  if (target === null || input.pendingPeriods.has(target)) return state;
  const status = supplyStatus(
    state,
    Math.max(turn, target),
    activation,
    fiscalStart,
    packageId,
    presidentialAnchorTurn,
    electionCycleTurns
  );
  if (status.status === "funded") return state;
  return grantSupply(
    state,
    omnibus
      ? {
          periodStart: target,
          kind: "omnibus",
          durationYears: durationYears ?? OMNIBUS_YEARS,
          escalation: { mode: "none" },
          lines: [],
        }
      : { periodStart: target, kind: "annual", lines: [], ...(packageId && { packageId }) },
    turn,
    fiscalStart,
    `automatic:${input.jurisdiction}:${target}${omnibus ? ":omnibus" : packageId ? ":" + packageId : ""}`,
    { presidentialAnchorTurn, electionCycleTurns }
  );
}
