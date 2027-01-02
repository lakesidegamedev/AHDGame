import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { BankSovereignClaim, FederalBudget } from "@/lib/db/types/budget";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import type { LedgerEntry } from "@/lib/ledger/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { BOND_UNIT_FACE_VALUE } from "@/lib/constants/bonds";
import { roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";
import { ensureFund } from "@/lib/banking/insurance";
import {
  resumeSettlement,
  settleTransition,
  type SettlementResult,
} from "@/lib/banking/settlementJournal";
import { settleAtomicDocumentTransition } from "@/lib/banking/atomicDocumentSettlement";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { insertBankStageAliases, BankStageBatchGuardMiss } from "@/lib/banking/npcBulkLoanService";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import { isDuplicateKeyError } from "@/lib/api/errors";
import {
  cashDeltaIsRepresented,
  representedCashDelta,
} from "@/lib/banking/rules/representedCashDelta";
import { oid, type BankingTransition } from "@/lib/banking/rules/boundary";
import { bankSovereignMaturityCostBasis } from "@/lib/banking/rules/sovereignClaims";
import { bankSovereignMaturityClaimId } from "@/lib/banking/rules/bankTreasury";
import { remarkBankTreasuryAfterMaturity } from "@/lib/banking/bankTreasury";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

type ClaimReceiptRow = { _id: string; kind?: string; turn?: number; status?: string };

const CLAIM_RECEIPT_SUFFIXES = [
  ":bank:",
  ":insurance:",
  ":orphan-insurance:",
  ":funding:",
] as const;

function escapeRegex(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/**
 * Match ids starting with any of the prefixes. Each branch is a plain anchored
 * prefix, which the server answers with a bounded `_id` range. An alternation
 * such as `^id:(bank|insurance):` is not a simple prefix, so the server walks
 * the whole `_id` index for it instead.
 */
function idPrefixFilter(prefixes: readonly string[]) {
  return { $or: prefixes.map((prefix) => ({ _id: { $regex: `^${escapeRegex(prefix)}` } })) };
}

function claimIdFromReceipt(receiptId: string): string {
  return receiptId.replace(/:(bank|insurance|orphan-insurance|funding):.*$/, "");
}

/**
 * Every settlement receipt a claim book's claims could own, in one read instead
 * of two reads per claim. A claim book that outlives its funding is swept again
 * on every maturity and every Treasury turn, so the per-claim lookups used to
 * multiply the retries by the number of bonds in the wave.
 */
async function loadClaimReceipts(
  db: Db,
  claimIds: readonly string[]
): Promise<Map<string, ClaimReceiptRow[]>> {
  const byClaim = new Map<string, ClaimReceiptRow[]>();
  const unique = [...new Set(claimIds)];
  if (unique.length === 0) return byClaim;
  const journal = bankMoneyMovesCollection<ClaimReceiptRow>(db);
  const singleton = unique.length === 1;
  const suffixes = singleton
    ? CLAIM_RECEIPT_SUFFIXES.filter((suffix) => suffix !== ":funding:")
    : CLAIM_RECEIPT_SUFFIXES;
  const [receipts, singletonFunding] = await Promise.all([
    journal
      .find(idPrefixFilter(unique.flatMap((id) => suffixes.map((suffix) => id + suffix))), {
        projection: { _id: 1, kind: 1, turn: 1, status: 1 },
      })
      .toArray(),
    singleton
      ? journal
          .find(
            { _id: { $regex: `^${escapeRegex(unique[0]!)}:funding:` }, status: "partial" },
            { projection: { _id: 1 } }
          )
          .toArray()
      : [],
  ]);
  const rows = [
    ...receipts,
    ...singletonFunding.map((receipt) => ({ ...receipt, status: "partial" })),
  ];
  for (const row of rows) {
    const claimId = claimIdFromReceipt(String(row._id));
    const existing = byClaim.get(claimId);
    if (existing) existing.push(row);
    else byClaim.set(claimId, [row]);
  }
  return byClaim;
}

/** Claims whose payout receipt already landed, in one read per bond. */
async function loadPaidClaimIds(
  db: Db,
  claims: readonly BankSovereignClaim[],
  input: { turn: number; treasuryCashLedgerEnabled?: boolean }
): Promise<Set<string>> {
  const paid = new Set<string>();
  if (claims.length === 0) return paid;
  const rows =
    input.treasuryCashLedgerEnabled === true
      ? await bankMoneyMovesCollection<{ _id: string }>(db)
          .find(
            {
              ...idPrefixFilter(
                claims.flatMap((claim) => [`${claim.id}:bank:`, `${claim.id}:insurance:`])
              ),
              status: "applied",
            },
            { projection: { _id: 1 } }
          )
          .toArray()
      : await bankMoneyMovesCollection<{ _id: string }>(db)
          .find(
            {
              _id: { $in: claims.map((claim) => `${claim.id}:funding:${input.turn}`) },
              status: "applied",
            },
            { projection: { _id: 1 } }
          )
          .toArray();
  for (const row of rows) {
    const claimId = String(row._id).replace(/:(bank|insurance|funding):.*$/, "");
    paid.add(claimId);
  }
  return paid;
}

/** Add a stable principal claim before the legacy holder payout loop can run. */
export async function addBankMaturityClaims(
  db: Db,
  input: {
    budgetId: string;
    countryId: string;
    currencyCode: CurrencyCode;
    turn: number;
    bond: Bond;
    anchorRate?: number;
    ledgerShadow?: boolean;
    treasuryCashLedgerEnabled?: boolean;
  }
): Promise<BankSovereignClaim[]> {
  const unitsByEpoch = new Map<
    string,
    { bankId: ObjectId; charteredTurn: number; units: number }
  >();
  const holderCostBasisInputs = (input.bond.holders ?? []).flatMap((holder) =>
    holder.bankId && Number.isSafeInteger(holder.charteredTurn)
      ? [
          {
            bankId: holder.bankId.toHexString(),
            charteredTurn: holder.charteredTurn!,
            units: holder.units,
            avgCostPerUnit: holder.avgCostPerUnit,
            tradeId: holder.bankTreasuryTradeId,
          },
        ]
      : []
  );
  for (const holder of input.bond.holders ?? []) {
    if (!holder.bankId || !Number.isSafeInteger(holder.charteredTurn)) continue;
    if (holder.bankTreasuryTradeId) continue;
    const key = `${holder.bankId.toHexString()}:${holder.charteredTurn}`;
    const existing = unitsByEpoch.get(key) ?? {
      bankId: holder.bankId,
      charteredTurn: holder.charteredTurn!,
      units: 0,
    };
    existing.units += Math.max(0, holder.units);
    unitsByEpoch.set(key, existing);
  }
  const built: BankSovereignClaim[] = [];
  for (const holder of unitsByEpoch.values()) {
    const amountLocal = roundSavingsAmount(holder.units * BOND_UNIT_FACE_VALUE, input.currencyCode);
    if (amountLocal <= 0) continue;
    const costBasisLocal = bankSovereignMaturityCostBasis(
      holderCostBasisInputs,
      holder.bankId.toHexString(),
      holder.charteredTurn,
      input.currencyCode
    );
    built.push({
      id: bankSovereignMaturityClaimId(
        input.bond._id.toHexString(),
        holder.bankId.toHexString(),
        holder.charteredTurn
      ),
      kind: "maturity",
      bankId: holder.bankId.toHexString(),
      charteredTurn: holder.charteredTurn,
      bondId: input.bond._id.toHexString(),
      ...(input.treasuryCashLedgerEnabled === true ? { dueTurn: input.bond.maturityTurn } : {}),
      countryId: input.countryId,
      currencyCode: input.currencyCode,
      amountLocal,
      ...(costBasisLocal !== null ? { costBasisLocal } : {}),
      turn: input.turn,
      ledgerCreatedAt: new Date(),
      ...(input.anchorRate !== undefined ? { anchorRate: input.anchorRate } : {}),
      ...(input.ledgerShadow ? { ledgerShadow: true } : {}),
      ...(input.treasuryCashLedgerEnabled ? { treasuryCashLedgerEnabled: true } : {}),
    });
  }
  // A paid bank leg belongs to the immutable due claim, not its funding turn.
  // BondTurn can replay in a later turn while non-bank holders still await
  // cash, so recover the terminal witness before deciding whether to push.
  const paidIds =
    built.length === 0
      ? new Set<string>()
      : await loadPaidClaimIds(db, built, {
          turn: input.turn,
          treasuryCashLedgerEnabled: input.treasuryCashLedgerEnabled,
        });
  const pending: BankSovereignClaim[] = [];
  const resolved = new Map<string, BankSovereignClaim>();
  for (const claim of built) {
    const frozenPaid =
      input.treasuryCashLedgerEnabled === true &&
      input.bond.sovereignMaturityClaim?.paidBankClaimIds?.includes(claim.id);
    if (paidIds.has(claim.id) || frozenPaid) {
      if (input.treasuryCashLedgerEnabled && paidIds.has(claim.id))
        await recordMaturityBankPayment(db, claim);
      continue;
    }
    pending.push(claim);
  }
  if (pending.length === 0) return [];

  // One projected read of the book decides which claims are already frozen,
  // so the normal replay pays for one read and one guarded push per bond
  // instead of two reads per bank epoch.
  const book = await federalBudgetCollection(db).findOne(
    { _id: input.budgetId },
    { projection: { bankSovereignClaims: 1 } }
  );
  const frozenById = new Map((book?.bankSovereignClaims ?? []).map((row) => [row.id, row]));
  for (const claim of pending) {
    const saved = frozenById.get(claim.id);
    if (!saved) continue;
    if (
      saved.amountLocal !== claim.amountLocal ||
      saved.charteredTurn !== claim.charteredTurn ||
      saved.treasuryCashLedgerEnabled !== claim.treasuryCashLedgerEnabled ||
      (saved.dueTurn !== undefined && saved.dueTurn !== claim.dueTurn)
    )
      throw new Error(`Bank maturity claim ${claim.id} changed after it was frozen`);
    resolved.set(claim.id, saved);
  }
  const missing = pending.filter((claim) => !resolved.has(claim.id));

  // One guarded push for every claim this bond still needs. A competing writer
  // that froze part of the book between the read and the push makes the guard
  // refuse it; that case falls back to the per-claim comparison below.
  if (missing.length > 0) {
    const pushed = await federalBudgetCollection(db).updateOne(
      {
        _id: input.budgetId,
        "bankSovereignClaims.id": { $nin: missing.map((claim) => claim.id) },
      },
      { $push: { bankSovereignClaims: { $each: missing } } }
    );
    if (pushed.matchedCount === 1) {
      for (const claim of missing) resolved.set(claim.id, claim);
    } else {
      for (const claim of missing) {
        const existing = await federalBudgetCollection(db).findOne(
          { _id: input.budgetId, "bankSovereignClaims.id": claim.id },
          { projection: { bankSovereignClaims: 1 } }
        );
        const saved = existing?.bankSovereignClaims?.find((row) => row.id === claim.id);
        if (!saved) {
          const result = await federalBudgetCollection(db).updateOne(
            { _id: input.budgetId, "bankSovereignClaims.id": { $ne: claim.id } },
            { $push: { bankSovereignClaims: claim } }
          );
          if (result.matchedCount === 1) {
            resolved.set(claim.id, claim);
            continue;
          }
        }
        if (
          !saved ||
          saved.amountLocal !== claim.amountLocal ||
          saved.charteredTurn !== claim.charteredTurn ||
          saved.treasuryCashLedgerEnabled !== claim.treasuryCashLedgerEnabled ||
          (saved.dueTurn !== undefined && saved.dueTurn !== claim.dueTurn)
        )
          throw new Error(`Bank maturity claim ${claim.id} changed after it was frozen`);
        resolved.set(claim.id, saved);
      }
    }
  }
  return built.flatMap((claim) => {
    const row = resolved.get(claim.id);
    return row ? [row] : [];
  });
}

async function recordMaturityBankPayment(db: Db, claim: BankSovereignClaim): Promise<void> {
  if (
    claim.kind !== "maturity" ||
    !claim.bondId ||
    !Number.isSafeInteger(claim.dueTurn) ||
    !ObjectId.isValid(claim.bondId)
  )
    return;
  const bondId = new ObjectId(claim.bondId);
  const quoteId = `sovereign-maturity:${claim.bondId}:${claim.dueTurn}`;
  const result = await bondsCollection(db).updateOne(
    {
      _id: bondId,
      issuerType: "sovereign",
      maturityTurn: claim.dueTurn,
      "sovereignMaturityClaim.id": quoteId,
      "sovereignMaturityClaim.paidBankClaimIds": { $ne: claim.id },
    },
    { $push: { "sovereignMaturityClaim.paidBankClaimIds": claim.id } }
  );
  if (result.matchedCount === 0) {
    const bond = await bondsCollection(db).findOne(
      { _id: bondId },
      { projection: { sovereignMaturityClaim: 1, matured: 1 } }
    );
    if (!bond?.matured && bond?.sovereignMaturityClaim?.id !== quoteId)
      throw new Error(`Paid bank maturity claim ${claim.id} lost its due-turn quote`);
  }
}

type CorporationCharterState = Pick<Corporation, "_id" | "bankCharter" | "bankSovereignEscrows">;

function escrowPath(claim: BankSovereignClaim): string {
  return `bankSovereignEscrows.${claim.id}.amountLocal`;
}

function fundingTransition(
  claim: BankSovereignClaim,
  budgetId: string,
  attemptTurn: number,
  key = `${claim.id}:funding:${attemptTurn}`,
  resetTarget?: ResetTreasuryCashTarget
): BankingTransition {
  const cashLedger = claim.treasuryCashLedgerEnabled === true;
  const projections: BankingTransition["projections"] = [];
  if (cashLedger) {
    projections.push({
      collection: "federalBudget",
      filter: { _id: budgetId },
      update: { $inc: { treasuryBalance: -claim.amountLocal } },
      note: "Keep the signed fiscal-position record in step with the funded claim",
    });
    if (claim.ledgerShadow) {
      projections.push(fundingLedgerProjection(claim, key, attemptTurn, "government"));
      projections.push(fundingLedgerProjection(claim, key, attemptTurn, "government_cash"));
    }
  }
  const debitReset = cashLedger && resetTarget !== undefined;
  return {
    key,
    kind: `sovereign_bank_${claim.kind}_escrow_funding`,
    turn: attemptTurn,
    currency: claim.currencyCode,
    legs: [
      {
        kind: "debit",
        amount: claim.amountLocal,
        collection: debitReset ? resetTarget.collection : "federalBudget",
        filter: debitReset
          ? { ...resetTarget.filter, cash: { $gte: claim.amountLocal } }
          : cashLedger
            ? { _id: budgetId, treasuryCashLocal: { $gte: claim.amountLocal } }
            : { _id: budgetId, treasuryBalance: { $gte: claim.amountLocal } },
        path: debitReset ? resetTarget.path : cashLedger ? "treasuryCashLocal" : "treasuryBalance",
        note: `Fund sovereign ${claim.kind} claim from treasury cash`,
      },
      {
        kind: "credit",
        amount: claim.amountLocal,
        collection: "corporations",
        filter: { _id: oid(claim.bankId) },
        path: escrowPath(claim),
        note: `Hold funded sovereign ${claim.kind} claim outside the replaceable charter`,
      },
    ],
    projections,
    event: {
      kind: "monetary.executed",
      command: `turn.sovereignBank.${claim.kind}.fundEscrow`,
      subjectType: "bank",
      subjectId: claim.bankId,
      amount: claim.amountLocal,
      meta: { claimKind: claim.kind, bondId: claim.bondId ?? "aggregate" },
    },
  };
}

function orphanInsuranceTransition(
  claim: BankSovereignClaim,
  budgetId: string,
  attemptTurn: number,
  resetTarget?: ResetTreasuryCashTarget
): BankingTransition {
  const key = `${claim.id}:orphan-insurance:${attemptTurn}`;
  const cashLedger = claim.treasuryCashLedgerEnabled === true;
  const debitReset = cashLedger && resetTarget !== undefined;
  return {
    key,
    kind: `sovereign_bank_${claim.kind}_orphan_insurance`,
    turn: attemptTurn,
    currency: claim.currencyCode,
    legs: [
      {
        kind: "debit",
        amount: claim.amountLocal,
        collection: debitReset ? resetTarget.collection : "federalBudget",
        filter: debitReset
          ? { ...resetTarget.filter, cash: { $gte: claim.amountLocal } }
          : cashLedger
            ? { _id: budgetId, treasuryCashLocal: { $gte: claim.amountLocal } }
            : { _id: budgetId, treasuryBalance: { $gte: claim.amountLocal } },
        path: debitReset ? resetTarget.path : cashLedger ? "treasuryCashLocal" : "treasuryBalance",
        note: "Fund the orphaned bank sovereign claim from spendable Treasury cash",
      },
      {
        kind: "credit",
        amount: claim.amountLocal,
        collection: "depositInsuranceFunds",
        filter: { _id: claim.currencyCode },
        path: "balance",
        note: "Pay the frozen old-epoch bank claim to deposit insurance",
      },
    ],
    projections: [
      ...(cashLedger
        ? [
            {
              collection: "federalBudget",
              filter: { _id: budgetId },
              update: { $inc: { treasuryBalance: -claim.amountLocal } },
              note: "Keep signed fiscal position aligned with funded claim payment",
            },
            ...(claim.ledgerShadow
              ? [
                  fundingLedgerProjection(claim, key, attemptTurn, "government", "insurance"),
                  fundingLedgerProjection(claim, key, attemptTurn, "government_cash", "insurance"),
                ]
              : []),
          ]
        : []),
      {
        collection: "federalBudget",
        filter: { _id: budgetId, "bankSovereignClaims.id": claim.id },
        update: { $pull: { bankSovereignClaims: { id: claim.id } } },
        note: "Clear the frozen claim after insurance receives its funded payout",
      },
    ],
    event: {
      kind: "monetary.executed",
      command: `turn.sovereignBank.${claim.kind}.orphanInsurance`,
      subjectType: "bank",
      subjectId: claim.bankId,
      amount: claim.amountLocal,
      meta: { claimKind: claim.kind, bondId: claim.bondId ?? "aggregate" },
    },
  };
}

function fundingLedgerProjection(
  claim: BankSovereignClaim,
  key: string,
  turn: number,
  account: "government" | "government_cash",
  destination: "funded" | "insurance" = "funded"
): BankingTransition["projections"][number] {
  if (!claim.anchorRate || !Number.isFinite(claim.anchorRate) || claim.anchorRate <= 0)
    throw new Error(`Bank sovereign claim ${claim.id} has no ledger valuation`);
  const anchorAmount = claim.amountLocal / claim.anchorRate;
  const ledgerId = new ObjectId(
    createHash("sha256").update(`${key}:funding-ledger:${account}`).digest("hex").slice(0, 24)
  );
  return {
    collection: "ledgerEntries",
    insert: {
      _id: ledgerId,
      turn,
      createdAt: claim.ledgerCreatedAt ?? new Date(Date.UTC(1970, 0, 1) + claim.turn * 1000),
      txType: claim.kind === "coupon" ? "gov_coupon_payment" : "gov_bond_maturity_payment",
      legs: [
        {
          account: `${account}:${claim.countryId}:${claim.currencyCode}`,
          amount: -claim.amountLocal,
          currencyCode: claim.currencyCode,
          anchorAmount: -anchorAmount,
          role: "primary",
        },
        {
          account: `sink:bank_sovereign_claim_${destination}:${claim.currencyCode}`,
          amount: claim.amountLocal,
          currencyCode: claim.currencyCode,
          anchorAmount,
          role: "contra",
        },
      ],
      balanced: true,
      emitSite: "banking/bankSovereignClaims:funding",
    },
    note: `Funded sovereign claim ${account} stock-flow witness`,
  };
}

function insuranceTransition(
  claim: BankSovereignClaim,
  budgetId: string,
  attemptTurn: number
): BankingTransition {
  const key = `${claim.id}:insurance:${attemptTurn}`;
  const projections: BankingTransition["projections"] = [
    {
      collection: "federalBudget",
      filter: { _id: budgetId },
      update: { $pull: { bankSovereignClaims: { id: claim.id } } },
      note: "Clear the funded sovereign claim after insurance receives escrow cash",
    },
  ];
  if (claim.ledgerShadow && !claim.treasuryCashLedgerEnabled)
    projections.push(ledgerProjection(claim, key, attemptTurn, "insurance"));
  return {
    key,
    kind: `sovereign_bank_${claim.kind}_insurance`,
    turn: attemptTurn,
    currency: claim.currencyCode,
    legs: [
      {
        kind: "debit",
        amount: claim.amountLocal,
        collection: "corporations",
        filter: {
          _id: oid(claim.bankId),
          [escrowPath(claim)]: { $gte: claim.amountLocal },
        },
        path: escrowPath(claim),
        note: `Release funded sovereign ${claim.kind} escrow to insurance`,
      },
      {
        kind: "credit",
        amount: claim.amountLocal,
        collection: "depositInsuranceFunds",
        filter: { _id: claim.currencyCode },
        path: "balance",
        note: `Route closed-epoch sovereign ${claim.kind} cash to insurance`,
      },
    ],
    projections,
    event: {
      kind: "monetary.executed",
      command: `turn.sovereignBank.${claim.kind}.insurance`,
      subjectType: "bank",
      subjectId: claim.bankId,
      amount: claim.amountLocal,
      meta: { claimKind: claim.kind, bondId: claim.bondId ?? "aggregate" },
    },
  };
}

function ledgerProjection(
  claim: BankSovereignClaim,
  key: string,
  turn: number,
  destination: "bank" | "insurance" = "bank"
): { collection: "ledgerEntries"; insert: LedgerEntry & Record<string, unknown>; note: string } {
  if (!claim.anchorRate || !Number.isFinite(claim.anchorRate) || claim.anchorRate <= 0)
    throw new Error(`Bank sovereign claim ${claim.id} has no ledger valuation`);
  const anchorAmount = claim.amountLocal / claim.anchorRate;
  const ledgerId = new ObjectId(
    createHash("sha256").update(`${key}:ledger`).digest("hex").slice(0, 24)
  );
  return {
    collection: "ledgerEntries",
    insert: {
      _id: ledgerId,
      turn,
      createdAt: claim.ledgerCreatedAt ?? new Date(Date.UTC(1970, 0, 1) + claim.turn * 1000),
      txType: claim.kind === "coupon" ? "gov_coupon_payment" : "gov_bond_maturity_payment",
      legs: [
        {
          account: `government:${claim.countryId}:${claim.currencyCode}`,
          amount: -claim.amountLocal,
          currencyCode: claim.currencyCode,
          anchorAmount: -anchorAmount,
          role: "primary",
        },
        {
          account:
            destination === "bank"
              ? `bank_vault:${claim.bankId}:${claim.currencyCode}`
              : `deposit_insurance:${claim.currencyCode}`,
          amount: claim.amountLocal,
          currencyCode: claim.currencyCode,
          anchorAmount,
          role: "contra",
        },
      ],
      balanced: true,
      emitSite: "banking/bankSovereignClaims",
    },
    note: "Exact funded sovereign claim transfer ledger witness",
  };
}

async function ensureLedgerWitness(
  db: Db,
  claim: BankSovereignClaim,
  key: string,
  turn: number,
  destination: "bank" | "insurance"
): Promise<void> {
  const expected = ledgerProjection(claim, key, turn, destination).insert;
  if (!(expected._id instanceof ObjectId)) throw new Error("Ledger witness id must be an ObjectId");
  const rows = ledgerEntriesCollection(db);
  await rows.updateOne({ _id: expected._id }, { $setOnInsert: expected }, { upsert: true });
  const stored = await rows.findOne({ _id: expected._id });
  const economicIdentity = (row: LedgerEntry) => ({
    turn: row.turn,
    createdAt: row.createdAt,
    txType: row.txType,
    legs: row.legs,
    balanced: row.balanced,
    emitSite: row.emitSite,
  });
  if (
    !stored ||
    JSON.stringify(economicIdentity(stored)) !== JSON.stringify(economicIdentity(expected))
  ) {
    throw new Error(`Bank sovereign ledger witness ${claim.id} conflicts with its receipt`);
  }
}

function bankPayoutTransition(claim: BankSovereignClaim, attemptTurn: number): BankingTransition {
  const key = `${claim.id}:bank:${attemptTurn}`;
  const couponIncome = claim.kind === "coupon" ? claim.amountLocal : 0;
  const realizedGain =
    claim.kind === "maturity" && Number.isFinite(claim.costBasisLocal)
      ? claim.amountLocal - claim.costBasisLocal!
      : 0;
  const projection: BankingTransition["projections"][number] = {
    collection: "corporations",
    filter: { _id: oid(claim.bankId) },
    update: {
      $inc: {
        [escrowPath(claim)]: -claim.amountLocal,
        "bankCharter.cashReserves": claim.amountLocal,
        ...(couponIncome > 0
          ? { "bankCharter.sovereignCouponIncomePaidLifetime": couponIncome }
          : {}),
        ...(realizedGain !== 0
          ? { "bankCharter.treasuryRealizedGainPaidLifetime": realizedGain }
          : {}),
      },
    },
    note: `Atomically release funded sovereign ${claim.kind} cash to the matching charter epoch`,
  };
  return {
    key,
    kind: `sovereign_bank_${claim.kind}_vault`,
    turn: attemptTurn,
    currency: claim.currencyCode,
    legs: [
      {
        kind: "debit",
        amount: claim.amountLocal,
        collection: "corporations",
        filter: { _id: oid(claim.bankId) },
        path: escrowPath(claim),
        note: `Debit funded sovereign ${claim.kind} escrow`,
      },
      {
        kind: "credit",
        amount: claim.amountLocal,
        collection: "corporations",
        filter: { _id: oid(claim.bankId) },
        path: "bankCharter.cashReserves",
        note: `Credit matching epoch bank vault for sovereign ${claim.kind}`,
      },
    ],
    projections: [projection],
    event: {
      kind: "monetary.executed",
      command: `turn.sovereignBank.${claim.kind}.vault`,
      subjectType: "bank",
      subjectId: claim.bankId,
      amount: claim.amountLocal,
      meta: { claimKind: claim.kind, bondId: claim.bondId ?? "aggregate" },
    },
  };
}

function escrowSlot(claim: BankSovereignClaim) {
  return {
    bankId: claim.bankId,
    charteredTurn: claim.charteredTurn,
    currencyCode: claim.currencyCode,
    amountLocal: 0,
    claimKind: claim.kind,
  };
}

function escrowSlotWrite(claim: BankSovereignClaim) {
  const path = `bankSovereignEscrows.${claim.id}`;
  return {
    filter: { _id: new ObjectId(claim.bankId), [path]: { $exists: false } },
    update: { $set: { [path]: escrowSlot(claim) } },
  };
}

/** Write the zero escrow slot a claim's funding credit lands in, once. */
export async function ensureClaimEscrowSlot(db: Db, claim: BankSovereignClaim): Promise<void> {
  const { filter, update } = escrowSlotWrite(claim);
  await corporationsCollection<CorporationCharterState>(db).updateOne(filter, update);
}

/** Write zero escrow slots for a batch of claims in one unordered bulkWrite. */
export async function ensureClaimEscrowSlots(
  db: Db,
  claims: readonly BankSovereignClaim[]
): Promise<void> {
  if (claims.length === 0) return;
  if (claims.length === 1) return ensureClaimEscrowSlot(db, claims[0]!);
  const ops: AnyBulkWriteOperation<CorporationCharterState>[] = claims.map((claim) => ({
    updateOne: escrowSlotWrite(claim),
  }));
  await corporationsCollection<CorporationCharterState>(db).bulkWrite(ops, { ordered: false });
}

/**
 * Key for funding a matured bond's bank claim inside the bond's own maturity
 * pass. Distinct from the claim book sweep's `funding:<turn>` key, which an
 * earlier sweep in the same turn may already have spent on a refusal.
 */
export function maturityPassFundingKey(claim: BankSovereignClaim, turn: number): string {
  return `${claim.id}:funding:${turn}:maturity`;
}

/**
 * The journal legs and projections that move one claim's principal from
 * Treasury cash into its bank escrow, under the maturity-pass key. Exactly the
 * sweep's funding transition, so the escrow, the signed position and the
 * ledger witnesses are the same whichever path funds the claim.
 */
export function maturityPassEscrowFunding(
  claim: BankSovereignClaim,
  budgetId: string,
  turn: number,
  resetTarget?: ResetTreasuryCashTarget
): BankingTransition {
  return fundingTransition(claim, budgetId, turn, maturityPassFundingKey(claim, turn), resetTarget);
}

async function fundClaimEscrow(
  db: Db,
  claim: BankSovereignClaim,
  budgetId: string,
  attemptTurn: number,
  pending: readonly ClaimReceiptRow[],
  resetTarget?: ResetTreasuryCashTarget
): Promise<{ charter: CorporationCharterState["bankCharter"] } | null> {
  const corps = corporationsCollection<CorporationCharterState>(db);
  for (const row of pending) {
    const resumed = await resumeSettlement(db, row._id);
    if (resumed.status !== "applied" && (resumed.status !== "replayed" || resumed.error)) {
      // A prior treasury debit may already have landed. Never open a new
      // attempt while that receipt still owns an unfinished credit leg.
      return null;
    }
  }

  // The escrow read also returns the charter the payout below guards on, so the
  // caller does not re-read the bank book for it.
  let corporation = await corps.findOne(
    { _id: new ObjectId(claim.bankId) },
    { projection: { bankCharter: 1, bankSovereignEscrows: 1 } }
  );
  let escrowAmount = corporation?.bankSovereignEscrows?.[claim.id]?.amountLocal ?? 0;
  if (escrowAmount >= claim.amountLocal) return { charter: corporation?.bankCharter };
  if (!corporation) return null;

  const transition = fundingTransition(claim, budgetId, attemptTurn, undefined, resetTarget);
  let settled = await settleTransition(db, transition);
  if (settled.status === "partial" || (settled.status === "replayed" && settled.error))
    settled = await resumeSettlement(db, transition.key);
  corporation = await corps.findOne(
    { _id: new ObjectId(claim.bankId) },
    { projection: { bankCharter: 1, bankSovereignEscrows: 1 } }
  );
  escrowAmount = corporation?.bankSovereignEscrows?.[claim.id]?.amountLocal ?? 0;
  return escrowAmount >= claim.amountLocal ? { charter: corporation?.bankCharter } : null;
}

type WithInsuranceLock = (
  currency: CurrencyCode,
  settle: () => Promise<SettlementResult>
) => Promise<SettlementResult>;

async function payFromEscrow(
  db: Db,
  claim: BankSovereignClaim,
  budgetId: string,
  attemptTurn: number,
  charter: CorporationCharterState["bankCharter"],
  withInsuranceLock: WithInsuranceLock
): Promise<SettlementResult | null> {
  const exactEpoch =
    charter?.currency === claim.currencyCode && charter.charteredTurn === claim.charteredTurn;
  const closedEstate =
    !exactEpoch ||
    (charter?.status === "failed" && charter.depositorsResolvedTurn != null) ||
    charter?.status === "revoked";
  // A failed bank whose depositors are not yet resolved is an open estate.
  // Its matured sovereign principal is an estate asset and lands in the
  // estate's vault, the same place an estate bill sale credits. Waiting for
  // the estate to close instead deadlocks: the estate cannot sell a bond whose
  // maturity quote is frozen, and the claim would wait on the estate forever.
  const openEstate = charter?.status === "failed" && charter.depositorsResolvedTurn == null;
  const payableStatus = charter?.status === "active" || openEstate;
  if (exactEpoch && payableStatus) {
    const transition = bankPayoutTransition(claim, attemptTurn);
    let settled = await settleAtomicDocumentTransition(db, transition, {
      identity: { _id: oid(claim.bankId) },
      guard: {
        "bankCharter.currency": claim.currencyCode,
        "bankCharter.charteredTurn": claim.charteredTurn,
        ...(openEstate
          ? { "bankCharter.status": "failed", "bankCharter.depositorsResolvedTurn": null }
          : { "bankCharter.status": "active" }),
      },
    });
    if (settled.status === "partial" || (settled.status === "replayed" && settled.error))
      settled = await resumeSettlement(db, transition.key);
    if (settled.status === "applied" || (settled.status === "replayed" && !settled.error)) {
      if (claim.ledgerShadow && !claim.treasuryCashLedgerEnabled) {
        await ensureLedgerWitness(db, claim, transition.key, attemptTurn, "bank");
      }
      await federalBudgetCollection(db).updateOne(
        { _id: budgetId },
        { $pull: { bankSovereignClaims: { id: claim.id } } }
      );
      return settled;
    }
    if (settled.status !== "rejected") return settled;
    const current = await corporationsCollection<CorporationCharterState>(db).findOne(
      { _id: new ObjectId(claim.bankId) },
      { projection: { bankCharter: 1 } }
    );
    const stillExactPayable =
      current?.bankCharter?.currency === claim.currencyCode &&
      current.bankCharter.charteredTurn === claim.charteredTurn &&
      (current.bankCharter.status === "active" ||
        (current.bankCharter.status === "failed" &&
          current.bankCharter.depositorsResolvedTurn == null));
    if (stillExactPayable) return settled;
  } else if (!closedEstate) {
    return null;
  }

  // The active epoch guard refused atomically, so its escrow leg did not move.
  // A stale epoch transfers the same funded balance to insurance instead.
  return withInsuranceLock(claim.currencyCode, async () => {
    await ensureFund(db, claim.currencyCode);
    const transition = insuranceTransition(claim, budgetId, attemptTurn);
    let insured = await settleTransition(db, transition);
    if (insured.status === "partial" || (insured.status === "replayed" && insured.error))
      insured = await resumeSettlement(db, transition.key);
    return insured;
  });
}

async function recoverCompletedClaim(
  db: Db,
  claim: BankSovereignClaim,
  budgetId: string,
  receipts: readonly ClaimReceiptRow[],
  withInsuranceLock: WithInsuranceLock
): Promise<boolean> {
  for (const record of receipts) {
    if (record.status !== "partial" && record.status !== "applied") continue;
    const resume = () => resumeSettlement(db, record._id);
    const settled =
      record._id.includes(":insurance:") || record._id.includes(":orphan-insurance:")
        ? await withInsuranceLock(claim.currencyCode, resume)
        : await resume();
    if (settled.status !== "applied" && (settled.status !== "replayed" || settled.error)) continue;
    if (record._id.includes(":bank:") && claim.ledgerShadow && !claim.treasuryCashLedgerEnabled) {
      await ensureLedgerWitness(db, claim, record._id, record.turn ?? claim.turn, "bank");
    } else if (
      record._id.includes(":insurance:") &&
      claim.ledgerShadow &&
      !claim.treasuryCashLedgerEnabled
    ) {
      await ensureLedgerWitness(db, claim, record._id, record.turn ?? claim.turn, "insurance");
    }
    await federalBudgetCollection(db).updateOne(
      { _id: budgetId },
      { $pull: { bankSovereignClaims: { id: claim.id } } }
    );
    return true;
  }
  return false;
}

type FreshClaimBudget = {
  budgetId: string;
  countryId?: string;
  claims: BankSovereignClaim[];
};
type BankClaimBudget = Pick<FederalBudget, "_id" | "bankSovereignClaims"> & {
  countryId?: string;
};

function sortedBankClaims(budget: BankClaimBudget) {
  return [...(budget.bankSovereignClaims ?? [])].sort(
    (a, b) => a.turn - b.turn || a.id.localeCompare(b.id)
  );
}

async function loadBankClaimPass(db: Db, claims: BankSovereignClaim[]) {
  const validClaims = claims.filter(({ bankId }) => ObjectId.isValid(bankId));
  const bankIds = [...new Set(validClaims.map(({ bankId }) => bankId))].map(
    (id) => new ObjectId(id)
  );
  const [receiptsByClaim, rows] = await Promise.all([
    loadClaimReceipts(
      db,
      validClaims.map(({ id }) => id)
    ),
    bankIds.length
      ? corporationsCollection<CorporationCharterState>(db)
          .find(
            { _id: { $in: bankIds } },
            { projection: { _id: 1, bankCharter: 1, bankSovereignEscrows: 1 } }
          )
          .toArray()
      : [],
  ]);
  return { receiptsByClaim, bankById: new Map(rows.map((row) => [String(row._id), row] as const)) };
}

type BankClaimPass = Awaited<ReturnType<typeof loadBankClaimPass>> & {
  batched: Set<string>;
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
};

/** Pay fresh bank claims across issuers before the serial recovery pass. */
export async function prepareBankSovereignClaimPass(
  db: Db,
  budgets: BankClaimBudget[],
  attemptTurn: number,
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>
): Promise<BankClaimPass | undefined> {
  if (!budgets.length || boundSession(db) || typeof db.client?.startSession !== "function") return;
  const grouped = budgets.map((budget) => ({
    budgetId: String(budget._id),
    countryId: String(budget.countryId ?? budget._id),
    claims: sortedBankClaims(budget),
  }));
  const data = await loadBankClaimPass(
    db,
    grouped.flatMap(({ claims }) => claims)
  );
  const batched = new Set<string>();
  const waves = Array.from({ length: Math.ceil(grouped.length / 48) }, (_, index) =>
    grouped.slice(index * 48, (index + 1) * 48)
  );
  const locks = new KeyedQueue();
  await runInLanes(waves, 8, async (wave) => {
    const keys = wave.flatMap(({ claims }) =>
      claims.flatMap(({ bankId, currencyCode }) => [`bank:${bankId}`, `currency:${currencyCode}`])
    );
    const settled = await locks.run(keys, () =>
      settleFreshClaimWave(
        db,
        wave,
        data.receiptsByClaim,
        data.bankById,
        attemptTurn,
        resetTreasuryTargets
      )
    );
    for (const id of settled) batched.add(id);
  });
  return { ...data, batched, resetTreasuryTargets };
}

async function settleFreshClaimWave(
  db: Db,
  budgets: FreshClaimBudget[],
  receiptsByClaim: ReadonlyMap<string, ClaimReceiptRow[]>,
  bankById: ReadonlyMap<string, CorporationCharterState>,
  attemptTurn: number,
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>
): Promise<Set<string>> {
  if (boundSession(db) || typeof db.client?.startSession !== "function") return new Set();
  const eligible = new Set<string>();
  for (const claim of budgets.flatMap(({ claims }) => claims)) {
    const bank = bankById.get(claim.bankId);
    const charter = bank?.bankCharter;
    if (
      !claim.treasuryCashLedgerEnabled ||
      (claim.kind === "maturity" &&
        (!claim.bondId ||
          !ObjectId.isValid(claim.bondId) ||
          !Number.isSafeInteger(claim.dueTurn))) ||
      !Number.isFinite(claim.amountLocal) ||
      claim.amountLocal <= 0 ||
      (claim.ledgerShadow && !(Number.isFinite(claim.anchorRate) && claim.anchorRate! > 0)) ||
      receiptsByClaim.get(claim.id)?.length ||
      (bank?.bankSovereignEscrows?.[claim.id]?.amountLocal ?? 0) !== 0 ||
      !charter ||
      charter.status !== "active" ||
      charter.charteredTurn !== claim.charteredTurn ||
      charter.currency !== claim.currencyCode
    )
      continue;
    eligible.add(claim.id);
  }
  if (!eligible.size) return new Set();
  try {
    const settled = await withSessionDb(db, async (tx) => {
      const resetTargetForBudget = (budget: FreshClaimBudget) =>
        resetTreasuryTargets?.get(budget.countryId ?? budget.budgetId);
      const waveResetTargets = budgets
        .map(resetTargetForBudget)
        .filter((t): t is ResetTreasuryCashTarget => t !== undefined);
      const [currentBudgets, currentResetRows] = await Promise.all([
        federalBudgetCollection(tx)
          .find(
            { _id: { $in: budgets.map(({ budgetId }) => budgetId) } },
            { projection: { treasuryCashLocal: 1, bankSovereignClaims: 1 } }
          )
          .toArray(),
        waveResetTargets.length
          ? resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(tx)
              .find(
                {
                  _id: { $in: waveResetTargets.map((target) => target.filter._id) },
                  worldId: { $in: [...new Set(waveResetTargets.map((target) => target.worldId))] },
                },
                { projection: { _id: 1, worldId: 1, cash: 1 } }
              )
              .toArray()
          : Promise.resolve([]),
      ]);
      const byId = new Map(currentBudgets.map((budget) => [String(budget._id), budget]));
      const resetCashByKey = new Map(
        currentResetRows.map((row) => [`${row._id}:${row.worldId}`, row.cash])
      );
      const sources: AnyBulkWriteOperation<FederalBudget>[] = [];
      const resetSources: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
      const budgetPulls: AnyBulkWriteOperation<FederalBudget>[] = [];
      const selected: {
        budgetId: string;
        claim: BankSovereignClaim;
        resetTarget?: ResetTreasuryCashTarget;
      }[] = [];
      for (const budgetEntry of budgets) {
        const { budgetId, claims } = budgetEntry;
        const current = byId.get(budgetId);
        if (!current) continue;
        const resetTarget = resetTargetForBudget(budgetEntry);
        const openingCash = resetTarget
          ? (resetCashByKey.get(`${resetTarget.filter._id}:${resetTarget.worldId}`) ?? 0)
          : (current.treasuryCashLocal ?? 0);
        const chosen: BankSovereignClaim[] = [];
        let closingCash = openingCash;
        let reserved = 0;
        for (const claim of claims) {
          if (!eligible.has(claim.id)) {
            const escrow =
              bankById.get(claim.bankId)?.bankSovereignEscrows?.[claim.id]?.amountLocal ?? 0;
            // A skipped earlier claim may still draw on this Treasury in the serial pass.
            if (claim.treasuryCashLedgerEnabled && Number.isFinite(claim.amountLocal))
              reserved += Math.max(0, claim.amountLocal - escrow);
            continue;
          }
          if (
            closingCash < claim.amountLocal + reserved ||
            !cashDeltaIsRepresented(closingCash, -claim.amountLocal)
          )
            break;
          chosen.push(claim);
          closingCash -= claim.amountLocal;
        }
        if (!chosen.length) continue;
        const total = chosen.reduce((sum, claim) => sum + claim.amountLocal, 0);
        if (!Number.isFinite(total) || openingCash - total !== closingCash || !(total > 0))
          continue;
        const ids = chosen.map(({ id }) => id);
        if (resetTarget) {
          resetSources.push({
            updateOne: {
              filter: {
                ...resetTarget.filter,
                cash: openingCash,
                pendingMoneyMoveReceipt: { $exists: false },
              },
              update: {
                $inc: { cash: -total, moneyMoveRevision: 1 },
                $set: { updatedAt: new Date() },
              },
            },
          });
          budgetPulls.push({
            updateOne: {
              filter: {
                _id: budgetId,
                bankSovereignClaims: claimsMatch(current, chosen),
                pendingMoneyMoveReceipt: { $exists: false },
              },
              update: {
                $inc: { treasuryBalance: -total },
                $set: { updatedAt: new Date() },
                $pull: { bankSovereignClaims: { id: { $in: ids } } },
              },
            },
          });
        } else {
          sources.push({
            updateOne: {
              filter: {
                _id: budgetId,
                treasuryCashLocal: openingCash,
                bankSovereignClaims: claimsMatch(current, chosen),
                pendingMoneyMoveReceipt: { $exists: false },
              },
              update: {
                $inc: { treasuryCashLocal: -total, treasuryBalance: -total, moneyMoveRevision: 1 },
                $set: { updatedAt: new Date() },
                $pull: { bankSovereignClaims: { id: { $in: ids } } },
              },
            },
          });
        }
        selected.push(...chosen.map((claim) => ({ budgetId, claim, resetTarget })));
      }
      if (!selected.length) return [];
      const prior = await loadClaimReceipts(
        tx,
        selected.map(({ claim }) => claim.id)
      );
      if (prior.size) throw new BankStageBatchGuardMiss();
      if (sources.length) {
        const source = await federalBudgetCollection(tx).bulkWrite(sources);
        if (source.matchedCount !== sources.length) throw new BankStageBatchGuardMiss();
      }
      if (resetSources.length) {
        const resetSource =
          await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(tx).bulkWrite(
            resetSources
          );
        if (resetSource.matchedCount !== resetSources.length) throw new BankStageBatchGuardMiss();
      }
      if (budgetPulls.length) {
        const pulled = await federalBudgetCollection(tx).bulkWrite(budgetPulls);
        if (pulled.matchedCount !== budgetPulls.length) throw new BankStageBatchGuardMiss();
      }
      const members: BankingTransition[] = [];
      const credits: AnyBulkWriteOperation<Corporation>[] = [];
      const ledger: Array<Record<string, unknown>> = [];
      const maturities: AnyBulkWriteOperation<Bond>[] = [];
      for (const { budgetId, claim, resetTarget } of selected) {
        const funding = fundingTransition(claim, budgetId, attemptTurn, undefined, resetTarget);
        const payout = bankPayoutTransition(claim, attemptTurn);
        members.push(funding, payout);
        const path = `bankSovereignEscrows.${claim.id}`;
        const old = bankById.get(claim.bankId)?.bankSovereignEscrows?.[claim.id];
        const inc = { ...(payout.projections[0]!.update!.$inc as Record<string, number>) };
        delete inc[escrowPath(claim)];
        credits.push({
          updateOne: {
            filter: {
              _id: new ObjectId(claim.bankId),
              "bankCharter.status": "active",
              "bankCharter.currency": claim.currencyCode,
              "bankCharter.charteredTurn": claim.charteredTurn,
              [path]: old ?? { $exists: false },
              pendingMoneyMoveReceipt: { $exists: false },
              pendingAtomicSettlementReceipt: { $exists: false },
              pendingSettlementProjection: { $exists: false },
              ...representedCashDelta("bankCharter.cashReserves", claim.amountLocal),
            },
            update: { $inc: inc, ...(!old ? { $set: { [path]: escrowSlot(claim) } } : {}) },
          },
        });
        if (claim.kind === "maturity")
          maturities.push({
            updateOne: {
              filter: {
                _id: new ObjectId(claim.bondId!),
                issuerType: "sovereign",
                maturityTurn: claim.dueTurn,
                "sovereignMaturityClaim.id": `sovereign-maturity:${claim.bondId}:${claim.dueTurn}`,
                "sovereignMaturityClaim.paidBankClaimIds": { $ne: claim.id },
              },
              update: { $push: { "sovereignMaturityClaim.paidBankClaimIds": claim.id } },
            },
          });
        for (const projection of funding.projections)
          if (projection.collection === "ledgerEntries" && projection.insert)
            ledger.push(projection.insert);
      }
      const paid = await corporationsCollection(tx).bulkWrite(credits);
      if (paid.matchedCount !== credits.length) throw new BankStageBatchGuardMiss();
      if (maturities.length) {
        const updated = await bondsCollection(tx).bulkWrite(maturities);
        if (updated.matchedCount !== maturities.length) throw new BankStageBatchGuardMiss();
      }
      if (ledger.length)
        await ledgerEntriesCollection<Record<string, unknown>>(tx).insertMany(ledger);
      await insertBankStageAliases(
        tx,
        `bank-sovereign-claim-wave:${budgets[0]!.budgetId}:${attemptTurn}`,
        members
      );
      return selected;
    });
    for (const { budgetId, resetTarget } of settled) {
      if (resetTarget) {
        forgetSettlementTarget(db, "cash", "resetNationalTreasuries", resetTarget.filter._id);
      } else {
        forgetSettlementTarget(db, "cash", "federalBudget", budgetId);
      }
      forgetSettlementTarget(db, "projection", "federalBudget", budgetId);
    }
    for (const { claim } of settled) {
      forgetSettlementTarget(db, "cash", "corporations", claim.bankId);
      forgetSettlementTarget(db, "projection", "corporations", claim.bankId);
    }
    return new Set(settled.map(({ claim }) => claim.id));
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return new Set();
    throw error;
  }
}

function claimsMatch(
  budget: Pick<FederalBudget, "bankSovereignClaims"> | null,
  selected: readonly BankSovereignClaim[]
) {
  const original = budget?.bankSovereignClaims;
  const byId = new Map(original?.map((claim) => [claim.id, claim]));
  if (selected.some((claim) => JSON.stringify(byId.get(claim.id)) !== JSON.stringify(claim)))
    throw new BankStageBatchGuardMiss();
  return original;
}

/** Fund due claims once, then release from epoch-scoped escrow or to insurance. */
export async function settleBankSovereignClaims(
  db: Db,
  budget: Pick<FederalBudget, "_id" | "countryId" | "bankSovereignClaims"> & {
    treasuryCashLocal?: number;
    treasuryBalance?: number;
  },
  attemptTurn: number,
  withInsuranceLock: WithInsuranceLock = (_currency, settle) => settle(),
  pass?: BankClaimPass,
  resetTargetOverride?: ResetTreasuryCashTarget
): Promise<{ paidClaimIds: string[] }> {
  const claims = sortedBankClaims(budget);
  if (!claims.length) return { paidClaimIds: [] };
  const paidClaimIds: string[] = [];
  const budgetId = String(budget._id);
  const countryId = String(budget.countryId ?? budget._id);
  const resetTarget = resetTargetOverride ?? pass?.resetTreasuryTargets?.get(countryId);
  const validClaims = claims.filter((claim) => ObjectId.isValid(claim.bankId));
  const { receiptsByClaim, bankById } = pass ?? (await loadBankClaimPass(db, validClaims));
  // This sweep only debits the Treasury, so a claim worth more than the cash
  // (or signed balance) the caller read cannot fund here. Skipping it is the
  // same outcome as the guarded debit refusing it, without the round trips.
  const availableCash = resetTarget
    ? budget.treasuryCashLocal !== undefined
      ? resetTarget.cashLocal
      : undefined
    : Number.isFinite(budget.treasuryCashLocal)
      ? budget.treasuryCashLocal
      : undefined;
  const availableBalance = Number.isFinite(budget.treasuryBalance)
    ? budget.treasuryBalance
    : undefined;

  const batched =
    pass?.batched ??
    (await settleFreshClaimWave(
      db,
      [{ budgetId, countryId, claims }],
      receiptsByClaim,
      bankById,
      attemptTurn,
      resetTarget ? new Map([[countryId, resetTarget]]) : undefined
    ));
  const missingSlots = validClaims.flatMap((claim) => {
    const bank = bankById.get(claim.bankId);
    const available = claim.treasuryCashLedgerEnabled ? availableCash : availableBalance;
    if (
      batched.has(claim.id) ||
      !bank ||
      bank.bankSovereignEscrows?.[claim.id] ||
      (available !== undefined &&
        available < claim.amountLocal &&
        !receiptsByClaim.get(claim.id)?.some(({ status }) => status === "partial"))
    )
      return [];
    return [{ updateOne: escrowSlotWrite(claim) }];
  });
  if (missingSlots.length)
    await corporationsCollection(db).bulkWrite(missingSlots, { ordered: false });

  // Bank -> bonds whose lots this pass redeemed for cash.
  const maturedBankIds = new Map<string, Set<string>>();
  const noteMatured = (claim: BankSovereignClaim) => {
    if (claim.kind !== "maturity" || !claim.bondId) return;
    const bonds = maturedBankIds.get(claim.bankId) ?? new Set<string>();
    bonds.add(claim.bondId);
    maturedBankIds.set(claim.bankId, bonds);
  };
  for (const claim of claims) {
    if (!ObjectId.isValid(claim.bankId)) continue;
    const receipts = receiptsByClaim.get(claim.id) ?? [];
    if (batched.has(claim.id)) {
      paidClaimIds.push(claim.id);
      noteMatured(claim);
      continue;
    }
    const bank = bankById.get(claim.bankId);
    const escrow = bank?.bankSovereignEscrows?.[claim.id];
    const escrowedLocal = escrow?.amountLocal ?? 0;
    const payouts = receipts.filter(({ _id }) => !_id.startsWith(`${claim.id}:funding:`));
    const pending = receipts.filter(
      ({ _id, status }) => status === "partial" && _id.startsWith(`${claim.id}:funding:`)
    );
    if (await recoverCompletedClaim(db, claim, budgetId, payouts, withInsuranceLock)) {
      if (claim.treasuryCashLedgerEnabled) await recordMaturityBankPayment(db, claim);
      paidClaimIds.push(claim.id);
      noteMatured(claim);
      continue;
    }
    if (payouts.some((record) => record.status === "partial")) continue;
    if (escrowedLocal < claim.amountLocal) {
      const available = claim.treasuryCashLedgerEnabled === true ? availableCash : availableBalance;
      if (!pending.length && available !== undefined && available < claim.amountLocal) continue;
    }
    if (!bank) {
      const orphaned = await withInsuranceLock(claim.currencyCode, async () => {
        await ensureFund(db, claim.currencyCode);
        return settleTransition(
          db,
          orphanInsuranceTransition(claim, budgetId, attemptTurn, resetTarget)
        );
      });
      if (orphaned.status === "applied" || (orphaned.status === "replayed" && !orphaned.error)) {
        if (claim.treasuryCashLedgerEnabled) await recordMaturityBankPayment(db, claim);
        paidClaimIds.push(claim.id);
      }
      continue;
    }
    // The funding leg returns the charter this claim now pays into, read in the
    // same round trip that confirms the escrow landed.
    const funded = await fundClaimEscrow(db, claim, budgetId, attemptTurn, pending, resetTarget);
    if (!funded) continue;
    const settled = await payFromEscrow(
      db,
      claim,
      budgetId,
      attemptTurn,
      funded.charter,
      withInsuranceLock
    );
    if (settled?.status === "applied" || (settled?.status === "replayed" && !settled.error)) {
      if (claim.treasuryCashLedgerEnabled) await recordMaturityBankPayment(db, claim);
      paidClaimIds.push(claim.id);
      noteMatured(claim);
    }
  }
  // Redemption cash is now in the vault; take the matured lots out of the mark
  // in the same pass, or the bank reads the same money twice until its next
  // banking phase.
  // The bond's own retirement (matured, holders cleared) can land later than
  // this, so the redeemed bonds are named rather than left for the mark to infer.
  for (const [bankId, bondIds] of maturedBankIds) {
    await remarkBankTreasuryAfterMaturity(db, new ObjectId(bankId), attemptTurn, bondIds);
  }
  return { paidClaimIds };
}
