// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const events = vi.hoisted(() => ({
  callbacks: new Set<() => void>(),
  lastEnabled: undefined as boolean | undefined,
}));
vi.mock("@/hooks/useGameEvents", () => ({
  useGameEvents: (callback: () => void, _types?: string[], enabled?: boolean) => {
    events.callbacks.add(callback);
    events.lastEnabled = enabled;
  },
}));
import { WorldFlagsSeedProvider } from "@/contexts/WorldFlagsSeedContext";
import { resetWorldFlagsStoreForTests, useWorldFlags } from "./useWorldFlags";

describe("shared world flags", () => {
  beforeEach(() => {
    events.callbacks.clear();
    events.lastEnabled = undefined;
    resetWorldFlagsStoreForTests();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it("shares requests and refreshes membership on events and focus, preserving the last good state on failure", async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        preset: "1991-default",
        eurozoneEnabled: false,
        euroMemberCurrencies: [],
        resetV2Countries: ["US", "UK", "JP"],
        resetSystemVersions: {
          metrics: "v1",
          legislation: "v1",
          cabinet: "v1",
          demographics: "v1",
        },
      }),
    });
    vi.stubGlobal("fetch", fetch);
    const a = renderHook(() => useWorldFlags());
    const b = renderHook(() => useWorldFlags());
    await waitFor(() => expect(a.result.current.loaded).toBe(true));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(b.result.current.euroMemberCurrencies).toEqual([]);
    fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        preset: "1991-default",
        eurozoneEnabled: true,
        euroMemberCurrencies: ["EUR", "IEP", "GBP"],
        resetV2Countries: ["US", "UK", "JP"],
        resetSystemVersions: {
          metrics: "v1",
          legislation: "v1",
          cabinet: "v1",
          demographics: "v1",
        },
      }),
    });
    act(() => {
      events.callbacks.forEach((callback) => callback());
    });
    await waitFor(() => expect(a.result.current.euroMemberCurrencies).toContain("GBP"));
    expect(fetch).toHaveBeenCalledTimes(2);
    // Focus within the 60s cooldown does not refetch.
    const nowSpy = vi.spyOn(Date, "now");
    const baseNow = Date.now();
    nowSpy.mockReturnValue(baseNow + 10_000);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    // Focus after the 60s cooldown refreshes and preserves last good state on failure.
    nowSpy.mockReturnValue(baseNow + 65_000);
    fetch.mockResolvedValueOnce({ ok: false });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    nowSpy.mockRestore();
    expect(b.result.current.euroMemberCurrencies).toContain("GBP");
    await waitFor(() => expect(b.result.current.failed).toBe(true));
    expect(fetch).toHaveBeenLastCalledWith("/api/world/flags", { cache: "no-store" });
  });

  it("hydrates from SSR seed without fetching and disables live polling when enabled is false", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const seed = {
      maastrichtEligibleCountries: [],
      preset: "1953-default",
      campaignPriceLevel: 1,
      nationalGdpPerCapita: {},
      eurozoneEnabled: false,
      euroMemberCurrencies: [],
      euroAdoptionEligibleCountries: [],
      currentYear: 1953,
      currentEraId: null,
      startingYear: 1953,
      incomeBandIndexByCountry: null,
      incomeStartVintages: null,
      resetV2Countries: [],
      resetSystemVersions: {
        metrics: "v1" as const,
        legislation: "v1" as const,
        cabinet: "v1" as const,
        demographics: "v1" as const,
      },
      startingPartiesMode: "default" as const,
      foundingRound: null,
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WorldFlagsSeedProvider value={{ initialFlags: seed, enabled: false }}>
        {children}
      </WorldFlagsSeedProvider>
    );
    const { result } = renderHook(() => useWorldFlags(), { wrapper });
    expect(result.current.loaded).toBe(true);
    expect(result.current.preset).toBe("1953-default");
    expect(events.lastEnabled).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
