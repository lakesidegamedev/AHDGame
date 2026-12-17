import type { SupplyLine, SupplyStatusKind } from "../rules";
import type { SupplyEscalation } from "./omnibus";
import { usesNationalOmnibus } from "./countryBudgetProfile";

export type OmnibusChamber = string;

export const MAX_OMNIBUS_PING_PONG_ROUNDS = 10;
export const MAX_AMENDMENT_NOTE_LENGTH = 280;

export interface OmnibusAmendmentLineDiff {
  programId: string;
  title: string;
  fromPercent: number;
  toPercent: number;
}

export interface OmnibusAmendmentWhipSummary {
  partyId: string;
  partyName?: string;
  fellInLine: number;
  ignored: number;
  notifiedPlayers: number;
  nppWhipAttemptNumber: number | null;
}

export interface OmnibusAmendmentRecord {
  revision: number;
  chamber: OmnibusChamber;
  round: number;
  amendedByCharacterId: string;
  amendedByName: string;
  amendedByParty: string;
  amendedAt: string;
  amendedOnTurn: number;
  note?: string;
  changedLines: OmnibusAmendmentLineDiff[];
  previousEscalation: SupplyEscalation;
  newEscalation: SupplyEscalation;
  whipSummary?: OmnibusAmendmentWhipSummary;
}

export interface ChamberApprovedRevision {
  [chamberKey: string]: number | undefined;
}

export interface SupplyExpirationSummary {
  countryId?: string;
  docketUrl?: string;
  carryForwardOnLapse?: boolean;
  scopeAdjective?: string;
  measureLabel?: string;
  legislatureName?: string;
  executiveTitle?: string;
  status: SupplyStatusKind;
  currentTurn: number;
  fundedThrough: number | null;
  expiresOnTurn: number | null;
  turnsRemaining: number | null;
  expired: boolean;
  activeOmnibusBillId: string | null;
  activeOmnibusTitle: string | null;
  activeOmnibusChamber: OmnibusChamber | null;
  activeOmnibusChamberLabel?: string | null;
  activeOmnibusRevision: number;
  activeOmnibusPingPongRound: number;
}

export interface OmnibusBillShape {
  countryId?: string;
  category?: string;
  status?: string;
  currentChamber?: string;
  supplyPlan?: {
    kind?: string;
    escalation?: SupplyEscalation;
    lines?: readonly SupplyLine[];
  };
  amendmentRevision?: number;
  chamberApprovedRevision?: ChamberApprovedRevision;
  pingPongRound?: number;
  supplyAmendments?: readonly Pick<OmnibusAmendmentRecord, "chamber" | "round">[];
}

export interface OmnibusChamberLayout {
  lowerChamberKey: string;
  upperChamberKey?: string | null;
}

export function isNationalOmnibusBill(bill: OmnibusBillShape | null | undefined): boolean {
  if (!bill) return false;
  return (
    usesNationalOmnibus({ countryId: bill.countryId ?? "US" }) &&
    bill.category === "appropriations" &&
    bill.supplyPlan?.kind === "omnibus"
  );
}

export function isUsFederalOmnibusBill(bill: OmnibusBillShape | null | undefined): boolean {
  return isNationalOmnibusBill(bill);
}

export function activeOmnibusAmendmentChamber(
  bill: OmnibusBillShape | null | undefined,
  layout?: OmnibusChamberLayout
): OmnibusChamber | null {
  if (!isNationalOmnibusBill(bill) || !bill) return null;
  const lowerKey = layout?.lowerChamberKey ?? "house";
  const upperKey = layout ? (layout.upperChamberKey ?? null) : "senate";
  if (bill.status === "active" && bill.currentChamber === lowerKey) return lowerKey;
  if (bill.status === "active_other" && upperKey && bill.currentChamber === upperKey) {
    return upperKey;
  }
  return null;
}

export function hasAmendedCurrentChamberRound(
  bill: OmnibusBillShape | null | undefined,
  layout?: OmnibusChamberLayout
): boolean {
  const chamber = activeOmnibusAmendmentChamber(bill, layout);
  if (!chamber || !bill) return false;
  const round = bill.pingPongRound ?? 0;
  return (bill.supplyAmendments ?? []).some(
    (entry) => entry.chamber === chamber && entry.round === round
  );
}

export function normalizeSupplyEscalation(
  escalation: SupplyEscalation | undefined
): SupplyEscalation {
  if (!escalation || escalation.mode === "none") return { mode: "none" };
  if (escalation.mode === "economic") return { mode: "economic" };
  return { mode: "preset", annualPercent: escalation.annualPercent };
}

export function sameSupplyEscalation(
  left: SupplyEscalation | undefined,
  right: SupplyEscalation | undefined
): boolean {
  const a = normalizeSupplyEscalation(left);
  const b = normalizeSupplyEscalation(right);
  if (a.mode !== b.mode) return false;
  if (a.mode === "preset" && b.mode === "preset") {
    return a.annualPercent === b.annualPercent;
  }
  return true;
}

export interface EditableOmnibusProgram {
  programId: string;
  title: string;
  defaultPercent: number;
}

