export const JAPAN_JUSTICE_SEATS = 15;
export const JAPAN_GRAND_BENCH_QUORUM = 9;
export const JAPAN_REVIEW_VOTING_TURNS = 8;

export const JAPAN_CASE_TARGET_KINDS = ["law", "order"] as const;
export type JapanCaseTargetKind = (typeof JAPAN_CASE_TARGET_KINDS)[number];
export const JAPAN_JUDICIAL_VOTES = ["uphold", "vacate"] as const;
export type JapanJudicialVote = (typeof JAPAN_JUDICIAL_VOTES)[number];

export function japanCourtCaseId(kind: JapanCaseTargetKind, targetId: string): string {
  return `${kind}:${targetId}`;
}

export function japanCourtVerdict(votes: readonly (JapanJudicialVote | null)[]) {
  if (votes.length !== JAPAN_JUSTICE_SEATS) throw new Error("Incomplete Grand Bench roster");
  const uphold = votes.filter((vote) => vote === "uphold").length;
  const vacate = votes.filter((vote) => vote === "vacate").length;
  const absent = votes.length - uphold - vacate;
  const judgment =
    uphold + vacate < JAPAN_GRAND_BENCH_QUORUM
      ? "no-quorum"
      : vacate > uphold
        ? "vacated"
        : "upheld";
  return { judgment, uphold, vacate, absent } as const;
}
