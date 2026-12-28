import type { nationalServiceFunding } from "@/lib/appropriations/rules/programFunding";
import type { TreasurySettlementReceipt } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { DefenseFundingPosition } from "@/lib/publicFinance/queries/defenseFunding";
import type { OrganizationContributionPosition } from "@/lib/publicFinance/queries/organizationContributions";
import type { FederalBudgetPosition } from "@/lib/internationalOrganizations/europeanIntegration/federalBudgetService";
import type { FederalBudget, EnactedLaw } from "@/lib/db/types/budget";
import type {
  FyHistoryPoint,
  SovereignProjection,
} from "@/lib/publicFinance/queries/federalBudgetDetail";

export interface SnapshotLaw {
  title: string;
  budgetCategory: string;
  costModel: string;
  enactedYear: number;
}

export type DisplayEnactedLaw = EnactedLaw & { annualCost?: number };

import type { SovereignMaturityLadder } from "@/lib/budget/rules/maturityLadder";

export interface BudgetData {
  budget: FederalBudget;
  /** Era-dollar rate for this country and world preset, resolved by the server. */
  usdExchangeRate?: number;
  primeRate: number;
  turnsUntilFY: number;
  stateGrantBreakdown: { stateId: string; stateName: string; federalGrants: number }[];
  enactedLaws: DisplayEnactedLaw[] | SnapshotLaw[];
  grantLabel: string;
  grantRecipientLabel: string;
  isSnapshot?: boolean;
  snapshotFiscalYear?: number;
  availableFiscalYears?: number[];
  /** Signed per-turn State-enterprise net (local currency; +revenue / −expenditure; live budget only). */
  stateEnterpriseNet?: number;
  /** State share of national corporate revenue, from 0 to 100. */
  stateOwnershipConcentration?: number;
  /** Signed national treasury balance (local currency); negative = national debt. */
  treasuryReserve?: number;
  lastSettlement?: TreasurySettlementReceipt;
  serviceFunding?: ReturnType<typeof nationalServiceFunding>;
  /** Defence funding position (live budget only; null when the country fields no force). */
  defenseFunding?: DefenseFundingPosition | null;
  /** Recurring organization dues or tribute debited directly from the treasury per turn. */
  organizationContributions?: OrganizationContributionPosition | null;
  /** Net per-turn share of a federal union's common budget; negative pays in. */
  federalUnionBudget?: FederalBudgetPosition | null;
  /** Live national GDP in base currency units, summed from every region this
   *  turn. `budget.gdp` is the fiscal-close snapshot and lags this. */
  liveGdpUnits?: number;
  /** FY trend series (stat-strip compare + debt sparkline). */
  fyHistory?: FyHistoryPoint[];
  /** Live sovereign-default signals (Sovereign Health panel). */
  sovereign?: SovereignProjection;
  /** Outstanding sovereign face by fiscal year of maturity (live only). */
  maturityLadder?: SovereignMaturityLadder;
  /** True when the viewer is the seated finance minister (Minister lens gate). */
  isFinanceMinister?: boolean;
  /** Calendar year for planned-economy regime banding. */
  currentYear?: number | null;
  /** GameConfig.commandEconomyEnabled. */
  commandEconomyEnabled?: boolean;
  /** Live opt-in funded-cash view; legacy signed position stays separate. */
  treasuryCashLedgerEnabled?: boolean;
}

export const REVENUE_TO_TAX_BASE: Record<string, string> = {
  incomeTax: "taxableIncome",
  domesticCorporateTax: "domesticCorporateProfits",
  foreignCorporateTax: "foreignCorporateProfits",
  payrollTax: "wagesAndSalaries",
  tariffs: "importValue",
  salesTax: "taxableSales",
};

export function humanizeKey(key: string) {
  return key.replace(/([A-Z])/g, " $1").replace(/^./, (char) => char.toUpperCase());
}

export function getNumericField(record: unknown, key: string): number | undefined {
  if (!record || typeof record !== "object") return undefined;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
}
