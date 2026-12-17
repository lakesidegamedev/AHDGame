import type { BankLoan } from "@/lib/db/types/bank";
/**
 * Read projection that leaves out the money-move settlement history.
 *
 * Every document a money move credits or debits keeps up to SETTLED_KEYS_CAP
 * settlement stamps in `settledKeys`. Only the settlement protocol reads them,
 * with its own projection. On corporations they are about four fifths of the
 * document, so a turn read that loads whole corporations for anything else
 * should exclude them.
 */
export const SETTLEMENT_HISTORY_EXCLUDED = { settledKeys: 0 } as const;

// The initial pass and the read under the construction lease use the same
// terms. Delivery receipts and their generations are read by settlement.
export const NAMED_LOAN_SERVICE_FIELDS = {
  _id: 1,
  bankCorporationId: 1,
  charteredTurn: 1,
  currency: 1,
  borrowerType: 1,
  borrowerId: 1,
  principal: 1,
  outstanding: 1,
  ratePercent: 1,
  originatedTurn: 1,
  termTurns: 1,
  status: 1,
  arrearsTurns: 1,
  unpaidInterest: 1,
  lastProcessedTurn: 1,
  constructionCollateral: 1,
  constructionSettlementOwner: 1,
  sbaLine: 1,
} as const satisfies Partial<Record<keyof BankLoan, 1>>;
