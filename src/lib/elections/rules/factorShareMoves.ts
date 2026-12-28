/**
 * Why each candidate's share moved between two counts. Every ledger factor is a
 * number of votes, so dividing by the count's total gives its share points, and
 * the change in those points adds up to the change in the candidate's share.
 */
import type {
  CandidateNationalLedger,
  FactorKey,
  FactorLedgerSnapshot,
} from "@/lib/elections/engine/factorLedger";

export interface CandidateShareMove {
  candidateId: string;
  /** Share points gained or lost since the last count. */
  total: number;
  reasons: { key: FactorKey | "field"; label: string; delta: number }[];
}

const tenth = (value: number): number => Math.round(value * 10) / 10 || 0;
const votesIn = (rows: readonly CandidateNationalLedger[]): number =>
  rows.reduce((sum, row) => sum + row.finalVotes, 0);

/** The new ledger with each candidate's move since the last turn's ledger. */
export function withShareMoves(
  ledger: FactorLedgerSnapshot,
  previous: FactorLedgerSnapshot | undefined
): FactorLedgerSnapshot {
  if (!previous) return ledger;
  // The second half of a split turn keeps the comparison its first half made.
  if (previous.recordedTurn >= ledger.recordedTurn)
    return previous.shareMoves ? { ...ledger, shareMoves: previous.shareMoves } : ledger;
  const before = votesIn(previous.byCandidateNational);
  const after = votesIn(ledger.byCandidateNational);
  if (!(before > 0) || !(after > 0)) return ledger;
  const old = new Map(previous.byCandidateNational.map((row) => [row.candidateId, row]));
  const shareMoves = ledger.byCandidateNational.flatMap((row): CandidateShareMove[] => {
    const was = old.get(row.candidateId);
    if (!was) return [];
    const oldVotes = new Map(was.factors.map((factor) => [factor.key, factor.voteDelta]));
    const reasons: CandidateShareMove["reasons"] = row.factors.map((factor) => ({
      key: factor.key,
      label: factor.label,
      delta: tenth(100 * (factor.voteDelta / after - (oldVotes.get(factor.key) ?? 0) / before)),
    }));
    const total = tenth(100 * (row.finalVotes / after - was.finalVotes / before));
    // The starting share shifts when rivals enter or leave; rounding lands here too.
    const field = tenth(total - reasons.reduce((sum, reason) => sum + reason.delta, 0));
    reasons.push({ key: "field", label: "Size of the field", delta: field });
    return [
      { candidateId: row.candidateId, total, reasons: reasons.filter(({ delta }) => delta !== 0) },
    ];
  });
  return { ...ledger, shareMoves };
}
