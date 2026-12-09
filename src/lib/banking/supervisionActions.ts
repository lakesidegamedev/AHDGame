import { ObjectId, type Db } from "mongodb";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { getCurrentTurn } from "@/lib/currentTurn";
import { getReserveRequirement } from "@/lib/banking/reserves";
import { revokeCharter } from "@/lib/banking/charter";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { oid } from "@/lib/banking/rules/boundary";
import {
  canChairRevokeBankCharter,
  evaluateSupervisoryStressTest,
  maxTargetedLiquidityForBank,
  validateSupervisoryOrderInput,
  type SupervisoryOrder,
  type SupervisoryStressTestResult,
} from "@/lib/banking/rules/supervision";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export type SupervisionActionResult<T = Record<string, unknown>> =
  ({ ok: true } & T) | { ok: false; status: number; error: string };

async function loadActiveBankInCurrency(db: Db, corporationId: string, currency: CurrencyCode) {
  if (!ObjectId.isValid(corporationId)) return null;
  const corp = await corporationsCollection(db).findOne(
    {
      _id: new ObjectId(corporationId),
      "bankCharter.currency": currency,
      "bankCharter.status": "active",
    },
    { projection: { _id: 1, name: 1, bankCharter: 1 } }
  );
  if (!corp?.bankCharter) return null;
  return corp;
}

/** Impose or lift Prompt Corrective Action restrictions on a single chartered bank. */
export async function applySupervisoryPcaOrder(
  db: Db,
  input: {
    corporationId: string;
    currency: CurrencyCode;
    actorName: string;
    dividendFreeze?: boolean;
    lendingCapFraction?: number | null;
    maxDepositOffset?: number | null;
    reason?: string;
  }
): Promise<SupervisionActionResult<{ order: SupervisoryOrder | null }>> {
  const valid = validateSupervisoryOrderInput(input);
  if (!valid.ok) return { ok: false, status: 400, error: valid.error };

  const corp = await loadActiveBankInCurrency(db, input.corporationId, input.currency);
  if (!corp)
    return { ok: false, status: 404, error: "Active chartered bank not found in this currency" };

  const turn = await getCurrentTurn(db);
  const clearing =
    !input.dividendFreeze &&
    (input.lendingCapFraction === null ||
      input.lendingCapFraction === undefined ||
      input.lendingCapFraction >= 1) &&
    (input.maxDepositOffset === null || input.maxDepositOffset === undefined);

  const nextOrder: SupervisoryOrder | null = clearing
    ? null
    : {
        dividendFreeze: input.dividendFreeze === true,
        lendingCapFraction:
          typeof input.lendingCapFraction === "number" && input.lendingCapFraction < 1
            ? input.lendingCapFraction
            : null,
        maxDepositOffset:
          typeof input.maxDepositOffset === "number" ? input.maxDepositOffset : null,
        imposedBy: input.actorName,
        imposedAtTurn: turn,
        reason: input.reason?.trim() || undefined,
      };

  await corporationsCollection(db).updateOne(
    { _id: corp._id, "bankCharter.status": "active" },
    {
      $set: {
        "bankCharter.supervisoryOrder": nextOrder,
        updatedAt: new Date(),
      },
    }
  );

  emitBankingAuditEvent(
    {
      kind: "charter.issued",
      command: "bank.supervision.pcaOrder",
      turn,
      outcome: "ok",
      currency: input.currency,
      bankId: corp._id.toString(),
      meta: {
        cleared: clearing,
        dividendFreeze: nextOrder?.dividendFreeze ?? false,
        lendingCapFraction: nextOrder?.lendingCapFraction ?? null,
        maxDepositOffset: nextOrder?.maxDepositOffset ?? null,
      },
    },
    db
  );

  return { ok: true, order: nextOrder };
}

