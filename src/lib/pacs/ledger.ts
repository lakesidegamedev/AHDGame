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
  citedBillId?: ObjectId;
  citedBillTitle?: string;
  electionId?: ObjectId;
  candidateId?: ObjectId;
  memo?: string;
  idempotencyKey?: string;
}): PoliticalGroupLedgerEntry {
  // Optional fields arrive as explicit `undefined` from callers that pass a
  // request's Idempotency-Key straight through. The driver serialises those as
  // null, which collides on the sparse unique idempotencyKey index once a
  // second unkeyed entry is written. Leave absent fields out entirely.
  const entry: PoliticalGroupLedgerEntry = {
    _id: new ObjectId(),
    groupId: input.groupId,
    countryId: input.countryId,
    turn: input.turn,
    createdAt: input.createdAt,
    type: input.type,
    direction: input.direction,
    amount: input.amount,
  };
  if (input.actorKind !== undefined) entry.actorKind = input.actorKind;
  if (input.actorId !== undefined) entry.actorId = input.actorId;
  if (input.actorName !== undefined) entry.actorName = input.actorName;
  if (input.targetKind !== undefined) entry.targetKind = input.targetKind;
  if (input.targetId !== undefined) entry.targetId = input.targetId;
  if (input.targetName !== undefined) entry.targetName = input.targetName;
  if (input.billId !== undefined) entry.billId = input.billId;
  if (input.citedBillId !== undefined) entry.citedBillId = input.citedBillId;
  if (input.citedBillTitle !== undefined) entry.citedBillTitle = input.citedBillTitle;
  if (input.electionId !== undefined) entry.electionId = input.electionId;
  if (input.candidateId !== undefined) entry.candidateId = input.candidateId;
  if (input.memo !== undefined) entry.memo = input.memo;
  if (input.idempotencyKey !== undefined) entry.idempotencyKey = input.idempotencyKey;
  return entry;
}
