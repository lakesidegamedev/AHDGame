import { ObjectId, type Db } from "mongodb";
import { emitTx } from "@/lib/financialTxLog/emit";
import { withSessionDb } from "@/lib/db/sessionDb";
import { BOND_UNIT_FACE_VALUE, type Bond, type BondMaturityTurns } from "@/lib/db/types/bond";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getBankId } from "@/lib/centralBank/helpers";
import { sovereignCredibilitySpread } from "@/lib/centralBank/marketEffects";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { currentSovereignCreditRating } from "@/lib/budget/rules/sovereignRate";
import { sovereignCreditSpreadPp } from "@/lib/bonds/rules/sovereignCreditSpread";
import {
  sumOutstandingSovereignPrincipal,
  sovereignDebtTerms,
} from "@/lib/bonds/sovereignPrincipal";
import {
  findPrimaryNationalCorporation,
  getNationalBudgetId,
  getSovereignCouponRate,
  getSovereignIssuerName,
  loadDemocraticSovereignSpread,
  SOVEREIGN_RECONCILE_DISTRIBUTION,
} from "./sovereign";

export interface SovereignReconcileTranche {
  maturityTurns: BondMaturityTurns;
  issueAmount: number;
  couponRate: number;
  bondId: ObjectId;
  annualCouponCost: number;
}

export interface SovereignReconcileResult {
  countryId: CountryId;
  /** Debt principal already covered by active sovereign bonds before this run. */
  coveredByExistingBonds: number;
  /** Gap between budget debt.principal and bond coverage (what was available to issue). */
  gap: number;
  /** Tranches issued across staggered maturities. Empty if gap was zero. */
  tranches: SovereignReconcileTranche[];
  totalIssued: number;
  /** Increase in annual coupon service added to spending.debtInterest. */
  budgetInterestDelta: number;
  newPrincipal: number;
  newDebtInterest: number;
  newSurplus: number;
  newDebtToGdpRatio: number;
  newCreditRating: string;
}

/**
 * Converts unrepresented sovereign debt principal into tradeable bond series,
 * spread across staggered maturities with term-premium yields.
 *
 * The gap = budget.debt.principal minus the haircut-adjusted outstanding
 * sovereign stock (see sovereignPrincipal.ts). Each tranche in `distribution`
 * receives its share of the gap at getSovereignCouponRate(primeRate, maturity).
 *
 * Budget impact: new tranches add annual coupon service, so spending.debtInterest
 * rises by the new coupons. debt.principal is RE-POINTED at the canonical
 * post-write ledger (existing outstanding plus face just issued), never
 * incremented by the gap, since the gap was already inside stored principal.
 * debtToGdpRatio / creditRating are refreshed off the re-pointed stock.
 *
 * Issuance, coupon expense and receipts commit together. Concurrent attempts
 * conflict on the budget so a retry observes the winning bond ledger.
 */
