/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let corpId: number | null = null;
let blocked = false;
const refetchNav = vi.fn();
const requestCharacterStatsRefetch = vi.fn();
const clearMarketJsonCache = vi.fn();

vi.mock("@/contexts/AuthDataContext", () => ({
  useAuthMe: () => ({ navData: { myCorporationId: corpId }, refetch: refetchNav }),
}));
vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ currencySymbol: "$", countryId: "US", forexEnabled: false, baseRates: {} }),
}));
vi.mock("@/hooks/useGameEvents", () => ({ useGameTurnStatus: () => ({ currentYear: 1991 }) }));
vi.mock("@/lib/economy/queries/privateEnterpriseRegime", () => ({
  privateEnterpriseBlockedByYear: () => blocked,
}));
vi.mock("@/lib/characterStatsSync", () => ({
  requestCharacterStatsRefetch: () => requestCharacterStatsRefetch(),
}));
vi.mock("./useMarketJson", () => ({
  clearMarketJsonCache: () => clearMarketJsonCache(),
}));
vi.mock("@/lib/observability/fetchJson", () => ({
  fetchJson: vi.fn().mockResolvedValue({ foundingCooldownTurnsRemaining: 7 }),
}));
vi.mock("@/app/country/[code]/stockmarket/components/FoundCorporationModal", () => ({
  FoundCorporationModal: ({
    open,
    foundingCooldownTurnsRemaining,
    onSuccess,
  }: {
    open: boolean;
    foundingCooldownTurnsRemaining: number;
    onSuccess: (created?: { corporationId?: string; sequentialId?: number }) => void;
  }) =>
    open ? (
      <div role="dialog">
        <span>Cooldown {foundingCooldownTurnsRemaining}</span>
        <button
          type="button"
          onClick={() => onSuccess({ corporationId: "corp-283", sequentialId: 283 })}
        >
          Complete founding
        </button>
      </div>
    ) : null,
}));

import { MarketCorporationAction } from "./MarketCorporationAction";

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  corpId = null;
  blocked = false;
});

describe("Market corporation action", () => {
  it("shows the remaining cooldown under the button and passes it to founding", async () => {
    render(<MarketCorporationAction />);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Available to found in 7 turns")
    );
    fireEvent.click(screen.getByRole("button", { name: "Found corporation" }));
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("Cooldown 7"));
  });

  it("does not show a countdown when founding is available", async () => {
    const { fetchJson } = await import("@/lib/observability/fetchJson");
    vi.mocked(fetchJson).mockResolvedValueOnce({ foundingCooldownTurnsRemaining: 0 } as never);

    render(<MarketCorporationAction />);

    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("links an existing owner to their corporation", () => {
    corpId = 42;
    render(<MarketCorporationAction />);
    expect(screen.getByRole("link", { name: "My corporation" }).getAttribute("href")).toBe(
      "/corporation/42"
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("respects the private enterprise gate", () => {
    blocked = true;
    render(<MarketCorporationAction />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("flips immediately to My corporation and refreshes nav/stats/market cache on founding success", async () => {
    const onCorporationFounded = vi.fn();
    render(<MarketCorporationAction onCorporationFounded={onCorporationFounded} />);
    fireEvent.click(screen.getByRole("button", { name: "Found corporation" }));
    fireEvent.click(await screen.findByRole("button", { name: "Complete founding" }));

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "My corporation" }).getAttribute("href")).toBe(
        "/corporation/283"
      )
    );
    expect(refetchNav).toHaveBeenCalledTimes(1);
    expect(requestCharacterStatsRefetch).toHaveBeenCalledTimes(1);
    expect(clearMarketJsonCache).toHaveBeenCalledTimes(1);
    expect(onCorporationFounded).toHaveBeenCalledTimes(1);
  });

  it("self-heals stale nav state on mount when /api/character/me already returns a corporation", async () => {
    const { fetchJson } = await import("@/lib/observability/fetchJson");
    vi.mocked(fetchJson).mockResolvedValueOnce({ corporation: { sequentialId: 99 } } as never);

    render(<MarketCorporationAction />);

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "My corporation" }).getAttribute("href")).toBe(
        "/corporation/99"
      )
    );
    expect(refetchNav).toHaveBeenCalledTimes(1);
  });
});
