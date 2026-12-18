/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ActiveNppDealsCard } from "./ActiveNppDealsCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ActiveNppDealsCard", () => {
  it("renders active deals and submits deal fulfillment verification", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          enabled: true,
          currentTurn: 745,
          maxActiveDeals: 3,
          reliability: { score: 6, kept: 2, broken: 0 },
          deals: [
            {
              nppId: "npp-1",
              nppSequentialId: 42,
              nppName: "Sen. Morgan",
              nppParty: "1",
              nppHomeState: "GA",
              deal: {
                id: "deal-1",
                askLabel: "Vote FOR Infrastructure Act",
                offerKind: "future_bill_support",
                offerLabel: "Back healthcare reform bill",
                deadlineTurn: 780,
                nppDelivered: true,
                playerDelivered: false,
                status: "active",
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ settled: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          enabled: true,
          currentTurn: 745,
          maxActiveDeals: 3,
          reliability: { score: 9, kept: 3, broken: 0 },
          deals: [],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<ActiveNppDealsCard />);
    expect(await screen.findByText("Sen. Morgan")).toBeTruthy();
    expect(screen.getByText("Your Active Political Deals (1/3)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Verify promise" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls[1][0]).toBe("/api/npps/npp-1/direct-action");
  });
});
