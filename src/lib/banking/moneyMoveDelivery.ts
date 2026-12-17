import type { Collection, ObjectId } from "mongodb";

export interface MoneyMoveOptions {
  onCreditsAcknowledged?: () => void;
  /** Reuse complete pre-claim target metadata for individual legs of a fresh transfer. */
  reuseCashPreflight?: boolean;
}

export interface LegReceipt {
  key: string;
  index: number;
  generation: number;
  outcome: "applied" | "rejected";
  error?: string;
}

export interface LegTarget {
  _id: unknown;
  settledKeys?: string[];
  pendingMoneyMoveReceipt?: LegReceipt;
  moneyMoveRevision?: number;
}

export type BatchLegTarget = Omit<LegTarget, "_id"> & { _id: string | number | ObjectId };

export interface BatchDelivery {
  collection: string;
  targets: Collection<BatchLegTarget> | null;
  delivered: Set<number>;
  receipts: Map<number, LegReceipt>;
}
