/**
 * Turn-by-turn disbursement for enacted legislative Stimulus Checks.
 *
 * Each active turn:
 * 1. Computes the country's tranche (book total / durationTurns).
 * 2. Draws from spendable Treasury cash first (`resetNationalTreasuries.cash`,
 *    `federalBudget.treasuryCashLocal`, or legacy `federalBudget.treasuryBalance`).
 * 3. Issues sovereign bonds against the currency bond pool only for any shortfall.
 * 4. Transfers real cash into the country's state household wallets
 *    (`producerEconomyAccounts`) when the funded producer economy is active,
 *    with balanced double-entry ledger witnesses and strict crash idempotency.
 * 5. Feeds a separate legislative stimulus multiplier into `householdConsumption`
 *    without touching crisis-system stimulus collections or multipliers.
 */
import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { FederalBudget } from "@/lib/db/types/budget";
import { getNationalBudgetId, issueStimulusChecksShortfallBond } from "@/lib/bonds/sovereign";
import {
  loadPrimaryAccounting,
  poolCashPerFace,
  primaryFinancingRate,
  type PrimaryAccountingContext,
} from "@/lib/bonds/sovereignPrimarySettlement";
import { FISCAL_SCALE_STAGE, fiscalScaleStageActive } from "@/lib/budget/rules/fiscalScale";
import { spendFromTreasury } from "@/lib/budget/treasurySpend";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { computeExpiresAtSync } from "@/lib/financialTxLog/expiresAt";
import { accountId, mintSinkAccount } from "@/lib/ledger/accounts";
import type { LedgerLeg } from "@/lib/ledger/types";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import type {
  BankingTransition,
  TransitionLeg,
  TransitionProjection,
} from "@/lib/banking/rules/boundary";
import {
  cashDebitLegTarget,
  readLiveTreasuryCashLocal,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";
import { PRODUCER_ACCOUNTS } from "@/lib/market/producerMarket/liveFundingRules";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stimulusCheckProgramsCollection } from "@/lib/db/repositories/stimulusCheckPrograms";
import { logger } from "@/lib/observability/logger";
import {
  allocateStimulusToWallets,
  planStimulusTurnFunding,
  stimulusCommodityDemandMultiplier,
  stimulusTrancheBookLocal,
  type StimulusCheckProgram,
  type StimulusCheckTurnDisbursement,
} from "./rules";

export interface StimulusWalletTarget {
  accountId: string;
  stateId: string;
  countryId: string;
}

export interface StimulusDisbursementTurnResult {
  programsSettled: number;
  /** Settled household wallet credits (anchor units) keyed by `producerEconomyAccounts._id`. */
  walletCreditsAnchor: Map<string, number>;
}

type BudgetSnapshot = Pick<
  FederalBudget,
  "_id" | "countryId" | "currencyCode" | "treasuryBalance" | "treasuryCashLocal" | "fiscalScale"
>;

function deterministicObjectId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

