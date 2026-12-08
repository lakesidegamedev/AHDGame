import type { Db } from "mongodb";
import { creditIncomeAfterTax, type IncomeCredit } from "@/lib/budget/incomePayout";
import type { IncomePayoutReferenceContext } from "@/lib/budget/incomePayoutContext";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";

export interface DepositInterestRequest {
  source: string;
  now: Date;
  credits: IncomeCredit[];
  apply: (credits: Awaited<ReturnType<typeof creditIncomeAfterTax>>) => void;
}

export async function settleDepositInterestWave(
  db: Db,
  turn: number,
  requests: readonly DepositInterestRequest[],
  reference: IncomePayoutReferenceContext | undefined,
  canBatch: boolean
) {
  const settleChunk = (rows: readonly DepositInterestRequest[]) =>
    settleDepositInterestChunk(db, turn, rows, reference, canBatch);
  for (let offset = 0; offset < requests.length; offset += 12)
    await settleChunk(requests.slice(offset, offset + 12));
}

async function settleDepositInterestChunk(
  db: Db,
  turn: number,
  requests: readonly DepositInterestRequest[],
  reference: IncomePayoutReferenceContext | undefined,
  canBatch: boolean
) {
  const pay = (tx: Db, request: DepositInterestRequest, context = reference) =>
    creditIncomeAfterTax(tx, request.source, turn, request.now, request.credits, {
      referenceContext: context,
    });
  if (requests.length >= 2 && reference && canBatch && !boundSession(db)) {
    const aliases = requests.map(({ source, now }) => ({
      _id: source + ":" + turn,
      kind: "bank_deposit_interest",
      turn,
      status: "applied",
      legs: [],
      createdAt: now,
      completedAt: now,
      projectionsCompletedAt: now,
    }));
    try {
      const paid = await withSessionDb(db, async (tx) => {
        // Tax arrears advance source by source and restart from the opening view on retry.
        const context = {
          ...reference,
          debtsByActor: reference.debtsByActor && new Map(reference.debtsByActor),
        };
        const results: Awaited<ReturnType<typeof pay>>[] = [];
        const settle = async (request: DepositInterestRequest) => {
          results.push(await pay(tx, request, context));
        };
        for (const request of requests) await settle(request);
        await bankMoneyMovesCollection<(typeof aliases)[number]>(tx).insertMany(aliases);
        return { results, debts: context.debtsByActor };
      });
      if (paid.debts)
        for (const [key, debts] of paid.debts) reference.debtsByActor?.set(key, debts);
      requests.forEach((request, index) => request.apply(paid.results[index]!));
      return;
    } catch (error) {
      // The original source receipt remains authoritative after a wave refusal.
      if (!(error instanceof TurnMustStopError) && !isDuplicateKeyError(error)) throw error;
    }
  }
  const settle = async (request: DepositInterestRequest) => request.apply(await pay(db, request));
  for (const request of requests) await settle(request);
}
