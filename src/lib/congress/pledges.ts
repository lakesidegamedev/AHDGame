/**
 * Public vote pledges. A pledge is information only: it never writes, binds or
 * overrides a member's vote. These helpers derive the public tally and the
 * broken-promise record from the bill document.
 */

export type PledgeStance = "for" | "against" | "undecided";
export type BillVote = "for" | "against" | "abstain";

export interface BillPledge {
  stance: PledgeStance;
  at: Date;
}

export interface PledgeTally {
  for: number;
  against: number;
  undecided: number;
  total: number;
}

export function tallyPledges(pledges: Record<string, BillPledge> | undefined): PledgeTally {
  const tally: PledgeTally = { for: 0, against: 0, undecided: 0, total: 0 };
  for (const pledge of Object.values(pledges ?? {})) {
    if (pledge.stance === "for") tally.for += 1;
    else if (pledge.stance === "against") tally.against += 1;
    else tally.undecided += 1;
    tally.total += 1;
  }
  return tally;
}

export interface BrokenPledge {
  characterId: string;
  stance: "for" | "against";
  vote: BillVote;
}

/**
 * Pledges a member has visibly contradicted once their vote is recorded.
 * Undecided pledges never break. An abstention against a committed pledge
 * counts as broken, because the member promised a side.
 */
export function brokenPledges(
  pledges: Record<string, BillPledge> | undefined,
  votes: Record<string, BillVote> | undefined
): BrokenPledge[] {
  const broken: BrokenPledge[] = [];
  for (const [characterId, pledge] of Object.entries(pledges ?? {})) {
    if (pledge.stance === "undecided") continue;
    const vote = votes?.[characterId];
    if (!vote || vote === pledge.stance) continue;
    broken.push({ characterId, stance: pledge.stance, vote });
  }
  return broken.sort((a, b) => a.characterId.localeCompare(b.characterId));
}

/** The public record line for one member, or null while the vote is open. */
export function pledgeOutcome(
  pledge: BillPledge | undefined,
  vote: BillVote | undefined
): "kept" | "broken" | "pending" | "none" {
  if (!pledge) return "none";
  if (pledge.stance === "undecided") return "pending";
  if (!vote) return "pending";
  return vote === pledge.stance ? "kept" : "broken";
}
