import type { Db } from "mongodb";
import type { Bond, BondMaturityTurns } from "@/lib/db/types/bond";
import type { FederalBudget } from "@/lib/db/types/budget";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { calculateSovereignCouponRate } from "@/lib/bonds/rules/sovereignCreditSpread";
import { sovereignDebtTerms } from "@/lib/bonds/sovereignPrincipal";
import { loadDemocraticHealth } from "@/lib/governanceStyle/loadDemocraticHealth";
import { democraticHealthSovereignSpread } from "@/lib/governanceStyle/rules/democraticConsequences";
import { democraticSpreadSnapshot } from "./sovereignPricingSnapshot";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

/**
 * Term premium (pp over prime rate) added to sovereign bond coupon for longer-dated paper.
 */
export const SOVEREIGN_BOND_TERM_PREMIUMS: Partial<Record<BondMaturityTurns, number>> = {
  48: 0,
  96: 0.25,
  240: 0.75,
  480: 1.25,
  1440: 1.75,
};

export function loadSovereignSpreadGameState(db: Db) {
  return gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preset: 1, presidentialTenureByCountry: 1 } }
  );
}

export async function loadDemocraticSovereignSpread(
  db: Db,
  countryId: CountryId,
  sharedState?: Awaited<ReturnType<typeof loadSovereignSpreadGameState>>
): Promise<number> {
  return democraticSpreadSnapshot(db, countryId, async () => {
    const gameState =
      sharedState === undefined ? await loadSovereignSpreadGameState(db) : sharedState;
    const health = await loadDemocraticHealth(db, countryId, gameState);
    return health == null ? 0 : democraticHealthSovereignSpread(health);
  });
}

export function getSovereignCouponRate(
  primeRate: number,
  maturityTurns: BondMaturityTurns,
  credibilitySpreadPp = 0,
  issuerRiskSpreadPp = 0,
  lawSpreadPp = 0
): number {
  const termPremium = SOVEREIGN_BOND_TERM_PREMIUMS[maturityTurns] ?? 0;
  return calculateSovereignCouponRate({
    primeRate,
    termPremiumPp: termPremium,
    credibilitySpreadPp,
    issuerRiskSpreadPp,
    lawSpreadPp,
  });
}

export function isSovereignBond(bond: Pick<Bond, "issuerType">): boolean {
  return bond.issuerType === "sovereign";
}

export function isCorporateBond(bond: Pick<Bond, "issuerType">): boolean {
  return !isSovereignBond(bond);
}

export function getBondCountryId(bond: Pick<Bond, "issuerType" | "countryId">): CountryId {
  if (isSovereignBond(bond) && bond.countryId) {
    return bond.countryId;
  }
  return COUNTRY_CONFIGS.US.id;
}

export function getSovereignIssuerName(countryId: CountryId): string {
  return COUNTRY_CONFIGS[countryId].name;
}

export function getBondIssuerDisplayName(
  bond: Pick<Bond, "issuerType" | "issuerName" | "countryId">,
  fallbackName?: string
): string {
  if (isSovereignBond(bond)) {
    if (bond.issuerName) return bond.issuerName;
    if (bond.countryId) return getSovereignIssuerName(bond.countryId);
  }
  return fallbackName ?? bond.issuerName ?? "Unknown Issuer";
}

export function applySovereignDebtAdjustment(
  budget: FederalBudget,
  principalDelta: number,
  annualInterestDelta: number,
  turn?: number,
  treasuryCashLedgerEnabled = false
): Pick<FederalBudget, "debt" | "spending" | "surplus" | "debtToGdpRatio" | "creditRating"> {
  const newPrincipal = Math.max(0, budget.debt.principal + principalDelta);
  const newDebtInterest = Math.max(0, budget.spending.debtInterest + annualInterestDelta);
  const newSpendingTotal = Math.max(0, budget.spending.total + annualInterestDelta);
  const newSurplus = budget.revenue.total - newSpendingTotal;
  const { debtToGdpRatio, creditRating, interestRate } = sovereignDebtTerms(
    newPrincipal,
    {
      gdp: budget.gdp,
      gdpSmoothed: budget.gdpSmoothed,
      treasuryBalance: budget.treasuryBalance,
      treasuryCashLedgerEnabled,
      investorConfidence: budget.investorConfidence,
      imfBailoutActive: budget.imfSovereignBailoutActive,
      sovereignRiskAnchor: budget.sovereignRiskAnchor,
      sovereignCrisisState: budget.sovereignCrisisState,
      crisisChoice: budget.crisisChoice,
      lastDefaultTurn: budget.lastDefaultTurn,
      sovereignSpreadBps: budget.lawLevers?.sovereignSpreadBps,
    },
    turn
  );

  return {
    debt: {
      ...budget.debt,
      principal: newPrincipal,
      interestRate,
    },
    spending: {
      ...budget.spending,
      debtInterest: newDebtInterest,
      total: newSpendingTotal,
    },
    surplus: newSurplus,
    debtToGdpRatio,
    creditRating,
  };
}

const DEBT_TERMS_PROJECTION = {
  debt: 1,
  "spending.debtInterest": 1,
  "spending.total": 1,
  "revenue.total": 1,
  gdp: 1,
  gdpSmoothed: 1,
  sovereignRiskAnchor: 1,
  imfSovereignBailoutActive: 1,
  investorConfidence: 1,
  sovereignCrisisState: 1,
  crisisChoice: 1,
  lastDefaultTurn: 1,
  lawLevers: 1,
} as const;

function debtTermsUpdate(budget: FederalBudget, turn: number, treasuryCashLedgerEnabled = false) {
  const terms = applySovereignDebtAdjustment(budget, 0, 0, turn, treasuryCashLedgerEnabled);
  return {
    $set: {
      "debt.interestRate": terms.debt.interestRate,
      debtToGdpRatio: terms.debtToGdpRatio,
      creditRating: terms.creditRating,
    },
  };
}

export async function refreshSovereignDebtTerms(
  db: Db,
  budgetId: FederalBudget["_id"],
  turn: number
): Promise<void> {
  const budgets = federalBudgetCollection(db);
  const [refreshed, config] = await Promise.all([
    budgets.findOne({ _id: budgetId }, { projection: DEBT_TERMS_PROJECTION }),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
  ]);
  const funded = config?.treasuryCashLedgerEnabled === true;
  if (refreshed)
    await budgets.updateOne({ _id: budgetId }, debtTermsUpdate(refreshed, turn, funded));
}

export async function refreshSovereignDebtTermsBatch(
  db: Db,
  ids: FederalBudget["_id"][],
  turn: number
) {
  if (ids.length === 0) return;
  if (ids.length === 1) return refreshSovereignDebtTerms(db, ids[0]!, turn);
  const budgets = federalBudgetCollection(db);
  const [rows, config] = await Promise.all([
    budgets.find({ _id: { $in: ids } }, { projection: DEBT_TERMS_PROJECTION }).toArray(),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
  ]);
  const funded = config?.treasuryCashLedgerEnabled === true;
  if (rows.length)
    await budgets.bulkWrite(
      rows.map((row) => ({
        updateOne: { filter: { _id: row._id }, update: debtTermsUpdate(row, turn, funded) },
      })),
      { ordered: false }
    );
}
