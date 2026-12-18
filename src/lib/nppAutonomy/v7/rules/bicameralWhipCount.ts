import type { NPP } from "@/lib/db/types";
import { projectChamberVote, type WhipCountInput } from "@/lib/nppAutonomy/v6/rules/whipCount";

/** Anti-thrash cooldown (in turns) between coalition renegotiations or no-confidence pushes. */
export const COALITION_ACTION_COOLDOWN_TURNS = 48;

/** Approval ceiling below which opposition blocs coordinate a no-confidence vote. */
export const NO_CONFIDENCE_MAX_GOV_APPROVAL = 38;

export interface BicameralProjectionInput {
  lowerInput: WhipCountInput;
  /** Upper-chamber voters (empty in unicameral systems, skipping upper check). */
  upperVoters: readonly { npp: NPP; seats: number }[];
  upperPlayerSeatsByParty?: Readonly<Record<string, number>>;
  /** Optional executive ideological lean (-5..+5) for presidential veto projection. */
  executiveEconomic?: number | null;
  executiveSocial?: number | null;
  executivePartyId?: string | null;
  /** Veto override supermajority fraction (e.g. 2/3 in US). */
  vetoOverrideRatio?: number;
}

export interface BicameralProjectionResult {
  canPass: boolean;
  lowerFor: number;
  lowerAgainst: number;
  upperFor: number;
  upperAgainst: number;
  likelyVetoed: boolean;
  canOverrideVeto: boolean;
}

/**
 * Project whether a bill can clear BOTH chambers and survive an executive veto
 * (NPP engine 7). Uses already-loaded chamber rosters (zero extra DB reads).
 */
export function projectBicameralPassage(
  input: BicameralProjectionInput
): BicameralProjectionResult {
  const lower = projectChamberVote(input.lowerInput);
  const lowerPasses = lower.forSeats > lower.againstSeats;

  let upperFor = 0;
  let upperAgainst = 0;
  let upperPasses = true;

  if (input.upperVoters.length > 0) {
    const upper = projectChamberVote({
      ...input.lowerInput,
      voters: input.upperVoters,
      playerSeatsByParty: input.upperPlayerSeatsByParty ?? {},
    });
    upperFor = upper.forSeats;
    upperAgainst = upper.againstSeats;
    upperPasses = upperFor > upperAgainst;
  }

  let likelyVetoed = false;
  if (
    input.executivePartyId &&
    input.lowerInput.sponsorParty &&
    input.executivePartyId !== input.lowerInput.sponsorParty &&
    typeof input.executiveEconomic === "number"
  ) {
    const prov = input.lowerInput.bill.provisions?.[0];
    const billEcon =
      prov && "economic" in prov && typeof prov.economic === "number" ? prov.economic : 0;
    const billSoc = prov && "social" in prov && typeof prov.social === "number" ? prov.social : 0;
    const alignment = billEcon * input.executiveEconomic + billSoc * (input.executiveSocial ?? 0);
    if (alignment < -4) likelyVetoed = true;
  }

  const overrideRatio = input.vetoOverrideRatio ?? 2 / 3;
  const lowerTotal = lower.forSeats + lower.againstSeats;
  const upperTotal = upperFor + upperAgainst;
  const lowerOverride = lowerTotal > 0 && lower.forSeats / lowerTotal >= overrideRatio;
  const upperOverride =
    input.upperVoters.length === 0 || (upperTotal > 0 && upperFor / upperTotal >= overrideRatio);
  const canOverrideVeto = !likelyVetoed || (lowerOverride && upperOverride);

  return {
    canPass: lowerPasses && upperPasses && canOverrideVeto,
    lowerFor: lower.forSeats,
    lowerAgainst: lower.againstSeats,
    upperFor,
    upperAgainst,
    likelyVetoed,
    canOverrideVeto,
  };
}

export interface CoalitionPartyCandidate {
  partyId: string;
  seats: number;
  economic: number;
  social: number;
  /** Optional signed historical memory affinity with lead party (-50..+50). */
  memoryAffinity?: number;
}

/**
 * Select the minimal-winning ideologically compatible coalition for a hung
 * parliament (NPP engine 7). Returns partner party IDs (excluding leadParty)
 * or null if no viable majority exists within ideological tolerance.
 */
export function selectMinimalWinningCoalition(args: {
  leadParty: CoalitionPartyCandidate;
  candidates: readonly CoalitionPartyCandidate[];
  majorityThreshold: number;
  maxIdeologicalDistance?: number;
}): string[] | null {
  if (args.leadParty.seats >= args.majorityThreshold) return [];
  const maxDistance = args.maxIdeologicalDistance ?? 4.5;

  const viable = args.candidates
    .filter((c) => c.partyId !== args.leadParty.partyId && c.seats > 0)
    .map((c) => {
      const dist = Math.hypot(
        c.economic - args.leadParty.economic,
        c.social - args.leadParty.social
      );
      const memoryAdjust = -(c.memoryAffinity ?? 0) * 0.03;
      return { candidate: c, effectiveDist: dist + memoryAdjust, rawDist: dist };
    })
    .filter((item) => item.rawDist <= maxDistance)
    .sort((a, b) => a.effectiveDist - b.effectiveDist || b.candidate.seats - a.candidate.seats);

  const partners: string[] = [];
  let totalSeats = args.leadParty.seats;
  for (const item of viable) {
    partners.push(item.candidate.partyId);
    totalSeats += item.candidate.seats;
    if (totalSeats >= args.majorityThreshold) return partners;
  }
  return null;
}

/**
 * Determine whether an opposition bloc should coordinate a parliamentary
 * no-confidence motion (guarded by an anti-thrash cooldown).
 */
export function shouldCoordinateNoConfidence(args: {
  lostMajority: boolean;
  governmentApproval: number;
  turnsSinceLastMotion: number;
  oppositionSeats: number;
  majorityThreshold: number;
}): boolean {
  if (args.turnsSinceLastMotion < COALITION_ACTION_COOLDOWN_TURNS) return false;
  if (args.oppositionSeats < Math.floor(args.majorityThreshold * 0.45)) return false;
  return args.lostMajority || args.governmentApproval <= NO_CONFIDENCE_MAX_GOV_APPROVAL;
}

/**
 * Map published manifesto pledge domains into prioritized standing governing
 * goal domains so winning governments actually legislate their campaign pledges.
 */
export function pledgePriorityDomains(
  pledges: readonly { domain?: string | null; policyDomain?: string | null }[] | undefined
): string[] {
  if (!pledges || pledges.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const pledge of pledges) {
    const domain = (pledge.domain ?? pledge.policyDomain ?? "").trim();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    out.push(domain);
  }
  return out;
}
