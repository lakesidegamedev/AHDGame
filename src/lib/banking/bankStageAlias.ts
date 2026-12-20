import type { Db } from "mongodb";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { reviveObjectIds } from "@/lib/banking/settlementEncoding";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export class BankStageBatchGuardMiss extends Error {}

export type BankStageAlias = {
  _id: string;
  kind: string;
  status: "applied";
  batchKey: string;
  turn: number;
  currency: string;
  event: BankingTransition["event"];
  legs: (BankingTransition["legs"][number] & { applied: true })[];
  projections: {
    collection: string;
    note: string;
    projection: BankingTransition["projections"][number];
    applied: true;
    appliedAt: Date;
  }[];
  createdAt: Date;
  completedAt: Date;
  projectionsCompletedAt: Date;
};

export async function requireFreshBankStageKeys(db: Db, keys: string[]) {
  const existing = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
    { _id: { $in: keys } },
    { projection: { _id: 1 } }
  );
  if (existing) throw new BankStageBatchGuardMiss();
}

export async function insertBankStageAliases(
  tx: Db,
  batchKey: string,
  members: BankingTransition[]
) {
  if (!members.length) return;
  const createdAt = new Date();
  await bankMoneyMovesCollection<BankStageAlias>(tx).insertMany(
    members.map((member) => ({
      _id: member.key,
      kind: member.kind,
      status: "applied",
      batchKey,
      turn: member.turn,
      currency: member.currency,
      event: member.event,
      legs: reviveObjectIds(member.legs).map((leg) => ({ ...leg, applied: true })),
      projections: member.projections.map((projection) => ({
        collection: projection.collection,
        note: projection.note,
        projection,
        applied: true,
        appliedAt: createdAt,
      })),
      createdAt,
      completedAt: createdAt,
      projectionsCompletedAt: createdAt,
    }))
  );
}