function buildFundedDisbursementTransition(input: {
  key: string;
  turn: number;
  now: Date;
  countryId: CountryId;
  budgetId: string;
  currency: CurrencyCode;
  rate: number;
  actualCashPaidLocal: number;
  trancheBookPaidLocal: number;
  walletCredits: ReadonlyArray<{ walletId: string; amountLocal: number }>;
  wideEconomyBurnLocal: number;
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  accounting: PrimaryAccountingContext;
  programId: string;
  billId: string;
}): BankingTransition {
  const debitTarget = cashDebitLegTarget(
    input.resetTreasuryTargets,
    input.countryId,
    { _id: input.budgetId },
    input.actualCashPaidLocal
  );
  const valuation = { currencyCode: input.currency, localPerAnchor: input.rate };
  const legs: TransitionLeg[] = [
    {
      kind: "debit",
      amount: input.actualCashPaidLocal,
      valuation,
      collection: debitTarget.collection,
      filter: debitTarget.filter,
      path: debitTarget.path,
      note: "Fund legislative stimulus checks from spendable Treasury cash",
    },
  ];
  for (const credit of input.walletCredits) {
    if (!(credit.amountLocal > 0)) continue;
    legs.push({
      kind: "credit",
      amount: credit.amountLocal,
      valuation,
      collection: PRODUCER_ACCOUNTS,
      filter: { _id: credit.walletId },
      path: "cash",
      note: "Legislative stimulus check payment to state households",
    });
  }
  if (input.wideEconomyBurnLocal > 0) {
    legs.push({
      kind: "burn",
      amount: input.wideEconomyBurnLocal,
      valuation,
      note: "Legislative stimulus check share settled into wider economy",
    });
  }

  const projections: TransitionProjection[] = [];
  if (input.trancheBookPaidLocal > 0) {
    projections.push({
      collection: "federalBudget",
      filter: { _id: input.budgetId },
      update: {
        $inc: { treasuryBalance: -input.trancheBookPaidLocal },
        $set: { updatedAt: input.now },
      },
      note: "Align signed fiscal position with funded legislative stimulus disbursement",
    });
  }

  projections.push({
    collection: "financialTxLog",
    note: "Legislative stimulus checks disbursement receipt",
    insert: {
      _id: deterministicObjectId(`${input.key}:receipt`),
      type: "gov_budget_transfer",
      turn: input.turn,
      createdAt: input.now,
      expiresAt: computeExpiresAtSync(input.now, input.accounting.turnLengthMinutes),
      subjectType: "government",
      countryId: input.countryId,
      subjectName: `${input.countryId} Government`,
      amount: -input.actualCashPaidLocal,
      currencyCode: input.currency,
      anchorAmount: -input.actualCashPaidLocal / input.rate,
      meta: {
        subtype: "stimulus_checks",
        programId: input.programId,
        billId: input.billId,
        settlementKey: input.key,
        ledgerOwnedBySettlement: true,
        walletDistributedLocal: input.actualCashPaidLocal - input.wideEconomyBurnLocal,
        wideEconomyBurnLocal: input.wideEconomyBurnLocal,
      },
      flagged: false,
    },
  });

  if (input.accounting.ledgerShadow) {
    const ledgerTurn = input.accounting.ledgerTurn ?? input.turn;
    const cashLegs: LedgerLeg[] = [
      {
        account: accountId("government_cash", input.countryId, input.currency),
        amount: -input.actualCashPaidLocal,
        currencyCode: input.currency,
        anchorAmount: -input.actualCashPaidLocal / input.rate,
        role: "primary",
      },
    ];
    for (const credit of input.walletCredits) {
      if (!(credit.amountLocal > 0)) continue;
      cashLegs.push({
        account: accountId("economy_wallet", credit.walletId, input.currency),
        amount: credit.amountLocal,
        currencyCode: input.currency,
        anchorAmount: credit.amountLocal / input.rate,
        role: "primary",
      });
    }
    if (input.wideEconomyBurnLocal > 0) {
      cashLegs.push({
        account: mintSinkAccount(-1, "stimulus_checks_wide", input.currency),
        amount: input.wideEconomyBurnLocal,
        currencyCode: input.currency,
        anchorAmount: input.wideEconomyBurnLocal / input.rate,
        role: "contra",
      });
    }
    projections.push({
      collection: "ledgerEntries",
      note: "Funded stimulus checks cash stock-flow witness",
      insert: {
        _id: deterministicObjectId(`${input.key}:cash-ledger`),
        turn: ledgerTurn,
        createdAt: input.now,
        txType: "gov_budget_transfer",
        legs: cashLegs,
        balanced: true,
        emitSite: "stimulusChecks/disbursement:cash",
      },
    });
    if (input.trancheBookPaidLocal > 0) {
      projections.push({
        collection: "ledgerEntries",
        note: "Signed fiscal position stimulus checks witness",
        insert: {
          _id: deterministicObjectId(`${input.key}:fiscal-ledger`),
          turn: ledgerTurn,
          createdAt: input.now,
          txType: "gov_budget_transfer",
          legs: [
            {
              account: accountId("government", input.countryId, input.currency),
              amount: -input.trancheBookPaidLocal,
              currencyCode: input.currency,
              anchorAmount: -input.trancheBookPaidLocal / input.rate,
              role: "primary",
            },
            {
              account: mintSinkAccount(-1, "stimulus_checks", input.currency),
              amount: input.trancheBookPaidLocal,
              currencyCode: input.currency,
              anchorAmount: input.trancheBookPaidLocal / input.rate,
              role: "contra",
            },
          ],
          balanced: true,
          emitSite: "stimulusChecks/disbursement:fiscal",
        },
      });
    }
  }

  return {
    key: input.key,
    kind: "legislative_stimulus_checks",
    turn: input.turn,
    currency: input.currency,
    legs,
    projections,
    event: {
      kind: "monetary.executed",
      command: "stimulus_checks.disburse",
      subjectType: "government",
      subjectId: input.countryId,
      amount: input.actualCashPaidLocal,
      meta: { programId: input.programId, billId: input.billId },
    },
  };
}

