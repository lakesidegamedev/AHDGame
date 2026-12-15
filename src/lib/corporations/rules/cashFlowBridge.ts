/**
 * Pure classification and reconciliation model for the Cash Flow tab.
 *
 * Groups last-turn cash movements into Operating, Investing, and Financing
 * activities and computes the post-close delta to live cash so every row on
 * screen reconciles to opening cash, closing cash, and current cash.
 */
import type { CashFlowLine, LastTurnReconciliation } from "./lastTurnReconciliation";

export type CashFlowCategory = "operating" | "investing" | "financing";

const INVESTING_KEYS = new Set<string>([
  "construction",
  "construction_fx_fee",
  "founding",
  "sector_purchase",
  "sector_sale",
  "tech",
  "retool",
  "prospecting",
  "investments",
]);

const FINANCING_KEYS = new Set<string>([
  "capital",
  "escrow",
  "share_issue",
  "bond_issue",
  "bank_loan_proceeds",
  "bank_loan_repay",
  "bond_repay",
  "dissolution",
]);

export function classifyCashFlowLine(key: string): CashFlowCategory {
  if (INVESTING_KEYS.has(key)) return "investing";
  if (FINANCING_KEYS.has(key)) return "financing";
  return "operating";
}

export interface CashFlowBridgeView {
  turn: number;
  openingCash: number | null;
  closingCash: number;
  /** Recorded net change across the turn (closing - opening when opening is known). */
  netTurnChange: number | null;
  /** Live cash after later mid-turn movements, when it differs from closingCash. */
  liveCashNow: number | null;
  /** liveCashNow - closingCash when liveCashNow is present. */
  sinceCloseDelta: number | null;
  operatingLines: CashFlowLine[];
  investingLines: CashFlowLine[];
  financingLines: CashFlowLine[];
  unitemised: { label: string; amount: number; note: string; incomplete: boolean } | null;
  operatingTotal: number;
  investingTotal: number;
  financingTotal: number;
  /** Sum of operating + investing + financing + unitemised (rounded lines). */
  summedFlows: number;
}

const r = (n: number) => Math.round(n);

export function buildCashFlowBridge(data: LastTurnReconciliation): CashFlowBridgeView {
  const { cash } = data;
  const operatingLines: CashFlowLine[] = [
    { key: "retained", label: "Retained income", amount: r(cash.retained) },
  ];
  const investingLines: CashFlowLine[] = [];
  const financingLines: CashFlowLine[] = [];

  for (const line of cash.lines) {
    const amount = r(line.amount);
    if (amount === 0) continue;
    const entry: CashFlowLine = { key: line.key, label: line.label, amount };
    const category = classifyCashFlowLine(line.key);
    if (category === "investing") investingLines.push(entry);
    else if (category === "financing") financingLines.push(entry);
    else operatingLines.push(entry);
  }

  const evidenceIncomplete =
    cash.evidence != null &&
    (cash.evidence.boundary !== "recorded" || cash.evidence.unconvertedMovements > 0);
  const unitemisedRounded = cash.unitemised != null ? r(cash.unitemised) : 0;
  const unitemised =
    cash.unitemised != null && unitemisedRounded !== 0
      ? {
          label: evidenceIncomplete
            ? "Cash change not reconciled by this view"
            : cash.unitemisedLabel,
          amount: unitemisedRounded,
          note: evidenceIncomplete
            ? "Difference remaining after the recorded earnings and cash movements shown here. Inventory, accruals or incomplete evidence can also cause a difference."
            : cash.unitemisedNote,
          incomplete: evidenceIncomplete,
        }
      : null;

  const sum = (items: readonly CashFlowLine[]) => items.reduce((acc, item) => acc + item.amount, 0);
  const operatingTotal = sum(operatingLines);
  const investingTotal = sum(investingLines);
  const financingTotal = sum(financingLines);
  const summedFlows = operatingTotal + investingTotal + financingTotal + (unitemised?.amount ?? 0);

  const openingCash = cash.before != null ? r(cash.before) : null;
  const closingCash = r(cash.after);
  const netTurnChange =
    cash.change != null ? r(cash.change) : openingCash != null ? closingCash - openingCash : null;
  const liveCashNow = cash.now != null ? r(cash.now) : null;
  const sinceCloseDelta = liveCashNow != null ? liveCashNow - closingCash : null;

  return {
    turn: data.turn,
    openingCash,
    closingCash,
    netTurnChange,
    liveCashNow,
    sinceCloseDelta,
    operatingLines,
    investingLines,
    financingLines,
    unitemised,
    operatingTotal,
    investingTotal,
    financingTotal,
    summedFlows,
  };
}
