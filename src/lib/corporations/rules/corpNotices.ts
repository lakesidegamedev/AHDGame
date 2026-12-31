/**
 * Pure formatting and visibility rules for unified corporation notices.
 * Plain data in, plain data out so every alert on the corporation page
 * shares one concise grammar and priority order.
 */

import { projectBondMaturityAffordability } from "@/lib/bonds/bondMaturityAffordability";
import {
  bondMaturitySchedule,
  type BondMaturityScheduleBond,
} from "@/lib/bonds/bondMaturitySchedule";

export type CorpNoticeTone = "error" | "warning" | "info";

/** Turns before maturity where an uncovered bond shortfall becomes non-dismissible. */
export const BOND_PERSISTENT_ACTION_WINDOW_TURNS = 48;

export interface BondMaturityNoticeInput {
  isCeo: boolean;
  bonds: readonly BondMaturityScheduleBond[] | null | undefined;
  currentTurn: number;
  cashAnchor: number;
  retainedEarningsAnchor: number | null;
  formatAnchor: (amount: number) => string;
}

export interface BondMaturityNoticeModel {
  maturityTurn: number;
  tone: CorpNoticeTone;
  tag: string;
  summary: string;
  tooltip: string;
  dismissible: boolean;
  persistentActionNeeded: boolean;
}

/**
 * Summarize the next bond principal maturity into one scannable line.
 * Returns null when the viewer is not the CEO or no live bond exists.
 */
export function buildBondMaturityNotice(
  input: BondMaturityNoticeInput
): BondMaturityNoticeModel | null {
  if (!input.isCeo) return null;
  const { next, approaching, totalPrincipalDue } = bondMaturitySchedule(
    input.bonds ?? undefined,
    input.currentTurn
  );
  if (!next) return null;

  const dueNow = next.turnsRemaining === 0;
  const affordability = projectBondMaturityAffordability({
    currentLiquidCapital: input.cashAnchor,
    repaymentAmount: next.amount,
    turnsRemaining: next.turnsRemaining,
    retainedEarningsPerTurn: input.retainedEarningsAnchor,
  });
  const shortOfCash = !affordability.isCovered;
  const onTrack = affordability.usedProjection && affordability.isCovered;
  const persistentActionNeeded =
    shortOfCash && next.turnsRemaining <= BOND_PERSISTENT_ACTION_WINDOW_TURNS;

  const dueTurn = next.maturityTurn.toLocaleString("en-US");
  const turnsText = `${next.turnsRemaining} ${next.turnsRemaining === 1 ? "turn" : "turns"}`;
  const lead = dueNow
    ? `${input.formatAnchor(next.amount)} bond principal due now.`
    : `${input.formatAnchor(next.amount)} bond principal due turn ${dueTurn} (${turnsText}).`;

  let status: string;
  if (shortOfCash) {
    const basis = affordability.usedProjection ? "projected cash" : "current cash";
    const shortfall = input.formatAnchor(affordability.shortfall);
    status = persistentActionNeeded
      ? `Action needed: ${basis} short by ${shortfall}.`
      : `Projected cash short by ${shortfall}.`;
  } else if (onTrack) {
    status = `Covered by projected cash (${input.formatAnchor(affordability.cashAtMaturity)}).`;
  } else if (dueNow || approaching) {
    status = `Covered by current cash (${input.formatAnchor(input.cashAnchor)}).`;
  } else {
    status = "Covered by current cash.";
  }

  const extraDebt =
    totalPrincipalDue > next.amount
      ? ` Total principal across all live bonds: ${input.formatAnchor(totalPrincipalDue)}.`
      : "";
  const multiBond =
    next.bondCount > 1 ? ` Covers ${next.bondCount} bonds maturing on turn ${dueTurn}.` : "";

  return {
    maturityTurn: next.maturityTurn,
    tone: persistentActionNeeded ? "error" : shortOfCash ? "warning" : "info",
    tag: dueNow ? "Bond due now" : "Bond due",
    summary: `${lead} ${status}`,
    tooltip: `Face value is repaid in one lump sum from liquid capital at maturity.${multiBond}${extraDebt}`,
    dismissible: !persistentActionNeeded,
    persistentActionNeeded,
  };
}

