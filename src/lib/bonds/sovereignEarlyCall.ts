import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget } from "@/lib/db/types/budget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { sovereignDebtTerms } from "./sovereignPrincipal";
import { selectEarlyCallSovereignBonds } from "./rules/sovereignEarlyCall";

interface ResetTreasuryCashLookup {
  cashLocal: number;
}

type EarlyCallBudgetDoc = Pick<
  FederalBudget,
  | "_id"
  | "countryId"
  | "gdp"
  | "gdpSmoothed"
  | "revenue"
  | "spending"
  | "debt"
  | "treasuryBalance"
  | "treasuryCashLocal"
  | "bankSovereignClaims"
  | "investorConfidence"
  | "imfSovereignBailoutActive"
  | "sovereignRiskAnchor"
  | "economicFactors"
>;

type EarlyCallBondDoc = Pick<
  Bond,
  | "_id"
  | "countryId"
  | "totalIssued"
  | "couponRate"
  | "issuedAtTurn"
  | "maturityTurn"
  | "matured"
  | "defaulted"
  | "sovereignMaturityClaim"
  | "restructureHaircutPercent"
>;

export interface SovereignEarlyCallResult {
  calledCount: number;
  calledBondIds: string[];
}

/**
 * Advance the maturity turn of seasoned high-coupon sovereign bonds when a
 * treasury holds excess free cash. Runs before bondTurn loads due maturities
 * so the existing guarded maturity settlement pipeline pays holders at par.
 */
export async function callExcessCashSovereignBonds(
  db: Db,
  turn: number,
  resetTreasuryTargets: ReadonlyMap<string, ResetTreasuryCashLookup>
): Promise<SovereignEarlyCallResult> {
  const [budgets, sovereignBonds] = await Promise.all([
    federalBudgetCollection<EarlyCallBudgetDoc>(db)
      .find(
        { countryId: { $exists: true } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            gdp: 1,
            gdpSmoothed: 1,
            revenue: 1,
            spending: 1,
            debt: 1,
            treasuryBalance: 1,
            treasuryCashLocal: 1,
            bankSovereignClaims: 1,
            investorConfidence: 1,
            imfSovereignBailoutActive: 1,
            sovereignRiskAnchor: 1,
            economicFactors: 1,
          },
        }
      )
      .toArray(),
    bondsCollection<EarlyCallBondDoc>(db)
      .find(
        { issuerType: "sovereign", matured: false, defaulted: false },
        {
          projection: {
            _id: 1,
            countryId: 1,
            totalIssued: 1,
            couponRate: 1,
            issuedAtTurn: 1,
            maturityTurn: 1,
            matured: 1,
            defaulted: 1,
            sovereignMaturityClaim: 1,
            restructureHaircutPercent: 1,
          },
        }
      )
      .toArray(),
  ]);

  const dueFaceByCountry = new Map<string, number>();
  const futureBondsByCountry = new Map<string, EarlyCallBondDoc[]>();
  const bondById = new Map<string, EarlyCallBondDoc>();
  for (const bond of sovereignBonds) {
    if (!bond.countryId) continue;
    const id = bond._id.toHexString();
    bondById.set(id, bond);
    if (bond.maturityTurn <= turn) {
      const face = Number.isFinite(bond.totalIssued) && bond.totalIssued > 0 ? bond.totalIssued : 0;
      dueFaceByCountry.set(bond.countryId, (dueFaceByCountry.get(bond.countryId) ?? 0) + face);
      continue;
    }
    const list = futureBondsByCountry.get(bond.countryId) ?? [];
    list.push(bond);
    futureBondsByCountry.set(bond.countryId, list);
  }

  const chosenIds: string[] = [];
  for (const budget of budgets) {
    const countryId = String(budget.countryId ?? budget._id);
    const candidates = futureBondsByCountry.get(countryId);
    if (!candidates || candidates.length === 0) continue;
    const resetTarget = resetTreasuryTargets.get(countryId);
    const availableCashLocal = resetTarget ? resetTarget.cashLocal : budget.treasuryCashLocal;
    const terms = sovereignDebtTerms(Math.max(0, budget.debt?.principal ?? 0), {
      gdp: budget.gdp ?? 0,
      gdpSmoothed: budget.gdpSmoothed,
      treasuryBalance: budget.treasuryBalance,
      treasuryCashLedgerEnabled: true,
      usesResetTreasury: resetTarget !== undefined,
      investorConfidence: budget.investorConfidence,
      imfBailoutActive: budget.imfSovereignBailoutActive,
      sovereignRiskAnchor: budget.sovereignRiskAnchor,
      inflationRate: budget.economicFactors?.inflationRate,
    });
    const picked = selectEarlyCallSovereignBonds({
      turn,
      availableCashLocal,
      bankSovereignClaims: budget.bankSovereignClaims,
      dueMaturityCashLocal: dueFaceByCountry.get(countryId) ?? 0,
      annualGdpLocal:
        budget.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : (budget.gdp ?? 0),
      marginalCouponRate: terms.interestRate,
      imfBailoutActive: budget.imfSovereignBailoutActive,
      revenue: budget.revenue,
      spending: budget.spending,
      candidates: candidates.map((bond) => ({
        id: bond._id.toHexString(),
        totalIssued: bond.totalIssued,
        couponRate: bond.couponRate,
        issuedAtTurn: bond.issuedAtTurn,
        maturityTurn: bond.maturityTurn,
        matured: bond.matured,
        defaulted: bond.defaulted,
        hasMaturityClaim: bond.sovereignMaturityClaim !== undefined,
        restructureHaircutPercent: bond.restructureHaircutPercent,
      })),
    });
    chosenIds.push(...picked);
  }

  if (chosenIds.length === 0) return { calledCount: 0, calledBondIds: [] };

  const ops = chosenIds.map((id) => {
    const bond = bondById.get(id)!;
    return {
      updateOne: {
        filter: {
          _id: new ObjectId(id),
          issuerType: "sovereign" as const,
          countryId: bond.countryId,
          maturityTurn: bond.maturityTurn,
          matured: false,
          defaulted: false,
          sovereignMaturityClaim: { $exists: false },
          $or: [
            { restructureHaircutPercent: { $exists: false } },
            { restructureHaircutPercent: null },
            { restructureHaircutPercent: 0 },
          ],
        },
        update: {
          $set: {
            maturityTurn: turn,
            originalMaturityTurn: bond.maturityTurn,
            earlyCalledAtTurn: turn,
          },
        },
      },
    };
  });

  const writeResult = await bondsCollection(db).bulkWrite(ops, { ordered: false });
  return {
    calledCount: writeResult.modifiedCount ?? chosenIds.length,
    calledBondIds: chosenIds,
  };
}
