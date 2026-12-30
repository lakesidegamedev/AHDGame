import { describe, expect, it } from "vitest";
import type { FactorLedgerSnapshot } from "@/lib/elections/engine/factorLedger";
import { withShareMoves } from "./factorShareMoves";

const ledger = (recordedTurn: number, campaign: number): FactorLedgerSnapshot => ({
  recordedTurn,
  byCandidateNational: [
    {
      candidateId: "a",
      nominalWeight: 500,
      finalVotes: 500 + campaign,
      factors: [{ key: "campaign", label: "Campaign", voteDelta: campaign }],
    },
    { candidateId: "b", nominalWeight: 500, finalVotes: 500 - campaign, factors: [] },
  ],
});

describe("withShareMoves", () => {
  it("turns factor votes into share points that add up", () => {
    const next = withShareMoves(ledger(5, 60), ledger(4, 10));
    expect(next.shareMoves?.[0]).toEqual({
      candidateId: "a",
      total: 5,
      reasons: [{ key: "campaign", label: "Campaign", delta: 5 }],
    });
  });

  it("keeps the first half's comparison and skips a first count", () => {
    const early = withShareMoves(ledger(5, 60), ledger(4, 10));
    expect(withShareMoves(ledger(5, 90), early).shareMoves).toEqual(early.shareMoves);
    expect(withShareMoves(ledger(5, 60), undefined).shareMoves).toBeUndefined();
  });
});
