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
import { debitTreasuryCompensation } from "@/lib/nationalization/treasury";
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
import { isDuplicateKeyError } from "@/lib/api/errors";

class GroupReliefBatchConflict extends Error {}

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

      const pay = async (db: Db) => {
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
        if ((await creditCorpLiquidCapital(db, corp._id, localAmount)) === null)
          throw new GroupReliefBatchConflict("Group relief recipient disappeared");
      };
      let paid = localAmount;
      if (db.client && !boundSession(db)) {
        paid = await withTurnValueSettlement(
          db,
          `group-relief-${corp._id}`,
          currentTurn,
          async (db) => {
            await pay(db);
            return localAmount;
          }
        );
      } else {
        await pay(db);
      }
      credit.entry = creditEntry(credit, paid);
    } catch (err) {
      credit.error = `group relief ${corp.name}: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  const settleCountry = async (country: ReliefCredit[]) => {
    const { countryId } = country[0];
    const budget = budgetByCountry.get(countryId);
    if (budget && db.client) {
      const currency = currencyForCountry(countryId);
      const rate = fxByCurrency.get(currency) ?? 1;
      const localCredits = country
        .map((credit) => ({ credit, amount: corpAmountFor(credit) }))
        .filter(({ amount }) => Number.isFinite(amount) && amount > 0);
      // The sum of individually rounded debits is the amount owed by Treasury.
      const totalLocal = localCredits.reduce(
        (sum, { credit }) =>
          sum + Math.round(writeGovBudgetLocal(credit.reliefAnchor, currency, rate)),
        0
      );
      const totalAnchor = totalLocal / writeGovBudgetLocal(1, currency, rate);
      const funded = ledger.context?.treasuryCashLedgerEnabled === true;
      const key = `group-relief:${currentTurn}:country:${countryId.toLowerCase()}`;
      try {
        const paid = await withTurnValueSettlement(
          db,
          `group-relief-country-${countryId.toLowerCase()}`,
          currentTurn,
          async (db) => {
            if (
              !(totalLocal > 0) ||
              Math.round(writeGovBudgetLocal(totalAnchor, currency, rate)) !== totalLocal
            )
              return null;
            const current = await federalBudgetCollection(db).findOne(
              { _id: budget._id },
              { projection: { treasuryBalance: 1, treasuryCashLocal: 1 } }
            );
            const resetCash = funded
              ? ledger.context?.resetTreasuryTargets?.get(countryId)?.cashLocal
              : undefined;
            const availableCash = funded
              ? (resetCash ?? current?.treasuryCashLocal ?? 0)
              : current?.treasuryBalance;
            if (!current || availableCash === undefined || availableCash < totalLocal) return null;

            if (funded) {
              const legKeys = localCredits.map(
                ({ credit }) =>
                  `treasury-nationalization:group-relief:${currentTurn}:${credit.corp._id}`
              );
              const prior = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
                { _id: { $in: legKeys } },
                { projection: { _id: 1 } }
              );
              if (prior) return null;
            }
            await debitTreasuryCompensation(
              db,
              countryId,
              totalAnchor,
              fxByCurrency,
              now,
              {
                flow: "group_loss_relief",
                key,
                ledger,
              },
              currency
            );
            const written = await corporationsCollection(db).bulkWrite(
              localCredits.map(({ credit, amount }) => ({
                updateOne: {
                  filter: { _id: credit.corp._id, countryId },
                  update: { $inc: { liquidCapital: amount }, $set: { updatedAt: now } },
                },
              })),
              { ordered: false }
            );
            if (written.matchedCount !== localCredits.length)
              throw new GroupReliefBatchConflict("Group relief recipients changed");
            return localCredits.map(
              ({ credit, amount }) => [credit.corp._id.toString(), amount] as const
            );
          }
        );
        if (paid) {
          const paidById = new Map(paid);
          for (const credit of country) {
            const amount = paidById.get(credit.corp._id.toString());
            if (amount !== undefined) credit.entry = creditEntry(credit, amount);
          }
          return;
        }
      } catch (error) {
        // Only a known aborted transaction can safely use individual debits.
        if (!(error instanceof GroupReliefBatchConflict) && !isDuplicateKeyError(error))
          throw error;
      }
    }
    for (const credit of country) await settleCredit(credit);
  };
  if (boundSession(db)) {
    // The enclosing transaction owns rollback, so avoid a nested batch fallback.
    for (const credit of credits) await settleCredit(credit);
  } else {
    await runInLanes([...byCountry.values()], 8, settleCountry);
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
