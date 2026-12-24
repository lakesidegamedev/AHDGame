import { useCallback, useEffect, useReducer, useRef } from "react";
import type { CorporationDetail } from "../CorporationPageTypes";

/**
 * CEO Office form state: operating budgets, buyback settings and dividends.
 *
 * Each save domain tracks its own saving/error/success state so saving one
 * panel never submits or reports errors for another. Server-side updates sync
 * into any field the user is not actively editing.
 */
export interface CeoOfficeState {
  editMarketingBudget: string;
  editLogisticsBudget: string;
  editRdBudget: string;
  budgetSaving: boolean;
  budgetError: string;
  budgetSuccess: string;

  editShareBuybackMode: "instant" | "escrow";
  editEscrowFundingPerTurn: string;
  buybackSaving: boolean;
  buybackError: string;
  buybackSuccess: string;

  editDividendRate: number;
  dividendSaving: boolean;
  dividendError: string;
  dividendSuccess: string;
}

interface SavedSnapshot {
  marketingBudget: string;
  logisticsBudget: string;
  rdBudget: string;
  shareBuybackMode: "instant" | "escrow";
  escrowFundingPerTurn: string;
  dividendRate: number;
}

function readSavedSnapshot(corporation: CorporationDetail): SavedSnapshot {
  return {
    marketingBudget: String(corporation.marketingBudget),
    logisticsBudget: String(corporation.logisticsBudget ?? 0),
    rdBudget: String(corporation.rdBudget ?? 0),
    shareBuybackMode: corporation.shareBuybackMode ?? "instant",
    escrowFundingPerTurn: String(corporation.escrowFundingPerTurn ?? 0),
    dividendRate: corporation.dividendRate ?? 0,
  };
}

function initCeoOfficeState(corporation: CorporationDetail): CeoOfficeState {
  const saved = readSavedSnapshot(corporation);
  return {
    editMarketingBudget: saved.marketingBudget,
    editLogisticsBudget: saved.logisticsBudget,
    editRdBudget: saved.rdBudget,
    budgetSaving: false,
    budgetError: "",
    budgetSuccess: "",
    editShareBuybackMode: saved.shareBuybackMode,
    editEscrowFundingPerTurn: saved.escrowFundingPerTurn,
    buybackSaving: false,
    buybackError: "",
    buybackSuccess: "",
    editDividendRate: saved.dividendRate,
    dividendSaving: false,
    dividendError: "",
    dividendSuccess: "",
  };
}

type Action =
  | { type: "patch"; patch: Partial<CeoOfficeState> }
  | { type: "sync"; prev: SavedSnapshot; next: SavedSnapshot };

function reducer(state: CeoOfficeState, action: Action): CeoOfficeState {
  if (action.type === "patch") return { ...state, ...action.patch };
  const { prev, next } = action;
  const patch: Partial<CeoOfficeState> = {};
  if (
    prev.marketingBudget !== next.marketingBudget &&
    state.editMarketingBudget === prev.marketingBudget
  ) {
    patch.editMarketingBudget = next.marketingBudget;
  }
  if (
    prev.logisticsBudget !== next.logisticsBudget &&
    state.editLogisticsBudget === prev.logisticsBudget
  ) {
    patch.editLogisticsBudget = next.logisticsBudget;
  }
  if (prev.rdBudget !== next.rdBudget && state.editRdBudget === prev.rdBudget) {
    patch.editRdBudget = next.rdBudget;
  }
  if (
    prev.shareBuybackMode !== next.shareBuybackMode &&
    state.editShareBuybackMode === prev.shareBuybackMode
  ) {
    patch.editShareBuybackMode = next.shareBuybackMode;
  }
  if (
    prev.escrowFundingPerTurn !== next.escrowFundingPerTurn &&
    state.editEscrowFundingPerTurn === prev.escrowFundingPerTurn
  ) {
    patch.editEscrowFundingPerTurn = next.escrowFundingPerTurn;
  }
  if (prev.dividendRate !== next.dividendRate && state.editDividendRate === prev.dividendRate) {
    patch.editDividendRate = next.dividendRate;
  }
  return Object.keys(patch).length > 0 ? { ...state, ...patch } : state;
}

/**
 * Returns the state plus a stable `set` that shallow-merges a partial patch,
 * and keeps clean fields aligned when `corporation` refreshes from the server.
 */
export function useCeoOfficeState(
  corporation: CorporationDetail
): [CeoOfficeState, (patch: Partial<CeoOfficeState>) => void] {
  const [state, dispatch] = useReducer(reducer, corporation, initCeoOfficeState);
  const prevSavedRef = useRef<SavedSnapshot>(readSavedSnapshot(corporation));
  const set = useCallback(
    (patch: Partial<CeoOfficeState>) => dispatch({ type: "patch", patch }),
    []
  );

  const savedMarketing = String(corporation.marketingBudget);
  const savedLogistics = String(corporation.logisticsBudget ?? 0);
  const savedRd = String(corporation.rdBudget ?? 0);
  const savedBuybackMode = corporation.shareBuybackMode ?? "instant";
  const savedEscrowFunding = String(corporation.escrowFundingPerTurn ?? 0);
  const savedDividendRate = corporation.dividendRate ?? 0;

  useEffect(() => {
    const next: SavedSnapshot = {
      marketingBudget: savedMarketing,
      logisticsBudget: savedLogistics,
      rdBudget: savedRd,
      shareBuybackMode: savedBuybackMode,
      escrowFundingPerTurn: savedEscrowFunding,
      dividendRate: savedDividendRate,
    };
    const prev = prevSavedRef.current;
    prevSavedRef.current = next;
    if (
      prev.marketingBudget !== next.marketingBudget ||
      prev.logisticsBudget !== next.logisticsBudget ||
      prev.rdBudget !== next.rdBudget ||
      prev.shareBuybackMode !== next.shareBuybackMode ||
      prev.escrowFundingPerTurn !== next.escrowFundingPerTurn ||
      prev.dividendRate !== next.dividendRate
    ) {
      dispatch({ type: "sync", prev, next });
    }
  }, [
    savedMarketing,
    savedLogistics,
    savedRd,
    savedBuybackMode,
    savedEscrowFunding,
    savedDividendRate,
  ]);

  return [state, set];
}