/** Advance targeted emergency liquidity to ONE specific chartered bank. */
export async function executeTargetedBankLiquidity(
  db: Db,
  input: {
    corporationId: string;
    currency: CurrencyCode;
    amount: number;
    actorName: string;
    operationId: string;
    reason?: string;
  }
): Promise<SupervisionActionResult<{ amount: number; bankName: string }>> {
  const whole = Math.floor(input.amount);
  if (!Number.isSafeInteger(whole) || whole <= 0) {
    return { ok: false, status: 400, error: "Liquidity amount must be a positive whole number" };
  }

  const [corp, policy, turn] = await Promise.all([
    loadActiveBankInCurrency(db, input.corporationId, input.currency),
    loadBankingPolicy(db),
    getCurrentTurn(db),
  ]);
  if (!corp || !corp.bankCharter) {
    return { ok: false, status: 404, error: "Active chartered bank not found in this currency" };
  }

  const maxAllowed = maxTargetedLiquidityForBank(corp.bankCharter, {
    playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, input.currency),
  });
  if (maxAllowed <= 0) {
    return {
      ok: false,
      status: 409,
      error: "This bank has no remaining targeted liquidity headroom under its deposit cap",
    };
  }
  if (whole > maxAllowed) {
    return {
      ok: false,
      status: 400,
      error: `Requested liquidity exceeds this bank's supervisory cap (max ${maxAllowed.toLocaleString()})`,
    };
  }

  const countryId = getCountryIdForCurrency(input.currency);
  const centralBankId = getBankId(countryId);
  const settled = await settleTransition(db, {
    key: `supervision:targeted-liquidity:${input.operationId}`,
    kind: "cb_targeted_liquidity",
    turn,
    currency: input.currency,
    legs: [
      { kind: "mint", amount: whole, note: "central bank targeted supervisory liquidity advance" },
      {
        kind: "credit",
        amount: whole,
        collection: "corporations",
        filter: { _id: oid(corp._id.toString()), "bankCharter.status": "active" },
        path: "bankCharter.cashReserves",
        note: "targeted emergency liquidity credited to bank vault",
      },
    ],
    projections: [
      {
        collection: "corporations",
        filter: { _id: oid(corp._id.toString()), "bankCharter.status": "active" },
        update: {
          $inc: {
            "bankCharter.cbMarginDebt": whole,
            "bankCharter.cbLiquidityAdvanceDebt": whole,
          },
        },
        note: "record interest-free central bank liquidity advance",
      },
      {
        collection: "centralBanks",
        filter: { _id: centralBankId },
        update: {
          $inc: { netMoneyCreatedLifetime: whole },
          $push: {
            monetaryOperations: {
              $each: [
                {
                  type: "liquidity_injection",
                  turn,
                  amount: whole,
                  moneySupplyDelta: 0,
                  reserveDelta: whole,
                  banksCredited: 1,
                  actorName: input.actorName,
                  reason: input.reason?.trim() || `Targeted liquidity to ${corp.name}`,
                  createdAt: new Date(),
                },
              ],
              $slice: -30,
            },
          },
        },
        note: "record targeted liquidity on central bank ledger",
      },
    ],
    event: {
      kind: "charter.issued",
      command: "bank.supervision.targetedLiquidity",
      amount: whole,
      meta: { bankName: corp.name, reason: input.reason ?? null },
    },
  });

  if (settled.status === "rejected" || settled.status === "partial" || settled.error) {
    return {
      ok: false,
      status: 409,
      error: settled.error ?? "Targeted liquidity settlement could not be completed",
    };
  }

  return { ok: true, amount: whole, bankName: corp.name };
}

/** Run an on-demand supervisory stress test on one chartered bank. */
export async function runSupervisoryStressTest(
  db: Db,
  input: {
    corporationId: string;
    currency: CurrencyCode;
    loanLossRate?: number;
    depositRunRate?: number;
  }
): Promise<SupervisionActionResult<{ bankName: string; stressTest: SupervisoryStressTestResult }>> {
  const [corp, reserveRatio, policy] = await Promise.all([
    loadActiveBankInCurrency(db, input.corporationId, input.currency),
    getReserveRequirement(db, input.currency),
    loadBankingPolicy(db),
  ]);
  if (!corp || !corp.bankCharter) {
    return { ok: false, status: 404, error: "Active chartered bank not found in this currency" };
  }

  const stressTest = evaluateSupervisoryStressTest(
    corp.bankCharter,
    reserveRatio,
    { loanLossRate: input.loanLossRate, depositRunRate: input.depositRunRate },
    { playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, input.currency) }
  );

  return { ok: true, bankName: corp.name, stressTest };
}

/** Chair/admin receivership revocation for a distressed bank charter. */
export async function superviseRevokeBankCharter(
  db: Db,
  input: {
    corporationId: string;
    currency: CurrencyCode;
    isAdmin: boolean;
    reason: string;
  }
): Promise<SupervisionActionResult<{ bankName: string; refundedCapital: number }>> {
  const corp = await loadActiveBankInCurrency(db, input.corporationId, input.currency);
  if (!corp || !corp.bankCharter) {
    return { ok: false, status: 404, error: "Active chartered bank not found in this currency" };
  }
  const gate = canChairRevokeBankCharter({ isAdmin: input.isAdmin, charter: corp.bankCharter });
  if (!gate.ok) return { ok: false, status: 403, error: gate.reason };

  const revoked = await revokeCharter(
    db,
    corp._id,
    input.reason.trim() || "Central bank supervisory receivership"
  );
  if (!revoked.ok) return { ok: false, status: 409, error: revoked.error };

  return { ok: true, bankName: corp.name, refundedCapital: revoked.refundedCapital };
}