export function diffOmnibusSupplyPlans(
  previous: { lines: readonly SupplyLine[]; escalation?: SupplyEscalation },
  next: { lines: readonly SupplyLine[]; escalation?: SupplyEscalation },
  editablePrograms: readonly EditableOmnibusProgram[]
): {
  changedLines: OmnibusAmendmentLineDiff[];
  escalationChanged: boolean;
  hasChanges: boolean;
} {
  const prevByProgram = new Map(previous.lines.map((line) => [line.programId, line.percent]));
  const nextByProgram = new Map(next.lines.map((line) => [line.programId, line.percent]));
  const changedLines: OmnibusAmendmentLineDiff[] = [];
  for (const program of editablePrograms) {
    const fromPercent = prevByProgram.get(program.programId) ?? program.defaultPercent;
    const toPercent = nextByProgram.get(program.programId) ?? program.defaultPercent;
    if (fromPercent !== toPercent) {
      changedLines.push({
        programId: program.programId,
        title: program.title,
        fromPercent,
        toPercent,
      });
    }
  }
  const escalationChanged = !sameSupplyEscalation(previous.escalation, next.escalation);
  return {
    changedLines,
    escalationChanged,
    hasChanges: changedLines.length > 0 || escalationChanged,
  };
}

export type OmnibusChamberPassResolution =
  | {
      outcome: "enrolled";
      updatedApprovedRevision: ChamberApprovedRevision;
    }
  | {
      outcome: "send_to_chamber";
      targetStatus: "active" | "active_other";
      targetChamber: OmnibusChamber;
      isBounceBack: boolean;
      updatedApprovedRevision: ChamberApprovedRevision;
    };

/**
 * Chamber reconciliation for a national omnibus budget bill.
 * Unicameral / lower-only legislatures enroll or enact immediately upon lower-chamber
 * passage. Bicameral legislatures require both chambers to approve the identical
 * amendment revision; passing a newer amended revision sends the bill back to the
 * other chamber for a fresh 24-hour vote.
 */
export function resolveOmnibusChamberPass(input: {
  chamber: OmnibusChamber;
  lowerChamberKey?: string;
  upperChamberKey?: string | null;
  amendmentRevision?: number;
  chamberApprovedRevision?: ChamberApprovedRevision;
}): OmnibusChamberPassResolution {
  const currentRevision = input.amendmentRevision ?? 0;
  const lowerKey = input.lowerChamberKey ?? "house";
  const upperKey = input.upperChamberKey === undefined ? "senate" : input.upperChamberKey;
  const updatedApprovedRevision: ChamberApprovedRevision = {
    ...(input.chamberApprovedRevision ?? {}),
    [input.chamber]: currentRevision,
  };
  if (!upperKey) {
    return {
      outcome: "enrolled",
      updatedApprovedRevision,
    };
  }
  const other: OmnibusChamber = input.chamber === lowerKey ? upperKey : lowerKey;
  if (updatedApprovedRevision[other] === currentRevision) {
    return {
      outcome: "enrolled",
      updatedApprovedRevision,
    };
  }
  const isBounceBack = input.chamberApprovedRevision?.[other] !== undefined;
  return {
    outcome: "send_to_chamber",
    targetStatus: other === lowerKey ? "active" : "active_other",
    targetChamber: other,
    isBounceBack,
    updatedApprovedRevision,
  };
}

export function buildSupplyExpirationSummary(input: {
  countryId?: string;
  docketUrl?: string;
  carryForwardOnLapse?: boolean;
  scopeAdjective?: string;
  measureLabel?: string;
  legislatureName?: string;
  executiveTitle?: string;
  status: SupplyStatusKind;
  currentTurn: number;
  fundedThrough: number | null;
  activeOmnibus?: {
    billId: string;
    title: string;
    chamber: OmnibusChamber | null;
    chamberLabel?: string | null;
    amendmentRevision?: number;
    pingPongRound?: number;
  } | null;
}): SupplyExpirationSummary {
  const { status, currentTurn, fundedThrough, activeOmnibus } = input;
  const expired = status === "shutdown" || (fundedThrough !== null && currentTurn > fundedThrough);
  const expiresOnTurn = fundedThrough !== null ? fundedThrough + 1 : null;
  const turnsRemaining = expired
    ? 0
    : fundedThrough !== null
      ? Math.max(0, fundedThrough - currentTurn + 1)
      : null;
  return {
    ...(input.countryId ? { countryId: input.countryId } : {}),
    ...(input.docketUrl ? { docketUrl: input.docketUrl } : {}),
    ...(input.carryForwardOnLapse ? { carryForwardOnLapse: true } : {}),
    ...(input.scopeAdjective ? { scopeAdjective: input.scopeAdjective } : {}),
    ...(input.measureLabel ? { measureLabel: input.measureLabel } : {}),
    ...(input.legislatureName ? { legislatureName: input.legislatureName } : {}),
    ...(input.executiveTitle ? { executiveTitle: input.executiveTitle } : {}),
    status,
    currentTurn,
    fundedThrough,
    expiresOnTurn,
    turnsRemaining,
    expired,
    activeOmnibusBillId: activeOmnibus?.billId ?? null,
    activeOmnibusTitle: activeOmnibus?.title ?? null,
    activeOmnibusChamber: activeOmnibus?.chamber ?? null,
    ...(activeOmnibus?.chamberLabel !== undefined
      ? { activeOmnibusChamberLabel: activeOmnibus.chamberLabel }
      : {}),
    activeOmnibusRevision: activeOmnibus?.amendmentRevision ?? 0,
    activeOmnibusPingPongRound: activeOmnibus?.pingPongRound ?? 0,
  };
}
