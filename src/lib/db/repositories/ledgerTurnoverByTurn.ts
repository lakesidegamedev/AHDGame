import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "./source";

export type LedgerTurnoverByTurnDoc = {
  _id: number;
  accounts: { account: string; turnover: number }[];
  entryCount?: number;
  computedAt: Date;
};

type TurnoverColumns = Omit<LedgerTurnoverByTurnDoc, "accounts"> & {
  names: string[];
  amounts: number[];
  accountCount: number;
};

export type CompletedLedgerTurn = LedgerTurnoverByTurnDoc | TurnoverColumns;

/**
 * Typed handle on the `ledgerTurnoverByTurn` collection. Every read and write of this
 * collection goes through a handle from here; the data access ratchet rejects
 * a direct `.collection("ledgerTurnoverByTurn")` anywhere else. Pass a document type only when
 * a call site deliberately reads a narrower shape.
 */
export function ledgerTurnoverByTurnCollection<TSchema extends Document = Document>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("ledgerTurnoverByTurn");
}