export interface CashArrearsNoticeInput {
  fogged: boolean;
  arrears: { turn: number; paidLastTurn: number; remaining: number } | null | undefined;
  formatLocal: (amount: number) => string;
}

export interface CashArrearsNoticeModel {
  tone: CorpNoticeTone;
  tag: string;
  summary: string;
  tooltip: string;
}

/**
 * Show a cash arrears notice only when arrears are active or were paid on the
 * latest turn. Healthy corporations with $0 paid and $0 remaining stay quiet.
 */
export function buildCashArrearsNotice(
  input: CashArrearsNoticeInput
): CashArrearsNoticeModel | null {
  if (input.fogged || !input.arrears) return null;
  const paid = Math.max(0, input.arrears.paidLastTurn);
  const remaining = Math.max(0, input.arrears.remaining);
  if (paid <= 0 && remaining <= 0) return null;

  const turn = input.arrears.turn.toLocaleString("en-US");
  let summary: string;
  if (remaining > 0 && paid > 0) {
    summary = `${input.formatLocal(remaining)} unpaid arrears remaining (${input.formatLocal(paid)} settled on turn ${turn}).`;
  } else if (remaining > 0) {
    summary = `${input.formatLocal(remaining)} unpaid operating and tax arrears remaining (turn ${turn}).`;
  } else {
    summary = `${input.formatLocal(paid)} in prior cash arrears settled on turn ${turn}. Balance cleared.`;
  }

  return {
    tone: remaining > 0 ? "warning" : "info",
    tag: "Arrears",
    summary,
    tooltip:
      "Unpaid operating costs and federal taxes settle automatically from positive cash before dividends.",
  };
}

export interface AutopilotNoticeInput {
  isCeo: boolean;
  autopilot:
    | {
        advisories: ReadonlyArray<{ kind: string }>;
        proposals?: Readonly<Record<string, unknown | undefined>>;
      }
    | null
    | undefined;
}

export interface AutopilotNoticeModel {
  tone: CorpNoticeTone;
  tag: string;
  summary: string;
  proposalCount: number;
  advisoryCount: number;
}

/** Surface pending autopilot proposals or advisories once Autopilot lives in CEO Office. */
export function buildAutopilotNotice(input: AutopilotNoticeInput): AutopilotNoticeModel | null {
  if (!input.isCeo || !input.autopilot) return null;
  const proposalCount = Object.values(input.autopilot.proposals ?? {}).filter(Boolean).length;
  const advisoryCount = input.autopilot.advisories?.length ?? 0;
  if (proposalCount === 0 && advisoryCount === 0) return null;

  const parts: string[] = [];
  if (proposalCount > 0) {
    parts.push(`${proposalCount} pending ${proposalCount === 1 ? "proposal" : "proposals"}`);
  }
  if (advisoryCount > 0) {
    parts.push(`${advisoryCount} ${advisoryCount === 1 ? "advisory" : "advisories"}`);
  }

  return {
    tone: "warning",
    tag: "Autopilot",
    summary: `Autopilot has ${parts.join(" and ")} waiting in CEO Office.`,
    proposalCount,
    advisoryCount,
  };
}

export interface AntitrustOrderSummaryInput {
  dueTurn: number;
  currentTurn?: number;
}

export function formatTurnsLeftLabel({ dueTurn, currentTurn }: AntitrustOrderSummaryInput): string {
  if (currentTurn == null) return `by turn ${dueTurn}`;
  const left = dueTurn - currentTurn;
  if (left <= 0) return `by turn ${dueTurn} (due now)`;
  return `by turn ${dueTurn} (${left} ${left === 1 ? "turn" : "turns"} left)`;
}

