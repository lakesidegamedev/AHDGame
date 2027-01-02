import { useCallback, useEffect, useReducer, useRef } from "react";
import type { CorporationDetail } from "../CorporationPageTypes";

/**
 * Buyback form state for the CEO Office, kept across its sub-tabs. Server-side updates sync
 * into any field the user is not actively editing.
 */
export interface CeoOfficeState {
  editShareBuybackMode: "instant" | "escrow";
  editEscrowFundingPerTurn: string;
  buybackSaving: boolean;
  buybackError: string;
  buybackSuccess: string;
}

interface SavedSnapshot {
  shareBuybackMode: "instant" | "escrow";
  escrowFundingPerTurn: string;
}

function readSavedSnapshot(corporation: CorporationDetail): SavedSnapshot {
  return {
    shareBuybackMode: corporation.shareBuybackMode ?? "instant",
    escrowFundingPerTurn: String(corporation.escrowFundingPerTurn ?? 0),
  };
}

function initCeoOfficeState(corporation: CorporationDetail): CeoOfficeState {
  const saved = readSavedSnapshot(corporation);
  return {
    editShareBuybackMode: saved.shareBuybackMode,
    editEscrowFundingPerTurn: saved.escrowFundingPerTurn,
    buybackSaving: false,
    buybackError: "",
    buybackSuccess: "",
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

  const savedBuybackMode = corporation.shareBuybackMode ?? "instant";
  const savedEscrowFunding = String(corporation.escrowFundingPerTurn ?? 0);

  useEffect(() => {
    const next: SavedSnapshot = {
      shareBuybackMode: savedBuybackMode,
      escrowFundingPerTurn: savedEscrowFunding,
    };
    const prev = prevSavedRef.current;
    prevSavedRef.current = next;
    if (
      prev.shareBuybackMode !== next.shareBuybackMode ||
      prev.escrowFundingPerTurn !== next.escrowFundingPerTurn
    ) {
      dispatch({ type: "sync", prev, next });
    }
  }, [savedBuybackMode, savedEscrowFunding]);

  return [state, set];
}
