/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  CENTRAL_BANK_LAYOUT_STORAGE_KEY,
  combinedSectionIdForTab,
  readStoredCentralBankLayout,
  useCentralBankLayoutMode,
  writeStoredCentralBankLayout,
} from "./centralBankLayout";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("centralBankLayout", () => {
  it("defaults to separated when storage is empty or unrecognized", () => {
    expect(readStoredCentralBankLayout()).toBe("separated");

    window.localStorage.setItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY, "unexpected");
    expect(readStoredCentralBankLayout()).toBe("separated");
  });

  it("persists combined and separated choices via localStorage", () => {
    writeStoredCentralBankLayout("combined");
    expect(window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY)).toBe("combined");
    expect(readStoredCentralBankLayout()).toBe("combined");

    writeStoredCentralBankLayout("separated");
    expect(window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY)).toBe("separated");
    expect(readStoredCentralBankLayout()).toBe("separated");
  });

  it("maps deep-linked tab params to combined section anchors", () => {
    expect(combinedSectionIdForTab("committee")).toBe("cb-section-policy");
    expect(combinedSectionIdForTab("money-supply")).toBe("cb-section-money");
    expect(combinedSectionIdForTab("fx-balance")).toBe("cb-section-fx");
    expect(combinedSectionIdForTab("intervention")).toBe("cb-section-fx");
    expect(combinedSectionIdForTab("balance-sheet")).toBe("cb-section-fx");
    expect(combinedSectionIdForTab("supervision")).toBe("cb-section-supervision");
    expect(combinedSectionIdForTab("reserves")).toBe("cb-section-supervision");
    expect(combinedSectionIdForTab("insurance")).toBe("cb-section-supervision");
    expect(combinedSectionIdForTab("overview")).toBeNull();
    expect(combinedSectionIdForTab("accounts")).toBeNull();
    expect(combinedSectionIdForTab(null)).toBeNull();
  });

  it("reactively updates hook consumers when switching layout modes", () => {
    const { result } = renderHook(() => useCentralBankLayoutMode());
    expect(result.current[0]).toBe("separated");

    act(() => {
      result.current[1]("combined");
    });
    expect(result.current[0]).toBe("combined");
    expect(window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY)).toBe("combined");

    act(() => {
      result.current[1]("separated");
    });
    expect(result.current[0]).toBe("separated");
  });
});
