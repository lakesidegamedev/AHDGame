import { supplyPercent } from "@/lib/appropriations/rules";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { annualAppropriationsEnforcement } from "@/lib/appropriations/runtimeScope";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { logger } from "@/lib/observability/logger";
import {
  fundedTreasuryPaymentLegs,
  treasuryAnchorValuation,
} from "@/lib/budget/rules/treasuryAccrual";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { snapshotTreasuryCurrency } from "@/lib/ledger/balanceSnapshot";
/**
 * V2 sovereign cash and Cabinet delivery. Actual bond payouts are reconciled
 * before a department receives authority; durable receipts make retries safe.
 */
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type { BondTurnResult } from "@/lib/turn/bondTurn";
import { includedAuthorityPerTurn } from "@/lib/governmentFinance/rules/appropriation";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  type ResetV2Readiness,
} from "@/lib/resetVersions/rules";
import { planResetCashTurn } from "./rules/cashTurn";
import { reconcileSovereignDebtFaceFlows } from "./rules/sovereignProceeds";
import { buildResetAuthorityClaims } from "./rules/authorityClaims";
import {
  buildNonDepartmentPrimarySpendingClaim,
  nonDepartmentSpendingClaimId,
} from "./rules/nonDepartmentSpending";
import { ANNUAL_APPROPRIATION_REDUCTION_LINE } from "@/lib/budget/rules/annualAppropriations";
import type { ResetNationalTreasurySnapshot } from "./rules/treasurySnapshot";
import type {
  ResetDepartmentAccountSnapshot,
  ResetDepartmentContinuitySnapshot,
} from "./rules/liveDepartmentAccount";
import { settleLiveDepartmentTurn } from "./rules/liveDepartmentTurn";
import { loadMinistryCapacity } from "@/lib/cabinet/ministryCapacity";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import {
  activeDepartmentProgramFamilyIds,
  activeDepartmentProgramFundingControl,
} from "@/lib/resetCabinet/rules/programRoster";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { resetDepartmentContinuityCollection } from "@/lib/db/repositories/resetDepartmentContinuity";
import { loadEnactedAnnualBudgets } from "@/lib/budget/annualBudgetRecords";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
import { planAnnualDepartmentAppropriations } from "./rules/annualDepartmentAppropriations";

/** Most missed turns paid out automatically (one real-world day); a longer gap needs a person. */
const MAX_RECOVERY_TURNS = 24;

type CashTurnInput = {
  db: Db;
  gameState: GameState;
  turn: number;
  bondFlows: BondTurnResult;
  ready?: ResetV2Readiness;
  enforceAnnualAppropriations?: boolean;
  treasuryCashLedgerEnabled?: boolean;
};

function cashCountries(input: CashTurnInput) {
  return RESET_V2_COUNTRIES.filter(
    (country) =>
      resetSystemVersionsForCountry(input.gameState, input.ready ?? RESET_V2_READY, country)
        .cabinet === "v2"
  );
}

export async function settleResetTreasuryCashTurn(input: CashTurnInput) {
  const replayFailures = await recoverMissedCashTurns(input);
  return settleCashTurnFor(input, cashCountries(input), replayFailures);
}

/**
 * A failed step can leave departments unpaid for a receipted turn, and the next
 * run then holds the country, leaving its treasury behind too. Settle those turns
 * first, oldest first. Bond cash belongs to the turn that is running now, so
 * recovered turns carry none. The fault that stops a country's replay is
 * returned so the current turn's held-country error names it, not only the log.
 */