export type StimulusCheckProgramDoc = StimulusCheckProgram<ObjectId>;
export type StimulusCheckTurnDisbursementDoc = StimulusCheckTurnDisbursement<ObjectId>;

async function settleOneProgramTurn(
  db: Db,
  input: {
    program: StimulusCheckProgramDoc;
    budget: BudgetSnapshot;
    turn: number;
    now: Date;
    accounting: PrimaryAccountingContext;
    fiscalScaleStage: number;
    wallets: readonly StimulusWalletTarget[];
    stateWeights?: ReadonlyMap<string, number>;
    plantShare: number;
    rateOverride?: number;
  }
): Promise<{
  disbursement: StimulusCheckTurnDisbursementDoc;
  walletCreditsAnchor: Array<{ walletId: string; amountAnchor: number }>;
}> {
  const { program, budget, turn, now, accounting } = input;
  const programId = program._id.toHexString();
  const countryId = program.countryId;
  const budgetId = String(budget._id);
  const currency = (resolveCountryCurrencyCode(budget) ?? program.currencyCode) as CurrencyCode;
  const observedRate =
    input.rateOverride ?? primaryFinancingRate(accounting, countryId, currency) ?? 1;
  const rate = Number.isFinite(observedRate) && observedRate > 0 ? observedRate : 1;

  const trancheBookLocal = stimulusTrancheBookLocal({
    totalAuthorizedLocal: program.totalAuthorizedLocal,
    durationTurns: program.durationTurns,
    startTurn: program.startTurn,
    turn,
  });
  const treasuryCashLedgerEnabled = accounting.treasuryCashLedgerEnabled === true;
  const resetTarget = accounting.resetTreasuryTargets?.get(countryId);
  const useFiscalScaleCash =
    treasuryCashLedgerEnabled &&
    !resetTarget &&
    fiscalScaleStageActive(input.fiscalScaleStage, FISCAL_SCALE_STAGE.TAX_AND_SPEND) &&
    typeof budget.fiscalScale?.scale === "number" &&
    budget.fiscalScale.scale > 0;
  const treasuryCashScale = useFiscalScaleCash ? Math.min(1, budget.fiscalScale!.scale) : 1;

  const availableCashBefore = treasuryCashLedgerEnabled
    ? await readLiveTreasuryCashLocal(db, accounting.resetTreasuryTargets, countryId, budget._id)
    : Math.max(0, budget.treasuryBalance ?? 0);

  const plan = planStimulusTurnFunding({
    trancheBookLocal,
    treasuryCashScale,
    availableCashLocal: availableCashBefore,
    poolCashPerFace: poolCashPerFace(accounting, countryId),
    bondUnitFaceValue: BOND_UNIT_FACE_VALUE,
    treasuryCashLedgerEnabled,
  });

  let bondFaceIssuedLocal = 0;
  let bondId: ObjectId | undefined;
  let fromBondsLocal = 0;

  if (plan.requiredBondFaceLocal >= BOND_UNIT_FACE_VALUE) {
    const bondResult = await issueStimulusChecksShortfallBond(db, {
      countryId,
      turn,
      now,
      faceAmount: plan.requiredBondFaceLocal,
      issuanceKey: `sovereign-primary:stimulus-checks:${programId}:${turn}`,
    });
    if (bondResult && bondResult.issueAmount > 0) {
      bondFaceIssuedLocal = bondResult.issueAmount;
      bondId = bondResult.bondId;
      fromBondsLocal =
        Math.round(bondResult.issueAmount * poolCashPerFace(accounting, countryId) * 100) / 100;
    }
  }

  const availableCashAfter = treasuryCashLedgerEnabled
    ? await readLiveTreasuryCashLocal(db, accounting.resetTreasuryTargets, countryId, budget._id)
    : Math.max(0, availableCashBefore + fromBondsLocal);

  const actualCashPaidLocal = treasuryCashLedgerEnabled
    ? Math.min(plan.targetCashOutlayLocal, availableCashAfter)
    : plan.targetCashOutlayLocal;
  const fromCashLocal = Math.min(actualCashPaidLocal, plan.availableCashBeforeLocal);
  const actualFromBondsLocal = Math.max(
    0,
    Math.round((actualCashPaidLocal - fromCashLocal) * 100) / 100
  );
  const unfundedShortfallLocal = Math.max(
    0,
    Math.round((plan.targetCashOutlayLocal - actualCashPaidLocal) * 100) / 100
  );
  const fundedFraction =
    plan.targetCashOutlayLocal > 0
      ? Math.min(1, actualCashPaidLocal / plan.targetCashOutlayLocal)
      : 0;
  const trancheBookPaidLocal = Math.round(trancheBookLocal * fundedFraction);

  const walletAlloc = allocateStimulusToWallets({
    fundedCashLocal: actualCashPaidLocal,
    trancheBookLocal,
    targetCashOutlayLocal: plan.targetCashOutlayLocal,
    plantShare: input.plantShare,
    wallets: input.wallets,
    stateWeights: input.stateWeights,
    treasuryCashLedgerEnabled,
  });

  const disburseKey = `stimulus-checks-disburse:${programId}:${turn}`;
  if (actualCashPaidLocal > 0) {
    if (treasuryCashLedgerEnabled) {
      const transition = buildFundedDisbursementTransition({
        key: disburseKey,
        turn,
        now,
        countryId,
        budgetId,
        currency,
        rate,
        actualCashPaidLocal,
        trancheBookPaidLocal,
        walletCredits: walletAlloc.walletCredits,
        wideEconomyBurnLocal: walletAlloc.wideEconomyBurnLocal,
        resetTreasuryTargets: accounting.resetTreasuryTargets,
        accounting,
        programId,
        billId: program.billId.toHexString(),
      });
      const settled = await settleTransition(db, transition);
      if (settled.status !== "applied" && settled.status !== "replayed") {
        throw new Error(
          settled.error ??
            `Legislative stimulus disbursement ${disburseKey} failed (${settled.status})`
        );
      }
    } else {
      await spendFromTreasury(db, countryId, trancheBookPaidLocal, {
        witness: {
          flow: "stimulus_checks",
          key: disburseKey,
          site: "stimulusChecks/disbursement",
          treasuryCashLedgerEnabled: false,
        },
      });
      if (walletAlloc.walletCredits.length > 0) {
        const valuation = { currencyCode: currency, localPerAnchor: rate };
        const moveResult = await applyMoneyMove(db, {
          key: `stimulus-checks-wallets:${programId}:${turn}`,
          kind: "producer_stimulus_checks",
          turn,
          legs: [
            {
              kind: "mint",
              amount: walletAlloc.walletDistributedLocal,
              valuation,
              note: "legislative stimulus checks already debited from signed treasury balance",
            },
            ...walletAlloc.walletCredits.map((c) => ({
              kind: "credit" as const,
              amount: c.amountLocal,
              valuation,
              collection: PRODUCER_ACCOUNTS,
              filter: { _id: c.walletId },
              path: "cash",
              note: "legislative stimulus checks household income",
            })),
          ],
        });
        if (moveResult.status !== "applied" && moveResult.status !== "replayed") {
          throw new Error(moveResult.error ?? "Legacy stimulus check wallet move failed");
        }
      }
    }
  }

  const walletCreditsAnchor = walletAlloc.walletCredits.map((c) => ({
    walletId: c.walletId,
    amountAnchor: c.amountLocal / rate,
  }));
  const walletCreditsRecord =
    walletCreditsAnchor.length > 0
      ? Object.fromEntries(walletCreditsAnchor.map((c) => [c.walletId, c.amountAnchor]))
      : undefined;

  return {
    disbursement: {
      turn,
      targetBookLocal: trancheBookLocal,
      targetCashOutlayLocal: plan.targetCashOutlayLocal,
      paidLocal: actualCashPaidLocal,
      fromCashLocal,
      fromBondsLocal: actualFromBondsLocal,
      bondFaceIssuedLocal,
      ...(bondId ? { bondId } : {}),
      walletDistributedLocal: walletAlloc.walletDistributedLocal,
      wideEconomyBurnLocal: walletAlloc.wideEconomyBurnLocal,
      unfundedShortfallLocal,
      ...(walletCreditsRecord ? { walletCreditsAnchor: walletCreditsRecord } : {}),
      settledAt: now,
    },
    walletCreditsAnchor,
  };
}

