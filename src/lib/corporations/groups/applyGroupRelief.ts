/**
 * Apply group loss relief for the turn: credit the relieved tax back to the
 * corporations that paid it, and debit the country treasury that collected it.
 *
 * Conserved on both legs. Nothing is minted: every ₳ credited to a corporation
 * here was collected from that same group, in that same country, this same
 * turn - the cap in `computeGroupRelief` guarantees it.
 */

import type { ObjectId, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpLiquidCapital,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { creditCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { debitTreasury, debitTreasuryCompensation } from "@/lib/nationalization/treasury";
import { resolveTreasuryCashOptions } from "@/lib/nationalization/treasuryLedger";
import { resolveFormalizedGroups, resolveGroupRows } from "./groupMembership";
import {
  computeGroupRelief,
  poolByGroupAndCountry,
  type GroupMemberTaxPosition,
} from "./lossRelief";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { Corporation, TxThresholds } from "@/lib/db/types";
import { boundSession } from "@/lib/db/sessionDb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resolveCountryCurrencyCode, writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import { eraRateForCurrency } from "@/lib/currency/rules/currencyRates";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

/** The per-corp figures the turn already computed, narrowed to what relief needs. */
export interface CorpTaxSnapshotRow {
  corpId: ObjectId;
  incomePreDividends: number;
  federalTaxPaid: number;
  stateTaxPaid: number;
}

export interface GroupReliefResult {
  groupsRelieved: number;
  corpsCredited: number;
  totalReliefAnchor: number;
  errors: string[];
}

export async function applyGroupLossRelief(
  db: Db,
  snapshots: CorpTaxSnapshotRow[],
  currentTurn: number,
  now: Date,
  preloaded?: {
    corporations?: readonly Corporation[];
    exchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>;
    thresholds?: TxThresholds;
  }
): Promise<GroupReliefResult> {
  const result: GroupReliefResult = {
    groupsRelieved: 0,
    corpsCredited: 0,
    totalReliefAnchor: 0,
    errors: [],
  };
  if (snapshots.length === 0) return result;

  const membership = preloaded?.corporations
    ? resolveGroupRows(preloaded.corporations)
    : await resolveFormalizedGroups(db);
  if (membership.membersByRootId.size === 0) return result;

  // Only corps that are actually in a multi-member group can matter.
  const groupedIds = new Set<string>();
  for (const members of membership.membersByRootId.values()) {
    for (const id of members) groupedIds.add(id);
  }
  const relevant = snapshots.filter((s) => groupedIds.has(s.corpId.toString()));
  if (relevant.length === 0) return result;

  const corps =
    preloaded?.corporations ??
    (await corporationsCollection(db)
      .find({ _id: { $in: relevant.map((s) => s.corpId) } })
      .toArray());
  const corpById = new Map(corps.map((c) => [c._id.toString(), c]));

  const positions: Array<GroupMemberTaxPosition & { groupRootId: string }> = [];
  for (const snap of relevant) {
    const corp = corpById.get(snap.corpId.toString());
    if (!corp?.countryId) continue;
    // State-owned corps are outside the private tax group entirely.
    if (corp.countryOwnerId || corp.ownershipState === "stateOwned") continue;
    positions.push({
      corporationId: snap.corpId,
      countryId: corp.countryId,
      groupRootId: membership.rootByCorpId.get(snap.corpId.toString()) ?? snap.corpId.toString(),
      incomePreTaxAnchor: snap.incomePreDividends,
      taxPaidAnchor: (snap.federalTaxPaid ?? 0) + (snap.stateTaxPaid ?? 0),
    });
  }

  type ReliefCredit = {
    corp: Corporation;
    group: number;
    countryId: CountryId;
    reliefAnchor: number;
    lossesSurrenderedAnchor: number;
    entry?: TxInput;
    error?: string;
  };
  const credits: ReliefCredit[] = [];
  const byCountry = new Map<CountryId, ReliefCredit[]>();
  let group = 0;
  for (const [, pool] of poolByGroupAndCountry(positions)) {
    const outcome = computeGroupRelief(pool);
    group++;
    for (const allocation of outcome.allocations) {
      const corp = corpById.get(allocation.corporationId.toString());
      if (!corp) continue;
      const countryId = allocation.countryId as CountryId;
      const credit = {
        corp,
        group,
        countryId,
        reliefAnchor: allocation.reliefAnchor,
        lossesSurrenderedAnchor: outcome.lossesSurrenderedAnchor,
      };
      credits.push(credit);
      const country = byCountry.get(countryId);
      if (country) country.push(credit);
      else byCountry.set(countryId, [credit]);
    }
  }
  if (credits.length === 0) return result;

  // Treasury compensation uses live quotes, including the authority's quote
  // for shared currencies. Corporation cash also accepts authored era rates.
  const [fxByCurrency, budgets, ledger, thresholds] = await Promise.all([
    loadFxRatesByCurrency(db),
    federalBudgetCollection(db)
      .find(
        { countryId: { $in: [...byCountry.keys()] } },
        { projection: { countryId: 1, currencyCode: 1 } }
      )
      .toArray(),
    resolveTreasuryCashOptions(db),
    preloaded?.thresholds ?? loadTxThresholds(db),
  ]);
  const corpRates = new Map(preloaded?.exchangeRatesByCurrency);
  for (const [currency, rate] of fxByCurrency) corpRates.set(currency, rate);
  const missingRates = new Set(
    credits.flatMap(({ corp }) => {
      const currency = resolveCorpLiquidCurrencyCode(corp);
      return currency && !corpRates.has(currency) ? [currency] : [];
    })
  );
  if (missingRates.size > 0) {
    const preset = await gameStateCollection(db)
      .findOne({ _id: "current" }, { projection: { preset: 1 } })
      .then((state) => state?.preset ?? DEFAULT_SEED_PRESET)
      .catch(() => undefined);
    for (const currency of missingRates) {
      const rate = eraRateForCurrency(currency, preset);
      if (rate !== undefined) corpRates.set(currency, rate);
    }
  }
  const budgetByCountry = new Map(budgets.map((budget) => [budget.countryId, budget]));
  const currencyForCountry = (countryId: CountryId) =>
    resolveCountryCurrencyCode(budgetByCountry.get(countryId) ?? { countryId }) ?? "USD";
  const corpAmountFor = ({ corp, reliefAnchor }: ReliefCredit) =>
    Math.round(
      anchorToCorpLiquidCapital(reliefAnchor, corp, fxRateForCorpFromMap(corp, corpRates))
    );
  const creditEntry = (
    { corp, countryId, reliefAnchor, lossesSurrenderedAnchor }: ReliefCredit,
    amount: number
  ): TxInput => ({
    type: "corp_group_relief",
    turn: currentTurn,
    createdAt: now,
    subjectType: "corporation",
    subjectId: corp._id,
    subjectName: corp.name,
    amount,
    currencyCode: resolveCorpLiquidCurrencyCode(corp) ?? "USD",
    counterpartyType: "government",
    counterpartyName: `${countryId} treasury`,
    meta: {
      kind: "group_loss_relief",
      countryId,
      reliefAnchor,
      lossesSurrenderedAnchor,
    },
  });
  const settleCredit = async (credit: ReliefCredit) => {
    const { corp, countryId, reliefAnchor } = credit;
    try {
      const localAmount = corpAmountFor(credit);
      if (localAmount <= 0) return;

      // Debit first, in the treasury's own currency: a refused funded debit
      // throws before the corporation is credited, so nothing is minted.
      await debitTreasuryCompensation(
        db,
        countryId,
        reliefAnchor,
        fxByCurrency,
        now,
        {
          flow: "group_loss_relief",
          key: `group-relief:${currentTurn}:${corp._id.toString()}`,
          ledger,
        },
        currencyForCountry(countryId)
      );
      await creditCorpLiquidCapital(db, corp._id, localAmount);
      credit.entry = creditEntry(credit, localAmount);
    } catch (err) {
      credit.error = `group relief ${corp.name}: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  const settleCountryBatch = async (countryId: CountryId, country: ReliefCredit[]) => {
    if (country.length < 2 || !ledger.context?.treasuryCashLedgerEnabled) return false;
    const currency = currencyForCountry(countryId);
    const rate = fxByCurrency.get(currency) ?? 1;
    const payments = country.map((credit) => ({
      credit,
      corpAmount: corpAmountFor(credit),
      treasuryAmount: Math.round(writeGovBudgetLocal(credit.reliefAnchor, currency, rate)),
    }));
    if (
      payments.some(
        ({ corpAmount, treasuryAmount }) =>
          !Number.isSafeInteger(corpAmount) ||
          corpAmount <= 0 ||
          !Number.isSafeInteger(treasuryAmount) ||
          treasuryAmount <= 0
      )
    )
      return false;
    const total = payments.reduce((sum, payment) => sum + payment.treasuryAmount, 0);
    if (!Number.isSafeInteger(total)) return false;

    const settled = await withTurnValueSettlement(
      db,
      "group-loss-relief",
      currentTurn,
      async (tx) => {
        const treasury = await federalBudgetCollection(tx).findOne(
          { countryId },
          { projection: { countryId: 1, currencyCode: 1, treasuryCashLocal: 1 } }
        );
        // A cash-constrained treasury pays in allocation order.
        if (
          !treasury ||
          (treasury.treasuryCashLocal ?? 0) < total ||
          resolveCountryCurrencyCode(treasury) !== currency
        )
          return false;
        const prior = await bankMoneyMovesCollection<{ _id: string }>(tx).findOne(
          {
            _id: {
              $in: country.map(
                ({ corp }) => `treasury-nationalization:group-relief:${currentTurn}:${corp._id}`
              ),
            },
          },
          { projection: { _id: 1 } }
        );
        if (prior) return false;

        await debitTreasury(tx, countryId, total, now, {
          flow: "group_loss_relief",
          key: `group-relief:${currentTurn}:${countryId}:batch`,
          ledger,
        });
        const credits = await corporationsCollection(tx).bulkWrite(
          payments.map(({ credit: { corp }, corpAmount }) => ({
            updateOne: {
              filter: {
                _id: corp._id,
                countryId,
                liquidCurrencyCode:
                  corp.liquidCurrencyCode === undefined
                    ? { $exists: false }
                    : corp.liquidCurrencyCode,
              },
              update: { $inc: { liquidCapital: corpAmount }, $set: { updatedAt: now } },
            },
          })),
          { ordered: false }
        );
        if (credits.matchedCount !== payments.length)
          throw new Error("Group relief recipient changed during settlement");
        return true;
      },
      { sourceKey: `${currentTurn}:${countryId}` }
    );

    if (settled) {
      for (const { credit, corpAmount } of payments) credit.entry = creditEntry(credit, corpAmount);
    }
    return settled;
  };
  if (boundSession(db)) {
    for (const credit of credits) await settleCredit(credit);
  } else {
    // Keep funded debits on one treasury in allocation order.
    await runInLanes([...byCountry], 8, async ([countryId, credits]) => {
      if (await settleCountryBatch(countryId, credits)) return;
      for (const credit of credits) await settleCredit(credit);
    });
  }
  const groups = new Set<number>();
  const entries: TxInput[] = [];
  for (const credit of credits) {
    if (credit.error) result.errors.push(credit.error);
    if (credit.entry) {
      entries.push(credit.entry);
      groups.add(credit.group);
      result.totalReliefAnchor += credit.reliefAnchor;
    }
  }
  if (entries.length > 0) await emitTxBulk(db, entries, thresholds);
  result.corpsCredited = entries.length;
  result.groupsRelieved = groups.size;
  return result;
}