async function recoverMissedCashTurns(input: CashTurnInput): Promise<Map<string, string>> {
  const { db, gameState, turn } = input;
  const countries = cashCountries(input);
  const worldId = gameState.resetWorldId;
  const replayFailures = new Map<string, string>();
  if (!countries.length || !worldId || turn !== gameState.currentTurn + 1) return replayFailures;
  const filter = { worldId, countryId: { $in: countries } };
  const [treasuries, accounts] = await Promise.all([
    resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db).find(filter).toArray(),
    resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db).find(filter).toArray(),
  ]);
  for (const country of countries) {
    const treasury = treasuries.find((row) => row._id === country);
    if (!treasury) continue;
    const settled = treasury.settledThroughTurn;
    if (turn - 1 - settled > MAX_RECOVERY_TURNS) continue;
    // Only an unpaid receipt is recovered. A treasury that lags with its
    // departments in step is a different fault and stays held.
    const deliveryMissed = accounts.some(
      (account) =>
        account.countryId === country &&
        !account.externallySettled &&
        account.accruedThroughTurn === settled - 1
    );
    if (!deliveryMissed) continue;
    for (let missed = settled; missed < turn; missed++) {
      try {
        await settleCashTurnFor(
          {
            ...input,
            turn: missed,
            gameState: { ...gameState, currentTurn: missed - 1 },
            bondFlows: {
              ...input.bondFlows,
              sovereignCashProceedsByCountry: {},
              sovereignDebtFaceIssuedByCountry: {},
              sovereignMaturityCashPaidByCountry: {},
              sovereignDebtFaceRetiredByCountry: {},
              sovereignCouponPaidByCountry: {},
              sovereignResetTreasuryCashSettledByCountry: {},
            },
          },
          [country]
        );
        logger.warn("treasury-cash", "Recovered a missed cash turn", {
          worldId,
          countryId: country,
          turn: missed,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        replayFailures.set(country, reason);
        // The current turn's pass holds this country and reports why; the
        // recorded reason makes that report name the replay fault too.
        logger.warn("treasury-cash", "Missed cash turn could not be recovered", {
          worldId,
          countryId: country,
          turn: missed,
          reason,
        });
        break;
      }
    }
  }
  return replayFailures;
}

async function settleCashTurnFor(
  input: CashTurnInput,
  countries: ReturnType<typeof cashCountries>,
  replayFailures: ReadonlyMap<string, string> = new Map()
) {
  const { db, gameState, turn, bondFlows } = input;
  if (!countries.length) return { countries: 0, accounts: 0, advanced: 0, replayed: 0 };
  if (!gameState.resetWorldId || turn !== gameState.currentTurn + 1) {
    throw new Error("V2 cash settlement needs the next turn and current world");
  }
  const worldId = gameState.resetWorldId;
  const filter = { worldId, countryId: { $in: countries } };
  const treasuryCollection = resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db);
  const accountCollection = resetDepartmentAccountsCollection<ResetDepartmentAccountSnapshot>(db);
  const [treasuries, accounts, continuity, budgets, currentPrograms] = await Promise.all([
    treasuryCollection.find(filter).toArray(),
    accountCollection.find(filter).toArray(),
    resetDepartmentContinuityCollection<ResetDepartmentContinuitySnapshot>(db)
      .find(filter)
      .toArray(),
    federalBudgetCollection(db)
      .find(nationalBudgetCountryFilter(countries), {
        projection: {
          countryId: 1,
          fiscalYear: 1,
          legislativeSupply: 1,
          "revenue.total": 1,
          "spending.total": 1,
          "spending.debtInterest": 1,
          [`spending.byCategory.${ANNUAL_APPROPRIATION_REDUCTION_LINE}`]: 1,
          financialCrisisAusterityUntilTurn: 1,
          "financialCrisisAusterityBaseSpending.total": 1,
          "financialCrisisAusterityBaseSpending.debtInterest": 1,
          [`financialCrisisAusterityBaseSpending.byCategory.${ANNUAL_APPROPRIATION_REDUCTION_LINE}`]: 1,
          "debt.ceiling": 1,
          "debt.principal": 1,
        },
      })
      .toArray(),
    resetLawProgramsCollection<ResetLawProgramDocument>(db)
      .find(
        { worldId, country: { $in: countries }, scope: "national" },
        {
          projection: {
            country: 1,
            scope: 1,
            familyId: 1,
            choice: 1,
            fundingAccountId: 1,
          },
        }
      )
      .toArray(),
  ]);
  const annualBudgets = await loadEnactedAnnualBudgets(
    db,
    worldId,
    countries,
    Math.max(...budgets.map((budget) => budget.fiscalYear ?? 0)),
    turn
  );
  // Bond capture is shared by every country, so a missing map is a whole-turn
  // fault and stops the step before any write.
  for (const values of [
    bondFlows.sovereignCashProceedsByCountry,
    bondFlows.sovereignDebtFaceIssuedByCountry,
    bondFlows.sovereignMaturityCashPaidByCountry,
    bondFlows.sovereignDebtFaceRetiredByCountry,
    bondFlows.sovereignCouponPaidByCountry,
  ]) {
    if (!values) throw new Error("V2 cash needs actual bond flow capture");
  }
  const ministryCapacity = await loadMinistryCapacity(db, countries, input.gameState);
  const planCountry = (country: (typeof countries)[number]) => {
    const books = treasuries.filter((row) => row.countryId === country && row._id === country);
    const reserves = continuity.filter((row) => row.countryId === country && row._id === country);
    const sources = budgets.filter((row) => withNationalBudgetCountry(row).countryId === country);
    const roster = accounts.filter((account) => account.countryId === country);
    if (
      books.length !== 1 ||
      reserves.length !== 1 ||
      sources.length !== 1 ||
      !roster.length ||
      new Set(roster.map((account) => account._id)).size !== roster.length
    ) {
      throw new Error(`Incomplete v2 cash roster for ${country}`);
    }
    const opening = books[0]!;
    const reserve = reserves[0]!;
    const budget = sources[0]!;
    if (
      !opening.departmentAccountIds?.length ||
      opening.departmentAccountIds.some((id) => !roster.some((account) => account._id === id))
    )
      throw new Error(`Missing seeded v2 department account for ${country}`);
    if (
      opening.worldId !== worldId ||
      reserve.worldId !== worldId ||
      reserve.sourceTurn !== opening.sourceTurn
    )
      throw new Error("V2 cash book identity does not match its world opening");
    if (opening.settledThroughTurn !== turn - 1 && opening.settledThroughTurn !== turn) {
      throw new Error(
        `V2 cash receipt skipped a turn: ${country} settled through ${opening.settledThroughTurn}, settling ${turn} (opened at ${opening.sourceTurn})`
      );
    }
    const start = appropriationsStartTurn();
    const fiscalStart = getFiscalCalendarConfig(country).startTurnInYear;
    const replaying = opening.settledThroughTurn === turn;
    const enforcement = input.enforceAnnualAppropriations ?? annualAppropriationsEnforcement();
    const usesAnnualBudgetAuthority = isAnnualAppropriationCountry(country);
    // Annual-budget countries (US/CA) use the enacted annualBudgets schedule as
    // their single source of spending authority. Other v2 countries only apply
    // legislativeSupply when appropriations enforcement is enabled so preview
    // rollover never cuts funding.
    const supplyByAccount = new Map<string, Record<string, number>>(
      replaying && !usesAnnualBudgetAuthority
        ? Object.entries(opening.lastSupplyByAccount ?? {})
        : []
    );
    if (
      !replaying &&
      !usesAnnualBudgetAuthority &&
      enforcement &&
      start !== null &&
      turn >= start
    ) {
      for (const account of roster) {
        const supply: Record<string, number> = {};
        for (const familyId of Object.keys(account.familyAnnualDemand)) {
          const control = activeDepartmentProgramFundingControl(account, familyId, currentPrograms);
          supply[familyId] = supplyPercent(
            budget.legislativeSupply,
            turn,
            start,
            fiscalStart,
            familyId,
            control !== "adjustable"
          );
        }
        supplyByAccount.set(account._id, supply);
      }
    }
    const enacted = annualBudgets.find(
      (record) => record.countryId === country && record.fiscalYear <= budget.fiscalYear
    );
    const limits = replaying ? [] : (enacted?.limits ?? []);
    const { demandByAccount: plannedDemand } = planAnnualDepartmentAppropriations(
      roster,
      currentPrograms,
      limits
    );
    const effectiveDemand = replaying
      ? new Map(Object.entries(opening.lastAppropriatedDemandByAccount ?? {}))
      : enforcement
        ? plannedDemand
        : undefined;
    const departmentClaims = buildResetAuthorityClaims(
      roster,
      reserve,
      turn,
      effectiveDemand,
      supplyByAccount
    );
    const unconstrainedCabinetClaimsTotal =
      !effectiveDemand && supplyByAccount.size === 0
        ? departmentClaims.reduce((sum, claim) => sum + claim.amount, 0)
        : buildResetAuthorityClaims(roster, reserve, turn).reduce(
            (sum, claim) => sum + claim.amount,
            0
          );
    const nonDepartmentClaim = buildNonDepartmentPrimarySpendingClaim({
      countryId: country,
      turn,
      spending: budget.spending,
      financialCrisisAusterityUntilTurn: budget.financialCrisisAusterityUntilTurn,
      financialCrisisAusterityBaseSpending: budget.financialCrisisAusterityBaseSpending,
      unconstrainedCabinetClaimsTotal,
      priorArrears: opening.claimArrears?.[nonDepartmentSpendingClaimId(country)],
    });
    const claims = nonDepartmentClaim
      ? [...departmentClaims, nonDepartmentClaim]
      : departmentClaims;
    if (!replaying && enacted && !enforcement) {
      const observedClaims = buildResetAuthorityClaims(
        roster,
        reserve,
        turn,
        plannedDemand,
        supplyByAccount
      );
      const observedReduction = departmentClaims.reduce(
        (sum, claim, index) => sum + claim.amount - observedClaims[index]!.amount,
        0
      );
      logger.info("treasury-cash", "Annual appropriation observation", {
        worldId,
        countryId: country,
        turn,
        fiscalYear: enacted.fiscalYear,
        observedReduction,
      });
    }
    const flow = (values: Record<string, number> | undefined): number => {
      if (!values) throw new Error("V2 cash needs actual bond flow capture");
      return values[country] ?? 0;
    };
    const bondCashProceeds = flow(bondFlows.sovereignCashProceedsByCountry);
    const bondMaturityCash = flow(bondFlows.sovereignMaturityCashPaidByCountry);
    const bondCouponCash = flow(bondFlows.sovereignCouponPaidByCountry);
    // When treasury/bond turns already settled cash onto resetNationalTreasuries,
    // replaying those cash flows here would double-count them onto cash.
    const bondCashAlreadySettled =
      (bondFlows.sovereignResetTreasuryCashSettledByCountry?.[country] ?? 0) > 0 ||
      (input.treasuryCashLedgerEnabled === true &&
        bondFlows.sovereignServiceAlreadyFunded === true);
    const faceFlows = reconcileSovereignDebtFaceFlows({
      openingDebt: opening.debt,
      closingDebt: budget.debt.principal,
      issuedFace: flow(bondFlows.sovereignDebtFaceIssuedByCountry),
    });
    const plan =
      opening.settledThroughTurn === turn
        ? { next: opening, externallyFundedBondCash: 0 }
        : planResetCashTurn({
            treasury: { ...opening, debtCeiling: budget.debt.ceiling },
            turn,
            claims,
            flows: {
              revenue: includedAuthorityPerTurn(Math.round(budget.revenue.total), turn),
              annualInterestRate: 0,
              periodsPerYear: 48,
              bondProceeds: bondCashAlreadySettled ? 0 : bondCashProceeds,
              bondFaceIssued: faceFlows.issuedFace,
              bondMaturityCashPaid: bondCashAlreadySettled ? 0 : bondMaturityCash,
              bondFaceRetired: faceFlows.retiredFace,
              bondCouponCashPaid: bondCashAlreadySettled ? 0 : bondCouponCash,
              bondServiceAlreadyFunded:
                !bondCashAlreadySettled && bondFlows.sovereignServiceAlreadyFunded === true,
            },
          });
    const { next, externallyFundedBondCash } = plan;
    if (
      !replaying &&
      !usesAnnualBudgetAuthority &&
      ((enforcement && start !== null) || opening.lastSupplyByAccount)
    ) {
      next.lastSupplyByAccount = Object.fromEntries(supplyByAccount);
    }
    if (!replaying && (effectiveDemand?.size || opening.lastAppropriatedDemandByAccount)) {
      next.lastAppropriatedDemandByAccount = Object.fromEntries(effectiveDemand ?? []);
    }
    if (externallyFundedBondCash > 0) {
      logger.warn("treasury-cash", "funded bond reconciliation gap", {
        worldId,
        countryId: country,
        turn,
        amountLocal: externallyFundedBondCash,
        openingCash: opening.cash,
        bondProceeds: flow(bondFlows.sovereignCashProceedsByCountry),
        maturityCashPaid: flow(bondFlows.sovereignMaturityCashPaidByCountry),
        couponCashPaid: flow(bondFlows.sovereignCouponPaidByCountry),
      });
    }
    if (!next.lastPaidByClaim) throw new Error("V2 cash replay is missing its payment receipt");
    const deliveries = roster
      .filter((account) => !account.externallySettled)
      .map((account) => {
        if (account._id !== `${country}:${account.departmentId}`)
          throw new Error("Invalid account identity");
        const authorityPaid = next.lastPaidByClaim![account._id];
        if (authorityPaid === undefined) throw new Error("V2 cash receipt omitted a department");
        const fundingControls = Object.fromEntries(
          Object.keys(account.familyAnnualDemand).map((familyId) => [
            familyId,
            activeDepartmentProgramFundingControl(account, familyId, currentPrograms),
          ])
        );
        const activeFamilyIds = activeDepartmentProgramFamilyIds(account, currentPrograms);
        const result = settleLiveDepartmentTurn({
          account,
          turn,
          authorityPaid,
          capacityPercent: ministryCapacity(country, account.controllingSeatId),
          fundingControls,
          appropriatedDemand: effectiveDemand?.get(account._id),
          activeFamilyIds,
          supplyByFamily: supplyByAccount.get(account._id),
          receiptedAuthority:
            replaying && account.accruedThroughTurn === turn - 1
              ? authorityPaid +
                (next.claimArrears?.[account._id] ?? 0) -
                (account.unpaidAuthority ?? 0)
              : undefined,
        });
        if ((result.next.unpaidAuthority ?? 0) !== next.claimArrears?.[account._id])
          throw new Error("Department unpaid authority does not reconcile to treasury");
        return { account, result };
      });
    return { opening, next, deliveries };
  };
  // Each country's books are independent. Bad Cabinet or treasury data in one
  // country holds back only that country, so it cannot freeze every other v2
  // treasury and department. Held countries keep their receipts untouched and
  // the step still fails below, naming them, after the healthy ones settle.
  const planned: ReturnType<typeof planCountry>[] = [];
  const held: { country: string; reason: string }[] = [];
  for (const country of countries) {
    try {
      planned.push(planCountry(country));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const replay = replayFailures.get(country);
      held.push({
        country,
        reason:
          replay && !reason.includes(replay)
            ? `${reason}; missed-turn recovery failed with: ${replay}`
            : reason,
      });
    }
  }
  // Freeze cash payments first. If account persistence fails part way through,
  // the next attempt consumes the same receipt, not a new revenue or bond flow.
  const advancing = planned.filter(({ opening }) => opening.settledThroughTurn !== turn);
  if (advancing.length) {
    const write = await treasuryCollection.bulkWrite(
      advancing.map(({ opening, next }) => ({
        updateOne: {
          // Do not overwrite a transfer or its retry metadata after planning.
          filter: { _id: opening._id, worldId, settledThroughTurn: turn - 1, cash: opening.cash },
          update: {
            $set: {
              settledThroughTurn: next.settledThroughTurn,
              cash: next.cash,
              debt: next.debt,
              debtCeiling: next.debtCeiling,
              emergencyAdvance: next.emergencyAdvance,
              arrears: next.arrears,
              lastPaid: next.lastPaid,
              lastSettlement: next.lastSettlement,
              lastPaidByClaim: next.lastPaidByClaim,
              claimArrears: next.claimArrears,
              lastEmergencyAdvanceDrawn: next.lastEmergencyAdvanceDrawn,
              lastAppropriationFinancing: next.lastAppropriationFinancing,
              ...(next.lastSupplyByAccount
                ? { lastSupplyByAccount: next.lastSupplyByAccount }
                : {}),
              ...(next.lastAppropriatedDemandByAccount
                ? { lastAppropriatedDemandByAccount: next.lastAppropriatedDemandByAccount }
                : {}),
              ...(next.fiscalCrisis ? { fiscalCrisis: next.fiscalCrisis } : {}),
            },
            ...(next.fiscalCrisis ? {} : { $unset: { fiscalCrisis: "" } }),
          },
        },
      })),
      { ordered: true }
    );
    if (write.matchedCount !== advancing.length)
      throw new Error("V2 treasury lost its compare-and-swap");
  }
  const deliveries = planned.flatMap((plan) => plan.deliveries);
  const pending = deliveries.filter(({ account }) => account.accruedThroughTurn !== turn);
  if (pending.length) {
    const write = await accountCollection.bulkWrite(
      pending.map(({ account, result }) => ({
        updateOne: {
          filter: {
            _id: account._id,
            worldId,
            accruedThroughTurn: turn - 1,
            programAllocationPercents: account.programAllocationPercents,
          },
          update: {
            $set: {
              accruedThroughTurn: turn,
              lastAuthorityPaid: result.next.lastAuthorityPaid,
              unpaidAuthority: result.next.unpaidAuthority,
              balance: result.next.balance,
              encumbered: result.next.encumbered,
              arrears: result.next.arrears,
              lastProgramDelivery: result.next.lastProgramDelivery,
            },
          },
        },
      })),
      { ordered: true }
    );
    if (write.matchedCount !== pending.length)
      throw new Error("V2 delivery lost its compare-and-swap");
  }
  await emitCashWitnesses(db, gameState, turn, worldId, advancing);
  if (held.length) {
    // A single-country pass is a missed-turn replay: report the fault itself.
    // The aggregate wrapper only names countries, which is noise for one.
    if (countries.length === 1) throw new Error(held[0]!.reason);
    throw new Error(
      `V2 cash settlement held ${held.map(({ country }) => country).join(", ")} ` +
        `(${planned.length} of ${countries.length} settled): ` +
        held.map(({ country, reason }) => `${country}: ${reason}`).join("; ")
    );
  }
  return {
    countries: countries.length,
    accounts: deliveries.length,
    advanced: pending.length,
    replayed: deliveries.length - pending.length,
  };
}

