/**
 * Pure rules for vote-record attack ads.
 *
 * When a political group buys an "oppose" campaign ad citing a passed bill
 * where the target candidate recorded a "for" (Yea) or "against" (Nay) vote,
 * the ad receives a bounded effectiveness multiplier and emits a news wire
 * headline referencing the bill title and vote.
 */

import {
  AD_BONUS_CAP,
  currentAdBonus,
  type AdDirection,
  type TargetedAd,
} from "@/lib/campaignTargeting/rules";

export const RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER = 1.2;

export const ENACTED_BILL_STATUSES = new Set<string>(["signed", "ratified"]);

export type RecordAttackVoteChoice = "for" | "against";

export interface RecordAttackBillLike {
  status: string;
  title: string;
  votes?: Readonly<Record<string, string>>;
  otherChamberVotes?: Readonly<Record<string, string>>;
  vetoOverrideVotes?: Readonly<Record<string, string>>;
  overrideVotes?: Readonly<Record<string, string>>;
}

export type RecordAttackAdEvaluation =
  | {
      ok: true;
      vote: RecordAttackVoteChoice;
      voteLabel: "Yea" | "Nay";
      multiplier: number;
      billTitle: string;
      headline: string;
    }
  | {
      ok: false;
      error: string;
    };

export function isEnactedBillStatus(status: string): boolean {
  return ENACTED_BILL_STATUSES.has(status);
}

/**
 * Resolve a candidate's final Yea/Nay vote on a bill across origin chamber,
 * second chamber, and veto-override ballots. Later ballots supersede earlier
 * ones, matching enacted-bill voter accounting. Abstentions return null.
 */
export function resolveCandidateVoteOnBill(
  bill: RecordAttackBillLike,
  voterKey: string
): RecordAttackVoteChoice | null {
  if (!voterKey) return null;
  const orderedMaps = [
    bill.votes,
    bill.otherChamberVotes,
    bill.vetoOverrideVotes,
    bill.overrideVotes,
  ];
  let finalVote: string | undefined;
  for (const map of orderedMaps) {
    if (!map) continue;
    const vote = map[voterKey];
    if (vote === "for" || vote === "against" || vote === "abstain") {
      finalVote = vote;
    }
  }
  return finalVote === "for" || finalVote === "against" ? finalVote : null;
}

export function formatRecordAttackHeadline(input: {
  groupName?: string;
  targetName?: string;
  billTitle: string;
  voteLabel: "Yea" | "Nay";
}): string {
  const groupLabel = input.groupName?.trim() || "A political group";
  const targetLabel = input.targetName?.trim() || "a candidate";
  const titleLabel = input.billTitle.trim() || "an enacted bill";
  return `${groupLabel} launched attack ads targeting ${targetLabel}'s ${input.voteLabel} vote on "${titleLabel}".`;
}

export function evaluateRecordAttackAd(input: {
  direction: AdDirection;
  bill: RecordAttackBillLike | null;
  voterKey: string;
  groupName?: string;
  targetName?: string;
}): RecordAttackAdEvaluation {
  if (input.direction !== "oppose") {
    return {
      ok: false,
      error: "Vote-record citations can only be attached to oppose ads.",
    };
  }
  if (!input.bill) {
    return {
      ok: false,
      error: "Cited bill not found.",
    };
  }
  if (!isEnactedBillStatus(input.bill.status)) {
    return {
      ok: false,
      error: "Only passed bills can be cited in a vote-record attack ad.",
    };
  }
  const vote = resolveCandidateVoteOnBill(input.bill, input.voterKey);
  if (!vote) {
    return {
      ok: false,
      error: "The target candidate does not have a Yea or Nay vote on record for that bill.",
    };
  }
  const voteLabel = vote === "for" ? "Yea" : "Nay";
  const billTitle = input.bill.title.trim() || "Enacted Bill";
  return {
    ok: true,
    vote,
    voteLabel,
    multiplier: RECORD_ATTACK_AD_EFFECTIVENESS_MULTIPLIER,
    billTitle,
    headline: formatRecordAttackHeadline({
      groupName: input.groupName,
      targetName: input.targetName,
      billTitle,
      voteLabel,
    }),
  };
}

/**
 * Scale the marginal ad bonus added by planAdPurchase for a verified
 * vote-record attack ad, strictly preserving AD_BONUS_CAP.
 */
export function applyRecordAttackAdMultiplier(
  planned: TargetedAd[],
  baseAds: TargetedAd[],
  target: { stateId: string; dimension: string; bucket: string },
  currentTurn: number,
  multiplier: number
): TargetedAd[] {
  if (!Number.isFinite(multiplier) || multiplier <= 1) return planned;
  const previousBonus = currentAdBonus(baseAds, target, currentTurn, "oppose");
  return planned.map((ad) => {
    const matches =
      ad.stateId === target.stateId &&
      ad.dimension === target.dimension &&
      ad.bucket === target.bucket &&
      (ad.direction ?? "support") === "oppose";
    if (!matches || typeof ad.bonus !== "number") return ad;
    const baseDelta = Math.max(0, ad.bonus - previousBonus);
    const boosted = Math.min(AD_BONUS_CAP, previousBonus + baseDelta * multiplier);
    return {
      ...ad,
      bonus: Math.round(boosted * 1_000_000) / 1_000_000,
    };
  });
}
