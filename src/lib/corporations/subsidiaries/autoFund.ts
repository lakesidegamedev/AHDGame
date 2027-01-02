/**
 * Automatic parent funding of formalized subsidiaries (suggestion 525).
 *
 * The controlling parent's CEO configures a rule per subsidiary (see
 * `setParentAutoFund`): a fixed per-turn amount, a share of the parent's
 * turn profit, and an optional keep-out-of-debt top-up. This module applies
 * those rules once per turn inside the corporation turn's subsidiary
 * upkeep, moving money through the same journalled banking transitions as a
 * manual capital injection so a crash mid-transfer can neither lose nor
 * duplicate cash. Every transfer is capped by the parent's available cash,
 * so automatic funding can never push the parent into debt.
 */
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorpSnapshot } from "@/lib/turn/corporation/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositionsByTarget,
} from "@/lib/corporations/reservedCorporateHoldings";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
} from "@/lib/currency/corporationCapital";
import { corporateDiscretionaryCashGuard } from "@/lib/corporations/rules/discretionaryCash";
import { settleTransition, resumeSettlement } from "@/lib/banking/settlementJournal";
import { oid, type BankingTransition } from "@/lib/banking/rules/boundary";
import { buildTxDocs } from "@/lib/financialTxLog/emit";
import { DEFAULT_TX_THRESHOLDS } from "@/lib/db/types/financialTxLog";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export type ParentAutoFundConfig = NonNullable<Corporation["parentAutoFund"]>;

/** A subsidiary whose stored auto-fund config is still backed by its controlling parent. */
export interface AutoFundCandidate {
  sub: Corporation;
  config: ParentAutoFundConfig;
  parentId: ObjectId;
}

/** One planned parent-to-subsidiary transfer for this turn. */
export interface PlannedAutoFundTransfer {
  subId: ObjectId;
  parentId: ObjectId;
  /** Whole parent-native units to debit, already capped by the parent's cash. */
  amountParent: number;
  /** Subsidiary-native credit at the frozen cross rate. */
  amountSubsidiary: number;
  parentCurrency: CurrencyCode;
  subsidiaryCurrency: CurrencyCode;
  parentRate: number;
  subsidiaryRate: number;
  /** True when the amount includes a keep-out-of-debt rescue. */
  rescue: boolean;
}

export interface AutoFundTurnResult {
  applied: number;
  skipped: number;
  /** Total value moved this turn, in anchor units. */
  totalAnchor: number;
  errors: string[];
}

/** Reserved corporate positions by target corporation, as loaded once per turn. */
type ReservedByTarget = Awaited<ReturnType<typeof loadReservedCorporatePositionsByTarget>>;

const receiptId = (key: string) =>
  new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));

/** Deterministic settlement key: at most one automatic transfer per subsidiary per turn. */
export function autoFundKey(subId: ObjectId, turn: number): string {
  return `subsidiary-auto-fund:${subId.toHexString()}:${turn}`;
}

/**
 * Pure selection: keeps only formalized subsidiaries whose auto-fund config
 * was set by a corporation that still controls >50% of the voting power,
 * counting shares reserved in open corporation-placed sell orders (the same
 * ownership model as `cleanupZombieSubsidiaries`).
 */
export function selectAutoFundCandidates(
  corps: readonly Corporation[],
  reservedByTarget: ReservedByTarget
): AutoFundCandidate[] {
  const candidates: AutoFundCandidate[] = [];
  for (const corp of corps) {
    const config = corp.parentAutoFund;
    if (!config?.enabled || !config.setByCorpId) continue;
    if (corp.subsidiaryFormalizedAtTurn == null || corp.countryOwnerId) continue;
    const reserved = reservedByTarget.get(corp._id.toString()) ?? [];
    const controller = getControllingCorporateParent(
      corporationWithReservedHoldings(corp, reserved)
    );
    if (!controller || !controller.corporationId.equals(config.setByCorpId)) continue;
    candidates.push({ sub: corp, config, parentId: controller.corporationId });
  }
  return candidates;
}