/**
 * Settle all active legislative stimulus check programs for `turn`.
 * Safe to invoke from both `fundedProducerTurn` (with live household wallets)
 * and `treasuryTurn` (fallback when producer turn does not run funded): each
 * `(programId, turn)` settles strictly once and replays its wallet credits.
 */
export async function disburseActiveStimulusChecksForTurn(
  db: Db,
  input: {
    turn: number;
    walletsByCountry?: ReadonlyMap<string, readonly StimulusWalletTarget[]>;
    stateWeightsByCountry?: ReadonlyMap<string, ReadonlyMap<string, number>>;
    plantShareByCountry?: ReadonlyMap<string, number>;
    rateByCurrency?: ReadonlyMap<string, number>;
  }
): Promise<StimulusDisbursementTurnResult> {
  const walletCreditsAnchor = new Map<string, number>();
  const programs = await stimulusCheckProgramsCollection<StimulusCheckProgramDoc>(db)
    .find(
      { status: "active", startTurn: { $lte: input.turn } },
      {
        projection: {
          _id: 1,
          countryId: 1,
          billId: 1,
          billTitle: 1,
          currencyCode: 1,
          gdpPercent: 1,
          durationTurns: 1,
          totalAuthorizedLocal: 1,
          startTurn: 1,
          endTurn: 1,
          disbursedTurns: 1,
          disbursements: 1,
        },
      }
    )
    .toArray();
  if (programs.length === 0) return { programsSettled: 0, walletCreditsAnchor };

  const now = new Date();
  const ops: AnyBulkWriteOperation<StimulusCheckProgramDoc>[] = [];
  const duePrograms: StimulusCheckProgramDoc[] = [];
  for (const program of programs) {
    if (input.turn > program.endTurn) {
      ops.push({
        updateOne: {
          filter: { _id: program._id, status: "active" },
          update: { $set: { status: "completed", updatedAt: now } },
        },
      });
      continue;
    }
    const priorDisbursement = program.disbursements?.find((d) => d.turn === input.turn);
    if (priorDisbursement) {
      if (input.walletsByCountry && priorDisbursement.walletCreditsAnchor) {
        for (const [walletId, amountAnchor] of Object.entries(
          priorDisbursement.walletCreditsAnchor
        )) {
          if (
            typeof amountAnchor === "number" &&
            Number.isFinite(amountAnchor) &&
            amountAnchor > 0
          ) {
            walletCreditsAnchor.set(
              walletId,
              (walletCreditsAnchor.get(walletId) ?? 0) + amountAnchor
            );
          }
        }
      }
      continue;
    }
    duePrograms.push(program);
  }

  if (duePrograms.length === 0) {
    if (ops.length > 0) {
      await stimulusCheckProgramsCollection<StimulusCheckProgramDoc>(db).bulkWrite(ops, {
        ordered: false,
      });
    }
    return { programsSettled: 0, walletCreditsAnchor };
  }

  const budgetIds = [...new Set(duePrograms.map((p) => getNationalBudgetId(p.countryId)))];
  const [budgets, accounting, config] = await Promise.all([
    federalBudgetCollection(db)
      .find(
        { _id: { $in: budgetIds } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            currencyCode: 1,
            treasuryBalance: 1,
            treasuryCashLocal: 1,
            "fiscalScale.scale": 1,
          },
        }
      )
      .toArray(),
    loadPrimaryAccounting(db),
    gameConfigCollection<{ _id: string; fiscalScaleStage?: number }>(db).findOne(
      { _id: "default" },
      { projection: { fiscalScaleStage: 1 } }
    ),
  ]);
  const budgetByCountry = new Map<string, BudgetSnapshot>();
  for (const b of budgets) {
    const cid = b.countryId ?? (b._id === "federal" ? "US" : String(b._id));
    budgetByCountry.set(cid, b);
  }
  const fiscalScaleStage = config?.fiscalScaleStage ?? 0;

  let programsSettled = 0;
  for (const program of duePrograms) {
    const budget = budgetByCountry.get(program.countryId);
    if (!budget) continue;
    const wallets = input.walletsByCountry?.get(program.countryId) ?? [];
    const stateWeights = input.stateWeightsByCountry?.get(program.countryId);
    const plantShare =
      input.plantShareByCountry?.get(program.countryId) ?? (wallets.length > 0 ? 1 : 0);
    const ccy = resolveCountryCurrencyCode(budget) ?? program.currencyCode;
    const rateOverride = ccy ? input.rateByCurrency?.get(ccy) : undefined;
    try {
      const result = await settleOneProgramTurn(db, {
        program,
        budget,
        turn: input.turn,
        now,
        accounting,
        fiscalScaleStage,
        wallets,
        stateWeights,
        plantShare,
        rateOverride,
      });
      for (const credit of result.walletCreditsAnchor) {
        walletCreditsAnchor.set(
          credit.walletId,
          (walletCreditsAnchor.get(credit.walletId) ?? 0) + credit.amountAnchor
        );
      }
      const d = result.disbursement;
      const completed =
        input.turn >= program.endTurn || program.disbursedTurns + 1 >= program.durationTurns;
      ops.push({
        updateOne: {
          filter: { _id: program._id, "disbursements.turn": { $ne: input.turn } },
          update: {
            $push: { disbursements: d },
            $inc: {
              disbursedTurns: 1,
              totalDisbursedLocal: d.paidLocal,
              totalFromCashLocal: d.fromCashLocal,
              totalFromBondsLocal: d.fromBondsLocal,
              totalWalletDistributedLocal: d.walletDistributedLocal,
              totalUnfundedShortfallLocal: d.unfundedShortfallLocal,
            },
            $set: {
              status: completed ? "completed" : "active",
              updatedAt: now,
            },
          },
        },
      });
      programsSettled++;
    } catch (error) {
      logger.error("stimulusChecks", "Failed to disburse legislative stimulus turn", {
        programId: program._id.toHexString(),
        countryId: program.countryId,
        turn: input.turn,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  if (ops.length > 0) {
    await stimulusCheckProgramsCollection<StimulusCheckProgramDoc>(db).bulkWrite(ops, {
      ordered: false,
    });
  }

  return { programsSettled, walletCreditsAnchor };
}

/**
 * Load per-country commodity-market household demand multipliers from
 * legislative stimulus checks disbursed on `turn`. Completely independent of
 * crisis-system `loadFinancialCrisisDemand`.
 */
export async function loadLegislativeStimulusDemand(
  db: Db,
  turn: number,
  budgets: ReadonlyArray<Pick<FederalBudget, "countryId" | "gdp" | "gdpSmoothed">>
): Promise<Map<string, number>> {
  const programs = await stimulusCheckProgramsCollection<
    Pick<StimulusCheckProgramDoc, "countryId" | "disbursements">
  >(db)
    .find({ "disbursements.turn": turn }, { projection: { countryId: 1, disbursements: 1 } })
    .toArray();
  const multipliers = new Map<string, number>();
  if (programs.length === 0) return multipliers;

  const bookPaidByCountry = new Map<string, number>();
  for (const program of programs) {
    const entry = program.disbursements?.find((d) => d.turn === turn);
    if (!entry || !(entry.paidLocal > 0) || !(entry.targetBookLocal > 0)) continue;
    const fundedFraction =
      entry.targetCashOutlayLocal > 0
        ? Math.min(1, entry.paidLocal / entry.targetCashOutlayLocal)
        : 1;
    const bookPaid = entry.targetBookLocal * fundedFraction;
    if (bookPaid > 0) {
      bookPaidByCountry.set(
        program.countryId,
        (bookPaidByCountry.get(program.countryId) ?? 0) + bookPaid
      );
    }
  }

  for (const budget of budgets) {
    const countryId = String(budget.countryId);
    const disbursedBookLocal = bookPaidByCountry.get(countryId) ?? 0;
    if (!(disbursedBookLocal > 0)) continue;
    const mult = stimulusCommodityDemandMultiplier({
      gdpLocal: budget.gdpSmoothed || budget.gdp,
      disbursedBookLocal,
    });
    if (mult > 1) multipliers.set(countryId, mult);
  }
  return multipliers;
}
