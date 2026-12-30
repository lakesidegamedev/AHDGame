/**
 * Pre-ballot and campaign government response concessions plus high-mandate
 * referendum decline escalation rules. Pure, zero DB I/O.
 */
export type SovereigntyConcessionKind =
  | "fiscal_transfer_boost"
  | "revenue_retention"
  | "devolved_authority_compact"
  | "infrastructure_compact";

export type SovereigntyConcessionStatus = "offered" | "active" | "revoked" | "expired";

export interface SovereigntyConcession {
  id: string;
  regionId: string;
  kind: SovereigntyConcessionKind;
  status: SovereigntyConcessionStatus;
  offeredTurn: number;
  acceptedTurn?: number;
  expiresTurn: number;
  /** Signed desire shift applied when accepted (negative pulls toward union). */
  desireShift: number;
  /** Share of regional grant or tax pool committed (0..0.1). */
  fiscalCostSharePct: number;
  summary: string;
}

export const CONCESSION_DURATION_TURNS = 48;
export const MAX_ACTIVE_CONCESSIONS_PER_BID = 12;

export const CONCESSION_PRESETS: Record<
  SovereigntyConcessionKind,
  {
    label: string;
    description: string;
    desireShift: number;
    fiscalCostSharePct: number;
    apCost: number;
  }
> = {
  fiscal_transfer_boost: {
    label: "Fiscal Transfer Boost",
    description: "Commits +4% extra regional grant share for 48 turns.",
    desireShift: -6,
    fiscalCostSharePct: 0.04,
    apCost: 2,
  },
  revenue_retention: {
    label: "Regional Revenue Retention",
    description: "Lets the region keep +5% more local tax revenue for 48 turns.",
    desireShift: -7,
    fiscalCostSharePct: 0.05,
    apCost: 2,
  },
  devolved_authority_compact: {
    label: "Devolved Authority Compact",
    description: "Locks regional policy autonomy from federal overrides for 48 turns.",
    desireShift: -5,
    fiscalCostSharePct: 0,
    apCost: 2,
  },
  infrastructure_compact: {
    label: "Infrastructure Compact",
    description: "Funds a multi-turn regional infrastructure package from national reserves.",
    desireShift: -8,
    fiscalCostSharePct: 0.06,
    apCost: 3,
  },
};

export function isConcessionKind(value: unknown): value is SovereigntyConcessionKind {
  return typeof value === "string" && Object.hasOwn(CONCESSION_PRESETS, value);
}

export interface DeclineConsequences {
  desireBump: number;
  regionalApprovalPenalty: number;
  unrestDelta: number;
  requiresEscalationNotice: boolean;
}

/**
 * Escalating political cost of declining a referendum request.
 * High separation desire (>= 75) or repeated denials without a concession compact
 * stop being a low-cost veto.
 */
export function computeDeclineConsequences(args: {
  desire: number;
  consecutiveDeclines: number;
  hasActiveConcession: boolean;
}): DeclineConsequences {
  const declines = Math.max(0, Math.floor(args.consecutiveDeclines));
  const highMandate = args.desire >= 75;
  if (args.hasActiveConcession) {
    return {
      desireBump: 4,
      regionalApprovalPenalty: -1,
      unrestDelta: 2,
      requiresEscalationNotice: false,
    };
  }
  if (declines >= 1 || highMandate) {
    const desireBump = Math.min(12, 8 + declines * 2 + (highMandate ? 1 : 0));
    return {
      desireBump,
      regionalApprovalPenalty: -5,
      unrestDelta: 10 + declines * 5,
      requiresEscalationNotice: true,
    };
  }
  return {
    desireBump: 5,
    regionalApprovalPenalty: -2,
    unrestDelta: 4,
    requiresEscalationNotice: false,
  };
}

export function computeRevokeBacklash(concession: Pick<SovereigntyConcession, "desireShift">): {
  desireRebound: number;
  regionalApprovalPenalty: number;
} {
  return {
    desireRebound: Math.min(20, Math.abs(concession.desireShift) * 2),
    regionalApprovalPenalty: -6,
  };
}

/** Validate optional supermajority/turnout thresholds requested when granting a ballot. */
export function validateThresholdOverride(args: {
  yesThresholdPct?: number;
  turnoutThresholdPct?: number;
}):
  | { ok: true; yesThresholdPct: number; turnoutThresholdPct: number }
  | { ok: false; error: string } {
  const yes = args.yesThresholdPct ?? 50;
  const turnout = args.turnoutThresholdPct ?? 0;
  if (!Number.isFinite(yes) || yes < 50 || yes > 60) {
    return { ok: false, error: "Yes threshold must sit between 50% and 60%." };
  }
  if (!Number.isFinite(turnout) || turnout < 0 || turnout > 65) {
    return { ok: false, error: "Turnout threshold must sit between 0% and 65%." };
  }
  return { ok: true, yesThresholdPct: yes, turnoutThresholdPct: turnout };
}