export interface PlanAutoFundInput {
  candidates: readonly AutoFundCandidate[];
  /** Fresh parent docs by hex id, cash read at the funding moment. */
  parentsById: ReadonlyMap<string, Corporation>;
  /** Fresh subsidiary docs by hex id. */
  subsById: ReadonlyMap<string, Corporation>;
  /** local-per-anchor FX map shared with the rest of the turn. */
  fxRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  /** This turn's net profit per parent, in anchor units (corp snapshots). */
  profitAnchorByParentId: ReadonlyMap<string, number>;
}

/**
 * Pure rule: how much each candidate receives this turn.
 *
 * `fixed` sends the configured amount; `profitShare` sends the configured
 * share of the parent's net profit this turn; `keepOutOfDebt` raises the
 * amount to cover a subsidiary that ended the turn with negative cash.
 * Amounts are capped by what the parent can spare without going into debt,
 * and keep-out-of-debt rescues are served first when several subsidiaries
 * share one parent and the cash does not cover everything.
 */
export function planAutoFundTransfers(input: PlanAutoFundInput): PlannedAutoFundTransfer[] {
  interface Desired {
    subId: ObjectId;
    parentId: ObjectId;
    desiredParent: number;
    parentRate: number;
    subsidiaryRate: number;
    rescue: boolean;
  }
  const desired: Desired[] = [];
  for (const candidate of input.candidates) {
    const parent = input.parentsById.get(candidate.parentId.toHexString());
    const sub = input.subsById.get(candidate.sub._id.toHexString());
    if (!parent || !sub) continue;

    let parentRate: number;
    let subsidiaryRate: number;
    try {
      parentRate = fxRateForCorpFromMap(parent, input.fxRatesByCurrency);
      subsidiaryRate = fxRateForCorpFromMap(sub, input.fxRatesByCurrency);
    } catch {
      // A currency missing from the turn's settlement map cannot be quoted;
      // skip this subsidiary rather than fail the whole upkeep pass.
      continue;
    }

    if ((parent.liquidCapital ?? 0) < 1) continue;

    let amountParent: number;
    if (candidate.config.mode === "profitShare") {
      const pct = Math.max(0, Math.min(100, candidate.config.profitSharePct ?? 0));
      const profitAnchor = Math.max(
        0,
        input.profitAnchorByParentId.get(candidate.parentId.toHexString()) ?? 0
      );
      amountParent = Math.round((profitAnchor * pct * parentRate) / 100);
    } else {
      amountParent = Math.floor(candidate.config.fixedAmount ?? 0);
    }

    let rescue = false;
    const subCash = sub.liquidCapital ?? 0;
    if (candidate.config.keepOutOfDebt && subCash < 0) {
      const deficitAnchor = corpLiquidCapitalToAnchor(-subCash, sub, subsidiaryRate);
      const topUp = Math.ceil(anchorToCorpLiquidCapital(deficitAnchor, parent, parentRate));
      if (topUp > amountParent) {
        amountParent = topUp;
        rescue = true;
      }
    }

    if (!Number.isFinite(amountParent) || amountParent < 1) continue;
    desired.push({
      subId: candidate.sub._id,
      parentId: candidate.parentId,
      desiredParent: amountParent,
      parentRate,
      subsidiaryRate,
      rescue,
    });
  }

  // Rescues first, then a stable id order, so one parent's cash covers
  // subsidiaries in debt before discretionary funding.
  desired.sort((a, b) =>
    a.rescue === b.rescue
      ? a.subId.toHexString().localeCompare(b.subId.toHexString())
      : a.rescue
        ? -1
        : 1
  );

  const remainingByParent = new Map<string, number>();
  const transfers: PlannedAutoFundTransfer[] = [];
  for (const item of desired) {
    const parent = input.parentsById.get(item.parentId.toHexString());
    const sub = input.subsById.get(item.subId.toHexString());
    if (!parent || !sub) continue;
    const parentKey = item.parentId.toHexString();
    const remaining = remainingByParent.get(parentKey) ?? Math.floor(parent.liquidCapital ?? 0);
    const amountParent = Math.min(item.desiredParent, remaining);
    if (amountParent < 1) continue;
    remainingByParent.set(parentKey, remaining - amountParent);

    const anchor = amountParent / item.parentRate;
    const amountSubsidiary = anchorToCorpLiquidCapital(anchor, sub, item.subsidiaryRate);
    if (!Number.isFinite(amountSubsidiary) || amountSubsidiary <= 0) continue;
    const parentCurrency = parent.liquidCurrencyCode;
    const subsidiaryCurrency = sub.liquidCurrencyCode;
    if (!parentCurrency || !subsidiaryCurrency) continue;

    transfers.push({
      subId: item.subId,
      parentId: item.parentId,
      amountParent,
      amountSubsidiary,
      parentCurrency,
      subsidiaryCurrency,
      parentRate: item.parentRate,
      subsidiaryRate: item.subsidiaryRate,
      rescue: item.rescue,
    });
  }
  return transfers;
}