export interface BargainingNoticeCampaign {
  campaignId: string;
  unionId: string;
  unionName: string;
  status: "negotiating" | "dispute" | "settled" | "withdrawn" | "lapsed";
  escalationLevel: "none" | "overtime_ban" | "selective_strike" | "industry_strike";
  sectorCount: number;
  deadlineTurn: number;
  currentOffer: {
    revision: number;
    proposedBy: "union" | "employer";
    wageLevel: number;
    agreementDurationTurns: number;
  };
  mediation: {
    status: "pending" | "rejected" | "expired";
    employerAccepted: boolean;
    expiresAtTurn: number;
  } | null;
}

export interface BargainingNoticeModel {
  key: string;
  campaignId: string;
  unionId: string;
  tone: CorpNoticeTone;
  tag: string;
  unionName: string;
  summary: string;
  actionLabel: string;
}

/**
 * Surface actionable union disputes, pending mediation packages, and incoming
 * union offers in the top Corporation Notices panel so CEOs cannot miss them.
 */
export function buildBargainingNotices(input: {
  isCeo: boolean;
  campaigns: readonly BargainingNoticeCampaign[] | null | undefined;
  currentTurn?: number;
}): BargainingNoticeModel[] {
  if (!input.isCeo || !input.campaigns?.length) return [];

  const notices: BargainingNoticeModel[] = [];
  for (const campaign of input.campaigns) {
    if (campaign.status !== "negotiating" && campaign.status !== "dispute") continue;

    const pendingMediation =
      campaign.mediation?.status === "pending" && !campaign.mediation.employerAccepted;
    const unionOfferWaiting = campaign.currentOffer.proposedBy === "union";

    if (!pendingMediation && !unionOfferWaiting && campaign.status !== "dispute") {
      continue;
    }

    const locals = `${campaign.sectorCount} ${campaign.sectorCount === 1 ? "local" : "locals"}`;
    const wage = `${campaign.currentOffer.wageLevel.toFixed(2)}x`;
    const term = `${campaign.currentOffer.agreementDurationTurns}T`;

    if (pendingMediation && campaign.mediation) {
      notices.push({
        key: `bargaining-${campaign.campaignId}`,
        campaignId: campaign.campaignId,
        unionId: campaign.unionId,
        tone: "error",
        tag: "Union mediation",
        unionName: campaign.unionName,
        summary: `mediation package on ${locals} open through turn ${campaign.mediation.expiresAtTurn}.`,
        actionLabel: "Respond",
      });
      continue;
    }

    if (campaign.status === "dispute") {
      const action =
        campaign.escalationLevel !== "none"
          ? ` (${campaign.escalationLevel.replaceAll("_", " ")})`
          : "";
      const deadlinePassed =
        typeof input.currentTurn === "number" &&
        Number.isFinite(input.currentTurn) &&
        input.currentTurn > campaign.deadlineTurn;
      const deadlineLabel = deadlinePassed
        ? `deadline passed (turn ${campaign.deadlineTurn})`
        : `deadline turn ${campaign.deadlineTurn}`;
      notices.push({
        key: `bargaining-${campaign.campaignId}`,
        campaignId: campaign.campaignId,
        unionId: campaign.unionId,
        tone: "error",
        tag: "Union dispute",
        unionName: campaign.unionName,
        summary: `dispute on ${locals}${action}: ${wage} wage, ${term}, ${deadlineLabel}.`,
        actionLabel: "Respond",
      });
      continue;
    }

    notices.push({
      key: `bargaining-${campaign.campaignId}`,
      campaignId: campaign.campaignId,
      unionId: campaign.unionId,
      tone: "warning",
      tag: "Union offer",
      unionName: campaign.unionName,
      summary: `Offer ${campaign.currentOffer.revision} on ${locals} (${wage} wage, ${term}, deadline turn ${campaign.deadlineTurn}).`,
      actionLabel: "Review offer",
    });
  }

  return notices;
}