export async function reconcileSovereignDebt(
  db: Db,
  params: {
    countryId: CountryId;
    turn: number;
    now: Date;
    distribution?: Partial<Record<BondMaturityTurns, number>>;
  }
): Promise<SovereignReconcileResult | null> {
  return withSessionDb(db, async (db) => {
    const { countryId, turn, now } = params;
    const distribution = params.distribution ?? SOVEREIGN_RECONCILE_DISTRIBUTION;

    const budgetId = getNationalBudgetId(countryId);
    const [budget, centralBank, countryCorporation, democraticSpreadPp] = await Promise.all([
      federalBudgetCollection(db).findOne({ _id: budgetId }),
      centralBanksCollection(db).findOne(
        { _id: getBankId(countryId) },
        {
          projection: {
            primeRate: 1,
            chairInfamy: 1,
            chairMode: 1,
            chairControlsLocked: 1,
            chairCharacterId: 1,
          },
        }
      ),
      findPrimaryNationalCorporation(db, countryId),
      loadDemocraticSovereignSpread(db, countryId),
    ]);
    if (!budget) return null;
    const issueCurrency = resolveCountryCurrencyCode({
      countryId,
      currencyCode: budget.currencyCode,
    });
    if (!issueCurrency)
      throw new Error("Sovereign reconciliation requires an authoritative budget currency");

    const primeRate =
      centralBank?.primeRate ?? getCountryConfig(countryId).centralBank.defaultPrimeRate;
    // B4 credibility spread, same rule as scheduled issuance: no bank, no spread.
    const credibilitySpreadPp = centralBank
      ? sovereignCredibilitySpread(centralBank.chairInfamy ?? 0)
      : 0;

    // Canonical outstanding stock: active non-defaulted face minus any
    // restructure haircuts (a haircut bond contributes its written-down stock).
    const activeBonds = await bondsCollection(db)
      .find({ issuerType: "sovereign", countryId, matured: false, defaulted: false })
      .toArray();
    const coveredByExistingBonds = sumOutstandingSovereignPrincipal(activeBonds);

    const storedPrincipal = Math.max(0, budget.debt.principal ?? 0);
    const rawGap = storedPrincipal - coveredByExistingBonds;
    const gap = Math.floor(Math.max(0, rawGap) / BOND_UNIT_FACE_VALUE) * BOND_UNIT_FACE_VALUE;

    const tranches: SovereignReconcileTranche[] = [];
    let totalIssued = 0;
    let totalInterestDelta = 0;

    if (gap >= BOND_UNIT_FACE_VALUE) {
      const corporationId = countryCorporation?._id ?? new ObjectId();
      const issuerName = countryCorporation?.name ?? getSovereignIssuerName(countryId);
      const currencyCode = resolveCountryCurrencyCode({
        countryId,
        currencyCode: budget.currencyCode,
      });

      for (const [maturityStr, fraction] of Object.entries(distribution)) {
        if (!fraction || fraction <= 0) continue;
        const maturityTurns = Number(maturityStr) as BondMaturityTurns;
        const trancheAmount =
          Math.floor((gap * fraction) / BOND_UNIT_FACE_VALUE) * BOND_UNIT_FACE_VALUE;
        if (trancheAmount < BOND_UNIT_FACE_VALUE) continue;

        const totalUnits = Math.floor(trancheAmount / BOND_UNIT_FACE_VALUE);
        const couponRate = getSovereignCouponRate(
          primeRate,
          maturityTurns,
          credibilitySpreadPp + democraticSpreadPp,
          sovereignCreditSpreadPp(currentSovereignCreditRating(budget, turn))
        );
        const annualCouponCost = (couponRate / 100) * trancheAmount;

        const bondDoc: Omit<Bond, "_id"> = {
          issuerType: "sovereign",
          corporationId,
          countryId,
          issuerName,
          faceValue: BOND_UNIT_FACE_VALUE,
          couponRate,
          maturityTurns,
          issuedAtTurn: turn,
          maturityTurn: turn + maturityTurns,
          marketPrice: 1.0,
          totalIssued: trancheAmount,
          publicFloat: totalUnits,
          holders: [],
          defaulted: false,
          defaultedAtTurn: null,
          matured: false,
          // Sovereign-default audit fields - set null at creation so the
          // sovereignDefaultPhase1Bonds migration doesn't need to backfill them.
          restructureHaircutPercent: null,
          restructureExtendedMaturityTurn: null,
          originalMaturityTurn: null,
          originalTotalIssued: null,
          // Marks this as an admin-reconcile bond so the quarterly scheduler's
          // dedup query never mistakes it for a regular scheduled issuance.
          reconcile: true,
          currencyCode,
          createdAt: now,
          updatedAt: now,
        };

        const insertResult = await bondsCollection<Omit<Bond, "_id">>(db).insertOne(bondDoc);
        tranches.push({
          maturityTurns,
          issueAmount: trancheAmount,
          couponRate,
          bondId: insertResult.insertedId,
          annualCouponCost,
        });
        totalIssued += trancheAmount;
        totalInterestDelta += annualCouponCost;
      }
    }

    // Re-point principal at the post-write ledger. New tranches carry no
    // haircut, so their face adds to the outstanding stock in full. This must
    // NOT be old principal + gap: the gap was already inside the stored
    // principal, and adding it again double-counts the same debt.
    // Interest is a flow, not a stock, so it still rises incrementally by the
    // genuine new coupon service. The write lands whenever the stock moved or
    // drifted, so a crash/retry replay that issued nothing still converges the
    // stored value onto the ledger.
    for (const tranche of tranches) {
      await emitTx(db, {
        type: "gov_bond_issuance",
        turn,
        createdAt: now,
        subjectType: "government",
        countryId,
        subjectName: `${countryId} Government (reconcile)`,
        amount: tranche.issueAmount,
        currencyCode: issueCurrency,
        meta: {
          bondId: tranche.bondId.toString(),
          couponRate: tranche.couponRate,
          maturityTurns: tranche.maturityTurns,
          reconcile: true,
        },
      });
    }
    const postWriteOutstanding = coveredByExistingBonds + totalIssued;
    const newPrincipal = Math.round(postWriteOutstanding);
    const newDebtInterest = Math.max(0, (budget.spending?.debtInterest ?? 0) + totalInterestDelta);
    const newSpendingTotal = Math.max(0, (budget.spending?.total ?? 0) + totalInterestDelta);
    const newSurplus = (budget.revenue?.total ?? 0) - newSpendingTotal;
    const terms = sovereignDebtTerms(
      newPrincipal,
      {
        gdp: budget.gdp ?? 0,
        gdpSmoothed: budget.gdpSmoothed,
        investorConfidence: budget.investorConfidence,
        imfBailoutActive: budget.imfSovereignBailoutActive,
        sovereignRiskAnchor: budget.sovereignRiskAnchor,
        sovereignCrisisState: budget.sovereignCrisisState,
        crisisChoice: budget.crisisChoice,
        lastDefaultTurn: budget.lastDefaultTurn,
      },
      turn
    );
    if (totalIssued > 0 || newPrincipal !== Math.round(storedPrincipal)) {
      await federalBudgetCollection(db).updateOne(
        { _id: budgetId },
        {
          $set: {
            debt: { ...budget.debt, principal: newPrincipal, interestRate: terms.interestRate },
            spending: {
              ...budget.spending,
              debtInterest: newDebtInterest,
              total: newSpendingTotal,
            },
            surplus: newSurplus,
            debtToGdpRatio: terms.debtToGdpRatio,
            creditRating: terms.creditRating,
            updatedAt: now,
          },
        }
      );
    }

    return {
      countryId,
      coveredByExistingBonds,
      gap,
      tranches,
      totalIssued,
      budgetInterestDelta: totalInterestDelta,
      newPrincipal,
      newDebtInterest,
      newSurplus,
      newDebtToGdpRatio: terms.debtToGdpRatio,
      newCreditRating: terms.creditRating,
    };
  });
}