/**
 * Turn-loop entry point: apply every valid auto-fund rule once. Reads are
 * batched ($in finds plus one reserved-position load) so the pass adds no
 * per-row Mongo work inside the turn, and each transfer settles through the
 * journalled banking machinery with a per-turn deterministic key, so a
 * retried turn cannot double-pay.
 */
export async function applySubsidiaryAutoFunding(
  db: Db,
  input: {
    turn: number;
    now: Date;
    /** Turn-loaded corporations, consulted only to find configured candidates cheaply. */
    corporations: readonly Corporation[];
    /** This turn's per-corporation snapshots; the parent's net profit source. */
    corpSnapshots: readonly CorpSnapshot[];
    /** local-per-anchor FX map shared with the rest of the turn. */
    fxRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  }
): Promise<AutoFundTurnResult> {
  const result: AutoFundTurnResult = { applied: 0, skipped: 0, totalAnchor: 0, errors: [] };
  const configured = input.corporations.filter(
    (corp) =>
      corp.parentAutoFund?.enabled === true &&
      corp.subsidiaryFormalizedAtTurn != null &&
      corp.countryOwnerId == null
  );
  if (configured.length === 0) return result;

  const freshSubs = await corporationsCollection(db)
    .find({ _id: { $in: configured.map((corp) => corp._id) } })
    .toArray();
  const reservedByTarget = await loadReservedCorporatePositionsByTarget(db);
  const candidates = selectAutoFundCandidates(freshSubs, reservedByTarget);
  if (candidates.length === 0) return result;

  const parentIds = [...new Set(candidates.map((candidate) => candidate.parentId))];
  const freshParents = await corporationsCollection(db)
    .find({ _id: { $in: parentIds } })
    .toArray();
  const parentsById = new Map(freshParents.map((corp) => [corp._id.toHexString(), corp]));
  const subsById = new Map(freshSubs.map((corp) => [corp._id.toHexString(), corp]));

  const profitAnchorByParentId = new Map<string, number>();
  for (const snapshot of input.corpSnapshots) {
    profitAnchorByParentId.set(snapshot.corpId.toHexString(), Math.max(0, snapshot.income));
  }

  const transfers = planAutoFundTransfers({
    candidates,
    parentsById,
    subsById,
    fxRatesByCurrency: input.fxRatesByCurrency,
    profitAnchorByParentId,
  });
  result.skipped = candidates.length - transfers.length;
  if (transfers.length === 0) return result;

  const turnLengthMinutes = await loadTurnLengthMinutes(db);

  for (const transfer of transfers) {
    const parent = parentsById.get(transfer.parentId.toHexString());
    const sub = subsById.get(transfer.subId.toHexString());
    if (!parent || !sub) continue;

    const key = autoFundKey(transfer.subId, input.turn);
    const anchor = transfer.amountParent / transfer.parentRate;
    const docs = buildTxDocs(
      [
        {
          type: "corp_capital_injection",
          turn: input.turn,
          createdAt: input.now,
          subjectType: "corporation",
          subjectId: transfer.parentId,
          subjectName: parent.name,
          amount: -transfer.amountParent,
          anchorAmount: -anchor,
          currencyCode: transfer.parentCurrency,
          counterpartyType: "corporation",
          counterpartyId: transfer.subId,
          meta: { kind: "parent_auto_fund", settlementKey: key },
        },
        {
          type: "corp_capital_injection",
          turn: input.turn,
          createdAt: input.now,
          subjectType: "corporation",
          subjectId: transfer.subId,
          subjectName: sub.name,
          amount: transfer.amountSubsidiary,
          anchorAmount: anchor,
          currencyCode: transfer.subsidiaryCurrency,
          counterpartyType: "corporation",
          counterpartyId: transfer.parentId,
          meta: { kind: "subsidiary_auto_fund_received", settlementKey: key },
        },
      ],
      DEFAULT_TX_THRESHOLDS,
      turnLengthMinutes,
      new Map()
    );

    const transition: BankingTransition = {
      key,
      retryCreditLegOnGuardFailure: true,
      kind: "subsidiary_auto_fund",
      turn: input.turn,
      currency: transfer.parentCurrency,
      legs: [
        {
          kind: "debit",
          amount: transfer.amountParent,
          valuation: {
            currencyCode: transfer.parentCurrency,
            localPerAnchor: transfer.parentRate,
          },
          collection: "corporations",
          filter: {
            _id: oid(transfer.parentId.toHexString()),
            liquidCurrencyCode: parent.liquidCurrencyCode ?? { $exists: false },
            liquidCapital: { $gte: transfer.amountParent },
            ...corporateDiscretionaryCashGuard(),
          },
          path: "liquidCapital",
          note: "Automatic parent funding",
        },
        {
          kind: "credit",
          amount: transfer.amountSubsidiary,
          valuation: {
            currencyCode: transfer.subsidiaryCurrency,
            localPerAnchor: transfer.subsidiaryRate,
          },
          collection: "corporations",
          filter: {
            _id: oid(transfer.subId.toHexString()),
            liquidCurrencyCode: sub.liquidCurrencyCode ?? { $exists: false },
          },
          path: "liquidCapital",
          note: "Automatic funding received",
        },
      ],
      projections: [
        {
          collection: "corporations",
          filter: { _id: oid(transfer.subId.toHexString()) },
          update: {
            $set: {
              "parentAutoFund.lastApplied": {
                turn: input.turn,
                amountParent: transfer.amountParent,
                amountSubsidiary: transfer.amountSubsidiary,
                at: input.now,
              },
              updatedAt: input.now,
            },
          },
          note: "Record the completed automatic transfer",
        },
        ...docs.map((doc, index) => ({
          collection: "financialTxLog",
          insert: { ...doc, _id: receiptId(`${key}:${index}`) },
          note: "Automatic funding receipt",
        })),
      ],
      event: { kind: "monetary.executed", command: "subsidiary.autoFund", amount: anchor },
    };

    try {
      let settled = await settleTransition(db, transition);
      if (settled.status === "replayed" && settled.error) {
        settled = await resumeSettlement(db, key);
      }
      if (settled.status === "rejected" && settled.appliedLegs.length === 0) {
        // Cash moved on since the plan (payouts, bond interest) or the guard
        // protects the last of the parent's money: skip quietly this turn.
        result.skipped += 1;
        continue;
      }
      if (settled.error || (settled.status !== "applied" && settled.status !== "replayed")) {
        result.errors.push(`subsidiary ${sub.name}: transfer pending recovery`);
        continue;
      }
      result.applied += 1;
      result.totalAnchor += anchor;
    } catch (err) {
      result.errors.push(
        `subsidiary ${sub.name}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return result;
}
