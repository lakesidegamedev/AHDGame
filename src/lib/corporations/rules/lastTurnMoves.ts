/**
 * Why a company's profit and share price moved between two consecutive recorded
 * turns. Each part comes from the books of those turns, and the remainder is
 * named, so the parts add up to the move.
 */
import type { TurnMove } from "@/lib/approval/rules/approvalMove";
import type { CorporationHistory } from "@/lib/db/types/corporationHistory";
import { COST_CATEGORIES, COST_CATEGORY_LABELS } from "./costBreakdown";
import { realizedNetIncomePerTurn } from "./historyFinancials";

/** What the fundamental share price was made of, per share, in the snapshot's currency. */
export interface SharePriceParts {
  cash: number;
  sites: number;
  holdings: number;
  debt: number;
  earnings: number;
  growth: number;
  /** Added when the rest comes to less than the shares it owns. Absent on older rows. */
  heldShares?: number;
}

export type MoveRow = Pick<
  CorporationHistory,
  | "turn"
  | "currencyCode"
  | "sharePrice"
  | "sharePriceParts"
  | "revenue"
  | "totalCosts"
  | "costBreakdown"
  | "corporateTaxPaid"
  | "income"
  | "dividendPaidPerTurn"
  | "dividendIncomeReceived"
  | "perTurnBondCouponIncome"
  | "perTurnBondDragOnNetIncome"
  | "bondCouponFxFees"
  | "settledBondCouponIncome"
  | "settledBondInterestPaid"
  | "settledBankLoanInterestPaid"
  | "settledImfInterestPaid"
  | "settledImfInterestReceived"
>;

const PRICE_PARTS: readonly { key: keyof SharePriceParts; label: string; detail: string }[] = [
  { key: "cash", label: "Cash on hand", detail: "Cash behind each share." },
  { key: "sites", label: "Value of its sites", detail: "Sites in use and under construction." },
  {
    key: "holdings",
    label: "Investments and technology",
    detail: "Bonds held, bank equity and unlocked technology.",
  },
  { key: "debt", label: "Debt", detail: "Bonds, loans and unpaid bills behind each share." },
  {
    key: "earnings",
    label: "Earnings",
    detail: "Recent profit, valued at current interest rates.",
  },
  { key: "growth", label: "Growth outlook", detail: "How fast its sales have been growing." },
  {
    key: "heldShares",
    label: "Shares it owns",
    detail: "A company is worth at least the shares it owns in others, less its debts.",
  },
];

const comparable = (before: MoveRow, after: MoveRow): boolean =>
  after.turn === before.turn + 1 && after.currencyCode === before.currencyCode;

function move(
  turn: number,
  total: number,
  parts: { label: string; delta: number; detail: string }[],
  remainder: { label: string; detail: string },
  smallest: number
): TurnMove {
  const rest = total - parts.reduce((sum, part) => sum + part.delta, 0);
  return {
    turn,
    total,
    reasons: [...parts, { ...remainder, delta: rest }].filter(
      (part) => Math.abs(part.delta) >= smallest
    ),
  };
}

/** Net income before the company's own dividend, compared with the turn before. */
export function explainProfitMove(before: MoveRow, after: MoveRow): TurnMove | null {
  if (!comparable(before, after)) return null;
  const profit = (row: MoveRow) =>
    realizedNetIncomePerTurn(row) + Math.max(0, row.dividendPaidPerTurn ?? 0);
  const interest = (row: MoveRow) =>
    (row.settledBondInterestPaid ?? row.perTurnBondDragOnNetIncome ?? 0) +
    (row.settledBankLoanInterestPaid ?? 0) +
    (row.settledImfInterestPaid ?? 0);
  const investments = (row: MoveRow) =>
    (row.settledBondCouponIncome ??
      (row.perTurnBondCouponIncome ?? 0) - (row.bondCouponFxFees ?? 0)) +
    (row.settledImfInterestReceived ?? 0) +
    (row.dividendIncomeReceived ?? 0);
  const oldCosts = before.costBreakdown;
  const newCosts = after.costBreakdown;
  const costs =
    oldCosts && newCosts
      ? COST_CATEGORIES.map((category) => ({
          label: COST_CATEGORY_LABELS[category],
          delta: (oldCosts[category] ?? 0) - (newCosts[category] ?? 0),
          detail: "Operating cost.",
        }))
      : [
          {
            label: "Operating costs",
            delta: before.totalCosts - after.totalCosts,
            detail: "Wages, inputs, upkeep and budgets together.",
          },
        ];
  return move(
    after.turn,
    profit(after) - profit(before),
    [
      { label: "Sales", delta: after.revenue - before.revenue, detail: "Revenue this turn." },
      ...costs,
      {
        label: "Tax",
        delta: (before.corporateTaxPaid ?? 0) - (after.corporateTaxPaid ?? 0),
        detail: "Corporate tax paid.",
      },
      {
        label: "Interest paid",
        delta: interest(before) - interest(after),
        detail: "Bonds and loans owed.",
      },
      {
        label: "Investment income",
        delta: investments(after) - investments(before),
        detail: "Coupons, dividends and interest received.",
      },
    ],
    { label: "Other items", detail: "Fees, conversion and rounding not listed above." },
    1
  );
}

export function explainSharePriceMove(before: MoveRow, after: MoveRow): TurnMove | null {
  const from = before.sharePriceParts;
  const to = after.sharePriceParts;
  if (!from || !to || !comparable(before, after)) return null;
  return move(
    after.turn,
    after.sharePrice - before.sharePrice,
    PRICE_PARTS.map(({ key, label, detail }) => ({
      label,
      detail,
      delta: (to[key] ?? 0) - (from[key] ?? 0),
    })),
    {
      label: "Price limits",
      detail: "The price moves at most 35% a turn, so part of a big change arrives later.",
    },
    0.01
  );
}
