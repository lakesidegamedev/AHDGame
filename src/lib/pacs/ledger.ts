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
  return {
    _id: new ObjectId(),
    ...input,
  };
}
