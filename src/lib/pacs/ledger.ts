import { ObjectId } from "mongodb";
import type {
  PoliticalGroupLedgerEntry,
  PoliticalLedgerEntryType,
} from "@/lib/db/types/politicalGroup";

export function makePoliticalLedgerEntry(input: {
  groupId: ObjectId;
  countryId: PoliticalGroupLedgerEntry["countryId"];
  turn: number;
  createdAt: Date;
  type: PoliticalLedgerEntryType;
  direction: "credit" | "debit";
  amount: number;
  actorKind?: PoliticalGroupLedgerEntry["actorKind"];
  actorId?: ObjectId | string;
  actorName?: string;
  targetKind?: PoliticalGroupLedgerEntry["targetKind"];
  targetId?: ObjectId | string;
  targetName?: string;
  billId?: ObjectId;
  electionId?: ObjectId;
  candidateId?: ObjectId;
  memo?: string;
  idempotencyKey?: string;
}): PoliticalGroupLedgerEntry {
  // Optional fields arrive as explicit `undefined` from callers that pass a
  // request's Idempotency-Key straight through. The driver serialises those as
  // null, which collides on the sparse unique idempotencyKey index once a
  // second unkeyed entry is written. Leave absent fields out entirely.
  const entry: Record<string, unknown> = { _id: new ObjectId() };
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) entry[key] = value;
  }
  return entry as unknown as PoliticalGroupLedgerEntry;
}
