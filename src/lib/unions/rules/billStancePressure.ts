import { unionApproval } from "@/lib/unions/unionDues";

/** Pull of one union whose members fully back it. A soft whip is 30. */
const PULL_PER_UNION = 10;
/** Ceiling on all unions together, so a pile of small unions cannot carry a bill. */
export const MAX_UNION_BILL_PULL = 20;

export interface UnionBillStanceInput {
  stance: "endorse" | "oppose";
  union: { approval?: number; suspended?: boolean };
}

/** Net union pull on a bill: positive towards passing. Scaled by how far members back each union. */
export function unionBillPull(stances: readonly UnionBillStanceInput[]): number {
  let pull = 0;
  for (const { stance, union } of stances) {
    if (union.suspended) continue;
    const weight = PULL_PER_UNION * (unionApproval(union) / 100);
    pull += stance === "endorse" ? weight : -weight;
  }
  return Math.max(-MAX_UNION_BILL_PULL, Math.min(MAX_UNION_BILL_PULL, pull));
}

/** Left-leaning politicians listen to unions more, right-leaning ones less. Economic runs -5 to 5. */
export function unionPullOnNpp(pull: number, economic: number | undefined): number {
  const lean = Math.max(-5, Math.min(5, economic ?? 0));
  return Math.round(pull * (1 - lean / 10) * 10) / 10;
}
