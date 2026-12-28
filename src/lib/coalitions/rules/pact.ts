import type {
  CoalitionPact,
  CoalitionPactBreach,
  CoalitionPactStatus,
} from "@/lib/db/types/governmentFormation";

export const MAX_COALITION_PACT_BREACHES = 10;
export const PACT_STRAINED_THRESHOLD = 1;
export const PACT_BROKEN_THRESHOLD = 2;

export const PACT_BREACH_CONFIDENCE_DROP = 10;
export const PACT_WITHDRAW_CONFIDENCE_DROP = 15;

export const PACT_LEGITIMACY_PARTNER_BROKEN = 0.03;
export const PACT_LEGITIMACY_PM_BROKEN = -0.06;
export const PACT_LEGITIMACY_STRAINED = -0.02;

export interface CabinetQuotaDeficit {
  partyId: string;
  promised: number;
  current: number;
  deficit: number;
}

export interface CabinetQuotaCompliance {
  compliant: boolean;
  deficits: CabinetQuotaDeficit[];
}

export interface RedLineBreachInput {
  billId: string;
  billTitle?: string;
  policyDomain: string | null | undefined;
  governingPartyId: string | null | undefined;
  governingPartyVote: "for" | "against" | "abstain" | null | undefined;
  partnerVotesByParty: Record<string, "for" | "against" | "abstain" | null | undefined>;
  turn: number;
}

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase();
}

/**
 * Evaluate which partner parties are under-allocated relative to the cabinet
 * seats promised in the coalition pact.
 */
export function evaluateCabinetQuotaCompliance(
  pact: CoalitionPact | null | undefined,
  currentCabinetSeatsByParty: Record<string, number>
): CabinetQuotaCompliance {
  if (!pact) {
    return { compliant: true, deficits: [] };
  }

  const deficits: CabinetQuotaDeficit[] = [];
  for (const [partyId, rawPromised] of Object.entries(pact.promisedCabinetSeatsByParty)) {
    if (!Number.isFinite(rawPromised)) continue;
    const promised = Math.max(0, Math.floor(rawPromised));
    if (promised <= 0) continue;
    const rawCurrent = currentCabinetSeatsByParty[partyId] ?? 0;
    const current = Number.isFinite(rawCurrent) ? Math.max(0, Math.floor(rawCurrent)) : 0;
    if (current < promised) {
      deficits.push({
        partyId,
        promised,
        current,
        deficit: promised - current,
      });
    }
  }

  return {
    compliant: deficits.length === 0,
    deficits,
  };
}

/**
 * Detect a policy red-line breach when a passed bill's `policyDomain` matches
 * `pact.redLineDomains` and the governing party voted `"for"` while a partner
 * party voted `"against"`.
 */
export function evaluateRedLineBreach(
  pact: CoalitionPact | null | undefined,
  input: RedLineBreachInput
): CoalitionPactBreach | null {
  if (!pact || (pact.status !== "active" && pact.status !== "strained")) return null;
  if (!input.policyDomain || !input.governingPartyId) return null;
  if (input.governingPartyVote !== "for") return null;

  const domain = normalizeDomain(input.policyDomain);
  if (!domain) return null;

  const isRedLine = pact.redLineDomains.some((entry) => normalizeDomain(entry) === domain);
  if (!isRedLine) return null;

  for (const partnerPartyId of pact.partnerPartyIds) {
    if (input.partnerVotesByParty[partnerPartyId] === "against") {
      const billLabel = input.billTitle ? `"${input.billTitle}"` : `bill ${input.billId}`;
      return {
        id: `red-line-${input.billId}-${partnerPartyId}-${input.turn}`,
        kind: "policy_red_line",
        partyId: partnerPartyId,
        turn: input.turn,
        summary: `Passed ${billLabel} across red-line domain "${domain}" against partner party #${partnerPartyId}.`,
        billId: input.billId,
        policyDomain: domain,
      };
    }
  }

  return null;
}

/**
 * Append a breach to the pact (capped to the most recent 10 entries),
 * transitioning status: active -> strained (1 breach) -> broken (2+ breaches).
 * Withdrawal breaches break the pact immediately.
 */
export function applyPactBreach(
  pact: CoalitionPact,
  breach: CoalitionPactBreach,
  options?: { brokenBy?: "pm" | "partner" }
): CoalitionPact {
  const combinedBreaches = [...(pact.breaches ?? []), breach];
  const breaches = combinedBreaches.slice(-MAX_COALITION_PACT_BREACHES);

  let status: CoalitionPactStatus = pact.status;
  let brokenBy: "pm" | "partner" | null = pact.brokenBy ?? null;

  if (breach.kind === "partner_withdrawal") {
    status = "broken";
    brokenBy = "partner";
  } else if (breach.kind === "pm_withdrawal") {
    status = "broken";
    brokenBy = "pm";
  } else if (breaches.length >= PACT_BROKEN_THRESHOLD) {
    status = "broken";
    brokenBy = options?.brokenBy ?? brokenBy ?? "pm";
  } else if (breaches.length >= PACT_STRAINED_THRESHOLD) {
    if (status !== "broken") {
      status = "strained";
    }
  }

  return {
    ...pact,
    status,
    brokenBy,
    breaches,
  };
}

/**
 * Bounded snap-election legitimacy / vote-weight modifier derived from the
 * government's coalition pact state:
 *   - broken by partner: +0.03 (parliamentary-cause legitimacy)
 *   - broken by PM:      -0.06 (opportunism backlash)
 *   - strained:          -0.02
 *   - active / absent:    0
 */
export function pactSnapLegitimacyModifier(
  pact: CoalitionPact | null | undefined,
  worstPactPenaltyInTerm?: number
): number {
  let modifier = 0;
  if (pact) {
    if (pact.status === "broken") {
      if (pact.brokenBy === "partner") {
        modifier = PACT_LEGITIMACY_PARTNER_BROKEN;
      } else if (pact.brokenBy === "pm") {
        modifier = PACT_LEGITIMACY_PM_BROKEN;
      }
    } else if (pact.status === "strained") {
      modifier = PACT_LEGITIMACY_STRAINED;
    }
  }
  if (
    typeof worstPactPenaltyInTerm === "number" &&
    Number.isFinite(worstPactPenaltyInTerm) &&
    worstPactPenaltyInTerm < 0
  ) {
    modifier = Math.min(modifier, worstPactPenaltyInTerm);
  }

  return Math.max(PACT_LEGITIMACY_PM_BROKEN, Math.min(PACT_LEGITIMACY_PARTNER_BROKEN, modifier));
}

/**
 * Apply a bounded confidence gauge drop for coalition pact breaches or withdrawals.
 */
export function applyPactConfidenceDrop(currentGauge: number, drop: number): number {
  const safeGauge = Number.isFinite(currentGauge) ? currentGauge : 100;
  const safeDrop = Number.isFinite(drop) ? Math.max(0, drop) : 0;
  return Math.max(0, Math.min(100, Math.round((safeGauge - safeDrop) * 100) / 100));
}
