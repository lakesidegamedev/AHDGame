import { creditRegionalCash } from "./regionalCash";
import { taxableEarningsAnchor } from "./rules/taxableEarningsAnchor";
/** Atomic source credit: current tax, old arrears, then spendable income. */
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Document, type AnyBulkWriteOperation } from "mongodb";
import type { PlayerIncomeTaxAssessment as Assessment } from "@/lib/db/types/incomeTax";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { runWithDbSession } from "@/lib/db/sessionDb";
import { computeExpiresAtSync } from "@/lib/financialTxLog/expiresAt";
import { loadStockWithholdingContexts, stockSellerKey } from "./stockSaleWithholding";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  earnedIncomeTier,
  annualizedIncome,
  TAXABLE_PLAYER_INCOME_TYPES,
  incomeTaxRate,
} from "./rules/incomeTaxTiers";
import {
  validatePendingStockTaxReceipt,
  taxableStockAmounts,
  capitalGainsTaxRate,
} from "./rules/capitalGainsTax";
import { incomeTaxPaymentLegs, planIncomePayout } from "./rules/incomePayout";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { savingsAccountsCollection } from "@/lib/db/repositories/savingsAccounts";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { playerIncomeTaxAssessmentsCollection } from "@/lib/db/repositories/playerIncomeTaxAssessments";
import { playerIncomeTaxBatchesCollection } from "@/lib/db/repositories/playerIncomeTaxBatches";
import {
  indexIncomePayoutEarnings,
  loadIncomePayoutReferenceContext,
  type IncomePayoutEarnings,
  type IncomePayoutReferenceContext,
} from "./incomePayoutContext";

