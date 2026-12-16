"use client";

// Owns the StatusBar's layout-preference state. Seeds from the device
// (localStorage) on the first commit, then adopts the account preference once
// the auth bootstrap resolves. Listens for cross-tab storage changes so the
// settings toggle takes effect immediately.

import { useEffect, useState } from "react";
import { useLocalStorageValue } from "@/hooks/useLocalStorageValue";
import { useAuthMe } from "@/contexts/AuthDataContext";

export type StatusBarLayout = "standard" | "corp" | "elections" | "full" | "minimal";

export const STATUS_BAR_LAYOUT_KEY = "statusBarLayout";
const VALID: readonly StatusBarLayout[] = [
  "standard",
  "corp",
  "elections",
  "full",
  "minimal",
] as const;

function isStatusBarLayout(value: unknown): value is StatusBarLayout {
  return typeof value === "string" && (VALID as readonly string[]).includes(value);
}

export function useDeviceStatusBarLayout(): StatusBarLayout | null | undefined {
  const saved = useLocalStorageValue(STATUS_BAR_LAYOUT_KEY);
  return saved === undefined || isStatusBarLayout(saved) ? saved : null;
}

/**
 * The bar's layout preference, and the layout its `/api/client-status` request
 * should ask for.
 *
 * The layout is part of that request's URL. Waiting for the account preference
 * to arrive over `/api/client-nav` put the whole status payload one round trip
 * behind the page, so the device value answers first: `layoutSynced` is true one
 * render after mount, which lets the request start with the first paint instead
 * of behind a network round trip. The account preference still wins when the two
 * disagree (another device changed it), which is the one case that pays a second
 * request.
 */
export function useStatusBarLayout(): { layout: StatusBarLayout; layoutSynced: boolean } {
  const { user: authUser, loading: authLoading } = useAuthMe();
  const device = useDeviceStatusBarLayout();
  const [previousDevice, setPreviousDevice] = useState(device);
  const [layout, setLayout] = useState(device ?? "standard");
  const [accountLayout, setAccountLayout] = useState<StatusBarLayout | null | undefined>(undefined);

  if (device !== previousDevice) {
    setPreviousDevice(device);
    if (device) setLayout(device);
  }

  if (device !== undefined && !authLoading && accountLayout === undefined) {
    const saved = authUser?.statusBarLayout;
    const validLayout = isStatusBarLayout(saved) ? saved : null;
    setAccountLayout(validLayout);
    if (validLayout) setLayout(validLayout);
  }

  useEffect(() => {
    if (!accountLayout) return;
    try {
      localStorage.setItem(STATUS_BAR_LAYOUT_KEY, accountLayout);
      window.dispatchEvent(
        new StorageEvent("storage", { key: STATUS_BAR_LAYOUT_KEY, newValue: accountLayout })
      );
    } catch {
      // Keep the account preference for this visit when storage is unavailable.
    }
  }, [accountLayout]);

  return { layout, layoutSynced: device !== undefined };
}