/**
 * Shadow ledger entries for the cash moved this turn. They only observe money, so
 * no fault here may stop the cash or department writes.
 */
async function emitCashWitnesses(
  db: Db,
  gameState: GameState,
  turn: number,
  worldId: string,
  advancing: readonly {
    opening: ResetNationalTreasurySnapshot;
    next: ResetNationalTreasurySnapshot;
  }[]
): Promise<void> {
  try {
    const deltas = advancing
      .map(({ opening, next }) => ({
        country: opening.countryId,
        currency: snapshotTreasuryCurrency({ countryId: opening.countryId }),
        delta: next.cash - opening.cash,
      }))
      .filter((row) => Number.isFinite(row.delta) && row.delta !== 0);
    if (!deltas.length) return;
    const configDoc = await gameConfigCollection(db).findOne(
      {},
      { projection: { ledgerShadow: 1 } }
    );
    if (configDoc?.ledgerShadow !== true) return;
    const rateDocs = await exchangeRatesCollection(db)
      .find({}, { projection: { _id: 1, currencyCode: 1, rate: 1 } })
      .toArray();
    const preset = gameState.preset ?? DEFAULT_SEED_PRESET;
    // Rate rows are keyed by country, so index them by the currency they quote.
    const rateByCurrency = new Map<string, number>(
      rateDocs.map((doc) => [
        typeof doc.currencyCode === "string" ? doc.currencyCode : String(doc._id),
        doc.rate,
      ])
    );
    const ledgerDocs = deltas.flatMap(({ country, currency, delta }) => {
      const rate = treasuryAnchorValuation({
        countryId: country,
        currencyCode: currency,
        preset,
        observedRate: rateByCurrency.get(currency),
      }).anchorRate;
      const legs = fundedTreasuryPaymentLegs({
        country,
        currency,
        amount: Math.abs(delta),
        rate,
        signedPositionOwned: true,
        incoming: delta > 0,
        reason: "reset_treasury_cash_turn",
      });
      if (legs.length === 0) return [];
      return [
        {
          _id: new ObjectId(
            createHash("sha256")
              .update(`reset-treasury-cash-turn:${worldId}:${country}:${turn}`)
              .digest("hex")
              .slice(0, 24)
          ),
          turn,
          createdAt: new Date(),
          txType: "gov_fiscal_accrual" as const,
          emitSite: "resetFinance/settleCashTurn",
          balanced: true,
          legs,
        },
      ];
    });
    if (!ledgerDocs.length) return;
    await ledgerEntriesCollection(db).insertMany(ledgerDocs, { ordered: false });
  } catch (error) {
    const code = (error as { code?: number })?.code;
    const writeErrors = (error as { writeErrors?: Array<{ code?: number }> })?.writeErrors;
    if (code === 11000 || (writeErrors?.length && writeErrors.every((e) => e.code === 11000)))
      return;
    logger.warn("treasury-cash", "Cash ledger entries skipped", {
      worldId,
      turn,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
