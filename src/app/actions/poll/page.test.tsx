// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PollPage from "./page";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock("@/hooks/useWorldFlags", () => ({ useWorldFlags: () => ({ preset: "2019-default" }) }));
vi.mock("@/components/wiki/WikiHelpLink", () => ({ WikiHelpLink: () => null }));
vi.mock("./components/pollResults/PositionsPanel", () => ({ PositionsPanel: () => null }));
vi.mock("./components/PollResults", () => ({
  PollResults: ({ poll }: { poll: { overallAppeal: number } }) => (
    <p>Paid report {poll.overallAppeal}</p>
  ),
}));
vi.mock("./components/RecentPolls", () => ({ RecentPolls: () => null }));
vi.mock("@/components/ui/PageLoader", () => ({ PageLoader: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the purchased report visible when refreshing its quote fails", async () => {
  const character = { _id: "a", countryId: "US", actions: 12, funds: 500000 };
  const quote = {
    pollType: "small",
    stateName: "Ohio",
    statePopulation: 100000,
    canAffordSmall: true,
    hasActionsSmall: true,
    fundCostSmallLocal: 1000,
    fundCostLargeLocal: 2000,
    actionCostSmall: 1,
    actionCostLarge: 2,
    storedPoll: null,
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ user: {} }))
      .mockResolvedValueOnce(Response.json(character))
      .mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(
        Response.json({ character, pollSnapshot: { overallAppeal: 21, takenAt: "2026-01-01" } })
      )
      .mockRejectedValueOnce(new Error("offline"))
  );
  render(<PollPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Commission quick poll" }));
  expect(await screen.findByText("Paid report 21")).toBeTruthy();
  expect(screen.queryByText("No polling data yet")).toBeNull();
  expect(toast).not.toHaveBeenCalledWith(expect.anything(), "error");
});