export interface IncomeCredit {
  characterId: ObjectId;
  ownerCollection: "characters" | "imperialCharacters";
  currency: CurrencyCode;
  gross: number;
  income: number;
  capital?: number;
  arrearsExempt?: number;
  /** Interest stays in savings; only earned interest, never principal, is diverted. */
  destination?: string;
  settledReceipt?: { key: string; cap: number };
  interest?: {
    pendingPath?: string;
    authoritative?: boolean;
    centralBankId?: string;
    bankId?: ObjectId;
  };
}
interface IncomeWallet {
  _id: ObjectId;
  settledKeys?: string[];
}
interface PayoutReceipt {
  _id: string;
  kind: "income-payout";
  turn: number;
  worldId: string;
  fingerprint: string;
  credits: (IncomeCredit & { net: number; currentTax: number; arrearsPaid: number })[];
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const idFor = (value: string) => new ObjectId(hash(value).slice(0, 24));

export interface IncomePayoutSourceBatch {
  source: string;
  now: Date;
  credits: IncomeCredit[];
  acceptAppliedReceipt?: boolean;
}

export { loadIncomePayoutReferenceContext, type IncomePayoutReferenceContext };

/** Bounded round trips per source batch, independent of the number of recipients. */
export async function creditIncomeAfterTax(
  db: Db,
  source: string,
  turn: number,
  now: Date,
  credits: IncomeCredit[],
  options: {
    /**
     * A receipt for this turn and source is proof the payout landed. A resumed turn
     * recomputes its credits from changed state, so the fingerprint can differ;
     * with this set the stored receipt wins instead of throwing.
     */
    acceptAppliedReceipt?: boolean;
    referenceContext?: IncomePayoutReferenceContext;
  } = {}
): Promise<PayoutReceipt["credits"]> {
  if (!credits.length) return [];
  const [settled] = await creditIncomeAfterTaxSources(
    db,
    turn,
    [{ source, now, credits, acceptAppliedReceipt: options.acceptAppliedReceipt }],
    { referenceContext: options.referenceContext }
  );
  return settled ?? [];
}

/** Settle multiple ordered income-payout sources inside one transaction and one bulkWrite per collection. */
export async function creditIncomeAfterTaxSources(
  db: Db,
  turn: number,
  sources: readonly IncomePayoutSourceBatch[],
  options: { referenceContext?: IncomePayoutReferenceContext } = {}
): Promise<PayoutReceipt["credits"][]> {
  const nonEmpty = sources.flatMap((entry, index) =>
    entry.credits.length > 0
      ? [{ ...entry, index, fingerprint: hash(JSON.stringify(entry.credits)) }]
      : []
  );
  if (!nonEmpty.length) return sources.map(() => []);
  const reference =
    options.referenceContext ??
    (await loadIncomePayoutReferenceContext(
      db,
      nonEmpty.flatMap(({ credits }) => credits),
      turn
    ));
  let committedDebts: Map<string, Assessment[]> | undefined;
  const paid = await runWithDbSession(
    db,
    async (session) => {
      const { state, rates, config, actorsByKey, medianByState, priceIndexByCountry } = reference;
      const worldId = state?.resetWorldId ?? "legacy";
      const receipts = playerIncomeTaxBatchesCollection<PayoutReceipt>(db);
      const receiptIdFor = (source: string) => `income-payout:${worldId}:${source}`;
      const previousRows = await receipts
        .find({ _id: { $in: nonEmpty.map(({ source }) => receiptIdFor(source)) } }, { session })
        .toArray();
      const previousById = new Map(previousRows.map((row) => [row._id, row]));
      const resultsByIndex: PayoutReceipt["credits"][] = sources.map(() => []);
      const pending: Array<(typeof nonEmpty)[number] & { previous?: PayoutReceipt }> = [];
      for (const entry of nonEmpty) {
        const previous = previousById.get(receiptIdFor(entry.source));
        if (previous && previous.turn > turn)
          throw new Error("Stale income payout cannot be replayed");
        if (previous?.turn === turn) {
          if (previous.fingerprint !== entry.fingerprint && !entry.acceptAppliedReceipt)
            throw new Error("Accepted income payout changed");
          resultsByIndex[entry.index] = previous.credits;
          continue;
        }
        pending.push({ ...entry, previous });
      }
      if (!pending.length) return resultsByIndex;
      const pendingSellerByKey = new Map<
        string,
        { id: ObjectId; collection: "characters" | "imperialCharacters" }
      >();
      for (const { credits } of pending) {
        for (const credit of credits) {
          const seller = { id: credit.characterId, collection: credit.ownerCollection };
          pendingSellerByKey.set(stockSellerKey(seller), seller);
        }
      }
      const pendingSellers = [...pendingSellerByKey.values()];
      const sharedContexts =
        reference.contexts ??
        (await loadStockWithholdingContexts(db, pendingSellers, turn, { income: true, session }));
      type StockContext =
        Awaited<ReturnType<typeof loadStockWithholdingContexts>> extends Map<string, infer Value>
          ? Value
          : never;
      const sharedEarningsByActor =
        reference.earningsByActor ??
        indexIncomePayoutEarnings(
          await financialTxLogCollection(db)
            .find(
              {
                subjectType: "character",
                subjectId: { $in: pendingSellers.map((seller) => seller.id) },
                type: { $in: [...TAXABLE_PLAYER_INCOME_TYPES] },
                amount: { $gt: 0 },
                turn: { $gte: Math.max(0, turn - 11), $lte: turn },
              },
              {
                session,
                projection: {
                  subjectId: 1,
                  type: 1,
                  turn: 1,
                  amount: 1,
                  currencyCode: 1,
                  anchorAmount: 1,
                  meta: 1,
                },
              }
            )
            .toArray()
        );
      const stockEarningsBySeller =
        state?.stockHoldingTaxStartTurn !== undefined && turn >= state.stockHoldingTaxStartTurn
          ? new Map(
              pendingSellers.map((seller) => {
                const key = stockSellerKey(seller);
                const actor = actorsByKey.get(key);
                const rows = (actor?.pendingStockTaxReceipts ?? []).flatMap<IncomePayoutEarnings>(
                  (receipt) => {
                    validatePendingStockTaxReceipt(receipt);
                    if (receipt.assessmentTurn > turn || receipt.assessmentTurn < turn - 11)
                      return [];
                    return [
                      {
                        subjectId: seller.id,
                        type: "stock_trade_sell" as const,
                        turn: receipt.assessmentTurn,
                        amount: receipt.amount,
                        anchorAmount: receipt.anchorAmount,
                        currencyCode: receipt.currencyCode as CurrencyCode,
                        meta: { stockTax: receipt },
                      },
                    ];
                  }
                );
                return [key, rows] as const;
              })
            )
          : undefined;
      const debts = reference.debtsByActor
        ? undefined
        : await playerIncomeTaxAssessmentsCollection<Assessment>(db)
            .find(
              {
                worldId,
                status: "unpaid",
                withheldAtSource: { $ne: true },
                turn: { $lte: turn },
                characterId: { $in: pendingSellers.map((seller) => seller.id) },
              },
              { session }
            )
            .toArray();
      const debtsByActor = reference.debtsByActor
        ? new Map(
            pendingSellers.map((seller) => {
              const key = stockSellerKey(seller);
              return [key, (reference.debtsByActor!.get(key) ?? []).map((row) => ({ ...row }))];
            })
          )
        : new Map<string, Assessment[]>();
      for (const debt of debts ?? []) {
        const key = debt.ownerCollection + ":" + debt.characterId.toHexString();
        if (!pendingSellerByKey.has(key)) continue;
        const rows = debtsByActor.get(key) ?? [];
        rows.push(debt);
        debtsByActor.set(key, rows);
      }
      const walletOps = {
        characters: [] as AnyBulkWriteOperation<IncomeWallet>[],
        imperialCharacters: [] as AnyBulkWriteOperation<IncomeWallet>[],
      };
      const savingsOps: AnyBulkWriteOperation<Document>[] = [];
      const bankOps: AnyBulkWriteOperation<Document>[] = [];
      const centralBankTotals = new Map<string, number>();
      const assessments: AnyBulkWriteOperation<Assessment>[] = [];
      const national = new Map<string, { countryId: string; amount: number }>();
      const regional = new Map<string, { countryId: string; amount: number }>();
      const logs: Document[] = [];
      const ledger: Document[] = [];
      const receiptOps: AnyBulkWriteOperation<PayoutReceipt>[] = [];
      let singleReceipt:
        { filter?: { _id: string; turn: number }; document: PayoutReceipt } | undefined;

      for (const entry of pending) {
        const { source, now, credits, fingerprint, previous } = entry;
        const key = `income-payout:${worldId}:${turn}:${source}`;
        const receiptId = receiptIdFor(source);
        const sourceSellers = new Map<
          string,
          { id: ObjectId; collection: "characters" | "imperialCharacters" }
        >();
        for (const credit of credits) {
          const seller = { id: credit.characterId, collection: credit.ownerCollection };
          sourceSellers.set(stockSellerKey(seller), seller);
        }
        const contexts = new Map<string, StockContext>();
        for (const seller of sourceSellers.values()) {
          const sellerKey = stockSellerKey(seller);
          const context = sharedContexts.get(sellerKey);
          if (context) contexts.set(sellerKey, { ...context });
        }
        const incomingByActor = new Map<string, number>();
        for (const credit of credits) {
          const actorKey = credit.ownerCollection + ":" + credit.characterId.toHexString();
          if (!contexts.has(actorKey)) continue;
          const rate = rates.get(credit.currency);
          if (!rate || !Number.isFinite(rate))
            throw new Error("Earnings exchange rate unavailable");
          incomingByActor.set(
            actorKey,
            (incomingByActor.get(actorKey) ?? 0) + credit.income / rate
          );
        }
        for (const [actorKey, context] of contexts) {
          if (turn < (context.taxStartTurn ?? turn)) continue;
          const id = actorKey.slice(actorKey.indexOf(":") + 1);
          const firstTurn = Math.max(context.taxStartTurn ?? turn, turn - 11);
          let anchor = incomingByActor.get(actorKey) ?? 0;
          for (const row of [
            ...(sharedEarningsByActor.get(id) ?? []),
            ...(stockEarningsBySeller?.get(actorKey) ?? []),
          ]) {
            if (row.turn < firstTurn) continue;
            const taxable =
              row.type === "corp_dividend" || row.type === "stock_trade_sell"
                ? taxableStockAmounts(row.type, row.amount, row.meta?.stockTax)
                : { income: row.amount, capital: 0 };
            const income = Math.max(
              0,
              taxable.income - Number(row.meta?.passThroughTaxedAmount ?? 0)
            );
            const fx = rates.get(row.currencyCode);
            if (row.amount > 0)
              anchor += taxableEarningsAnchor(row.amount, income, row.anchorAmount, fx);
          }
          const median = medianByState.get(context.stateId);
          if (!median || !Number.isFinite(median) || median <= 0)
            throw new Error("Income-tier reference unavailable");
          context.tier = earnedIncomeTier(
            annualizedIncome(
              anchor * context.regionalFx,
              Math.min(12, turn - (context.taxStartTurn ?? turn) + 1),
              TURNS_PER_YEAR
            ),
            median,
            priceIndexByCountry.get(context.countryId)
          );
        }
        const lastWalletIncrementByActor = new Map<
          string,
          { increments: Record<string, number>; tier: "low" | "middle" | "high" | undefined }
        >();
        const bankTotals = new Map<
          string,
          { id: ObjectId; debit: number; fundingRequired: number; deposits?: number }
        >();
        const results: PayoutReceipt["credits"] = [];
        const touchedActors = new Set<string>();
        const recordPayment = (
          assessment: Assessment,
          federal: number,
          region: number,
          suffix: string,
          arrears: boolean
        ) => {
          const n = national.get(assessment.nationalBudgetId) ?? {
            countryId: assessment.countryId,
            amount: 0,
          };
          n.amount += (federal / assessment.sourceFx) * assessment.nationalFx;
          national.set(assessment.nationalBudgetId, n);
          const r = regional.get(assessment.stateId) ?? {
            countryId: assessment.countryId,
            amount: 0,
          };
          r.amount += (region / assessment.sourceFx) * assessment.regionalFx;
          regional.set(assessment.stateId, r);
          if (config?.ledgerShadow) {
            const payment = incomeTaxPaymentLegs({
              ...assessment,
              characterId: assessment.characterId.toHexString(),
              federal,
              regional: region,
              capitalGains: assessment.taxKind === "capitalGains",
              fundedTreasury: config.treasuryCashLedgerEnabled === true,
            });
            for (const [name, legs] of [
              ["tax", payment.legs],
              ["cash", payment.cash],
            ] as const)
              if (legs.length)
                ledger.push({
                  _id: idFor(key + suffix + ":ledger:" + name),
                  turn,
                  createdAt: now,
                  txType:
                    assessment.taxKind === "capitalGains"
                      ? "player_capital_gains_tax"
                      : "player_income_tax",
                  legs,
                  balanced: true,
                  emitSite: "budget/incomePayout",
                });
          }
          const common = {
            turn,
            createdAt: now,
            expiresAt: computeExpiresAtSync(now, config?.turnLengthMinutes ?? 60),
            flagged: false,
          };
          logs.push({
            ...common,
            _id: idFor(key + suffix),
            type:
              assessment.taxKind === "capitalGains"
                ? "player_capital_gains_tax"
                : "player_income_tax",
            subjectType: "character",
            subjectId: assessment.characterId,
            subjectName: assessment.name,
            amount: -federal - region,
            currencyCode: assessment.currency,
            anchorAmount: (-federal - region) / assessment.sourceFx,
            meta: {
              ledgerOwnedBySettlement: true,
              assessmentId: assessment._id,
              assessedTurn: assessment.turn,
              nationalTax: federal,
              regionalTax: region,
              grossIncome: assessment.gross,
              netIncome: assessment.net,
              withheldAtSource: true,
              arrears,
              source,
              imperial: assessment.ownerCollection === "imperialCharacters",
            },
          });
          for (const [amount, currencyCode, countryId, stateId] of [
            [
              (federal / assessment.sourceFx) * assessment.nationalFx,
              assessment.nationalCurrency,
              assessment.countryId,
              undefined,
            ],
            [
              (region / assessment.sourceFx) * assessment.regionalFx,
              assessment.regionalCurrency,
              assessment.countryId,
              assessment.stateId,
            ],
          ] as const)
            if (amount > 0)
              logs.push({
                ...common,
                _id: idFor(key + suffix + (stateId ? ":regional" : ":national")),
                type: "gov_tax_revenue",
                subjectType: "government",
                subjectName: stateId ?? countryId,
                countryId,
                amount,
                currencyCode,
                meta: {
                  source:
                    assessment.taxKind === "capitalGains"
                      ? "player_capital_gains_tax"
                      : "player_income_tax",
                  ledgerOwnedBySettlement: true,
                  assessmentId: assessment._id,
                  stateId,
                  treasuryCashMovement: !stateId,
                },
              });
        };
        for (const [index, credit] of credits.entries()) {
          const actorKey = credit.ownerCollection + ":" + credit.characterId.toHexString();
          touchedActors.add(actorKey);
          const actor = actorsByKey.get(actorKey);
          if (!actor) throw new Error("Income recipient unavailable");
          const context = contexts.get(actorKey);
          const eligible = debtsByActor.get(actorKey) ?? [];
          const sourceFx =
            rates.get(credit.currency) ?? (!context && eligible.length === 0 ? 1 : undefined);
          if (!sourceFx || !Number.isFinite(sourceFx) || sourceFx <= 0)
            throw new Error("Income payout exchange rate unavailable");
          const taxable = context && turn >= (context.taxStartTurn ?? turn);
          const plan = planIncomePayout({
            gross: credit.gross,
            income: taxable ? credit.income : 0,
            capital: taxable ? (credit.capital ?? 0) : 0,
            sourceFx,
            arrearsExempt: credit.arrearsExempt,
            incomeRates: {
              national: taxable ? incomeTaxRate(context.nationalRates, context.tier) : 0,
              regional: taxable ? incomeTaxRate(context.regionalRates, context.tier) : 0,
            },
            capitalRates: {
              national: taxable ? capitalGainsTaxRate(context.nationalRates, context.tier) : 0,
              regional: taxable ? capitalGainsTaxRate(context.regionalRates, context.tier) : 0,
            },
            debts: eligible.map((debt) => ({ ...debt, id: debt._id })),
          });
          const path =
            credit.destination ??
            (state?.forexEnabled ? "currencyBalances.personal." + credit.currency : "cashOnHand");
          const increments = {
            [path]: plan.net,
            ...(credit.interest
              ? { ["currencyBalances.interestEarned." + credit.currency]: credit.gross }
              : {}),
            ...(credit.interest?.pendingPath
              ? { [credit.interest.pendingPath]: -credit.gross }
              : {}),
          };
          const lastWalletIncrement = lastWalletIncrementByActor.get(actorKey);
          if (
            !credit.settledReceipt &&
            lastWalletIncrement !== undefined &&
            lastWalletIncrement.tier === context?.tier &&
            Object.keys(increments).every((key) => !(key in lastWalletIncrement.increments))
          ) {
            Object.assign(lastWalletIncrement.increments, increments);
          } else {
            walletOps[credit.ownerCollection].push({
              updateOne: {
                filter: { _id: credit.characterId },
                update: {
                  ...(context ? { $set: { incomeTier: context.tier } } : {}),
                  ...(credit.settledReceipt
                    ? {
                        $push: {
                          settledKeys: {
                            $each: [credit.settledReceipt.key],
                            $slice: -credit.settledReceipt.cap,
                          },
                        },
                      }
                    : {}),
                  $inc: increments,
                },
              },
            });
            if (credit.settledReceipt) lastWalletIncrementByActor.delete(actorKey);
            else
              lastWalletIncrementByActor.set(actorKey, {
                increments,
                tier: context?.tier,
              });
          }
          if (credit.interest?.authoritative) {
            savingsOps.push({
              updateOne: {
                filter: {
                  ownerType: "character",
                  ownerId: credit.characterId,
                  currency: credit.currency,
                  status: { $ne: "closed" },
                },
                update: {
                  $inc: {
                    balance: plan.net,
                    interestEarned: credit.gross,
                    version: 1,
                    ...(credit.interest.pendingPath ? { accruedInterest: -credit.gross } : {}),
                  },
                  $set: { lastSettledTurn: turn, updatedAt: now },
                },
              },
            });
          }
          if (credit.interest?.centralBankId && credit.interest.authoritative) {
            const id = credit.interest.centralBankId;
            centralBankTotals.set(id, (centralBankTotals.get(id) ?? 0) + plan.net);
          }
          if (credit.interest?.bankId) {
            const id = credit.interest.bankId;
            const bankKey = id.toHexString();
            const total = bankTotals.get(bankKey) ?? {
              id,
              debit: 0,
              fundingRequired: -Infinity,
              deposits: undefined,
            };
            total.debit += credit.interest.authoritative ? credit.gross - plan.net : credit.gross;
            total.fundingRequired = Math.max(total.fundingRequired, total.debit);
            if (credit.interest.authoritative) total.deposits = (total.deposits ?? 0) + plan.net;
            bankTotals.set(bankKey, total);
          }
          if (context)
            for (const [taxKind, tax] of [
              ["income", plan.incomeTax],
              ["capitalGains", plan.capitalTax],
            ] as const) {
              if (!(tax.gross > 0)) continue;
              const {
                nationalRates: _national,
                regionalRates: _regional,
                taxStartTurn: _start,
                stampDutyRatePct: _stampDuty,
                ...terms
              } = context;
              const assessment: Assessment = {
                ...terms,
                ...tax,
                taxKind,
                _id: `${key}:${index}:${taxKind}`,
                characterId: credit.characterId,
                ownerCollection: credit.ownerCollection,
                turn,
                worldId,
                name: actor.name,
                currency: credit.currency,
                sourcePath: path,
                sourceFx,
                walletFx: state?.forexEnabled ? sourceFx : 1,
                withheldAtSource: true,
                collectedFederal: tax.federal,
                collectedRegional: tax.regional,
                collectedTurn: turn,
                status: "paid",
                createdAt: now,
              };
              assessments.push({ insertOne: { document: assessment } });
              if (tax.federal + tax.regional > 0)
                recordPayment(assessment, tax.federal, tax.regional, `:${index}:${taxKind}`, false);
            }
          for (const payment of plan.arrears) {
            const debt = eligible.find((row) => row._id === payment.id)!;
            const slice = payment.slice;
            debt.collectedFederal = slice.previousFederal + slice.federal;
            debt.collectedRegional = slice.previousRegional + slice.regional;
            debt.status = slice.fullyPaid ? "paid" : "unpaid";
            assessments.push({
              updateOne: {
                filter: { _id: debt._id, status: "unpaid" },
                update: {
                  $set: {
                    collectedFederal: debt.collectedFederal,
                    collectedRegional: debt.collectedRegional,
                    collectedTurn: turn,
                    status: slice.fullyPaid ? "paid" : "unpaid",
                  },
                },
              },
            });
            recordPayment(
              debt,
              slice.federal,
              slice.regional,
              `:${index}:arrears:${debt._id}`,
              true
            );
          }
          results.push({
            ...credit,
            net: plan.net,
            currentTax: plan.currentTax,
            arrearsPaid: plan.arrearsPaid,
          });
        }
        for (const actorKey of touchedActors) {
          const rows = debtsByActor.get(actorKey);
          if (rows?.length) {
            debtsByActor.set(
              actorKey,
              rows.filter((debt) => debt.status === "unpaid")
            );
          }
        }
        for (const { id, debit, fundingRequired, deposits } of bankTotals.values()) {
          bankOps.push({
            updateOne: {
              filter: { _id: id, "bankCharter.cashReserves": { $gte: fundingRequired } },
              update: {
                $inc: {
                  "bankCharter.cashReserves": -debit,
                  ...(deposits !== undefined ? { "bankCharter.playerDeposits": deposits } : {}),
                },
              },
            },
          });
        }
        const receipt: PayoutReceipt = {
          _id: receiptId,
          kind: "income-payout",
          turn,
          worldId,
          fingerprint,
          credits: results,
        };
        if (receiptOps.length === 0) {
          singleReceipt = previous
            ? { filter: { _id: receiptId, turn: previous.turn }, document: receipt }
            : { document: receipt };
        }
        if (previous) {
          receiptOps.push({
            replaceOne: { filter: { _id: receiptId, turn: previous.turn }, replacement: receipt },
          });
        } else {
          receiptOps.push({ insertOne: { document: receipt } });
        }
        resultsByIndex[entry.index] = results;
      }

      if (walletOps.characters.length) {
        const credited = await charactersCollection<IncomeWallet>(db).bulkWrite(
          walletOps.characters,
          { session }
        );
        if (credited.matchedCount !== walletOps.characters.length)
          throw new Error("Income recipient changed");
      }
      if (walletOps.imperialCharacters.length) {
        const credited = await imperialCharactersCollection<IncomeWallet>(db).bulkWrite(
          walletOps.imperialCharacters,
          { session }
        );
        if (credited.matchedCount !== walletOps.imperialCharacters.length)
          throw new Error("Income recipient changed");
      }
      if (savingsOps.length) {
        const saved = await savingsAccountsCollection<Document>(db).bulkWrite(savingsOps, {
          session,
        });
        if (saved.matchedCount !== savingsOps.length)
          throw new Error("Income savings account unavailable");
      }
      const centralBankOps = [...centralBankTotals].map(([id, amount]) => ({
        updateOne: {
          filter: { _id: id as never },
          update: { $inc: { householdSavingsLiability: amount } },
        },
      }));
      if (centralBankOps.length) {
        const saved = await centralBanksCollection<Document>(db).bulkWrite(centralBankOps, {
          session,
        });
        if (saved.matchedCount !== centralBankOps.length)
          throw new Error("Income central bank unavailable");
      }
      if (bankOps.length) {
        const saved = await corporationsCollection<Document>(db).bulkWrite(bankOps, { session });
        if (saved.matchedCount !== bankOps.length)
          throw new Error("Bank cannot fund income withholding");
      }
      if (assessments.length)
        await playerIncomeTaxAssessmentsCollection<Assessment>(db).bulkWrite(assessments, {
          session,
          ordered:
            new Set(
              assessments.map((operation) =>
                "insertOne" in operation
                  ? operation.insertOne.document._id
                  : "updateOne" in operation
                    ? operation.updateOne.filter._id
                    : undefined
              )
            ).size !== assessments.length,
        });
      const positiveNational = [...national].filter(([, row]) => row.amount > 0);
      const resetTargets =
        config?.treasuryCashLedgerEnabled && positiveNational.length > 0
          ? await loadResetTreasuryCashTargets(
              db,
              positiveNational.map(([, row]) => String(row.countryId))
            )
          : new Map();
      const resetOps: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
      const nationalOps = positiveNational.map(([id, row]) => {
        const resetTarget = config?.treasuryCashLedgerEnabled
          ? resetTargets.get(String(row.countryId))
          : undefined;
        if (resetTarget) {
          resetOps.push({
            updateOne: {
              filter: resetTarget.filter,
              update: { $inc: { cash: row.amount } },
            },
          });
        }
        return {
          updateOne: {
            filter: { _id: id as never, countryId: row.countryId },
            update: {
              $inc: {
                treasuryBalance: row.amount,
                ...(config?.treasuryCashLedgerEnabled && !resetTarget
                  ? { treasuryCashLocal: row.amount }
                  : {}),
              },
            },
          },
        };
      });
      if (nationalOps.length) {
        const saved = await federalBudgetCollection(db).bulkWrite(nationalOps, {
          session,
          ordered: false,
        });
        if (saved.matchedCount !== nationalOps.length)
          throw new Error("Income tax national treasury unavailable");
      }
      if (resetOps.length) {
        const savedReset = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
          db
        ).bulkWrite(resetOps, {
          session,
          ordered: false,
        });
        if (savedReset.matchedCount !== resetOps.length)
          throw new Error("Income tax reset national treasury unavailable");
      }
      await creditRegionalCash(
        db,
        [...regional].map(([stateId, row]) => ({ stateId, ...row })),
        { session }
      );
      if (logs.length)
        await financialTxLogCollection<Document>(db).bulkWrite(
          logs.map((document) => ({ insertOne: { document } })),
          { session, ordered: false }
        );
      if (ledger.length)
        await ledgerEntriesCollection<Document>(db).bulkWrite(
          ledger.map((document) => ({ insertOne: { document } })),
          { session, ordered: false }
        );
      if (receiptOps.length === 1 && singleReceipt) {
        if (singleReceipt.filter) {
          await receipts.replaceOne(singleReceipt.filter, singleReceipt.document, {
            session,
          });
        } else {
          await receipts.insertOne(singleReceipt.document, { session });
        }
      } else if (receiptOps.length > 1) {
        await receipts.bulkWrite(receiptOps, { session, ordered: false });
      }
      committedDebts = debtsByActor;
      return resultsByIndex;
    },
    { client: db.client, timeoutMS: 60000, maxCommitTimeMS: 10000 }
  ).catch((error: unknown) => {
    throw new TurnMustStopError("incomePayout", error);
  });
  if (reference.debtsByActor && committedDebts)
    for (const [key, debts] of committedDebts)
      reference.debtsByActor.set(
        key,
        debts.filter((debt) => debt.status === "unpaid")
      );
  return paid;
}
