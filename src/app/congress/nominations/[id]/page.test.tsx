/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockParams = vi.fn(() => ({ id: "nom-fomc-1" }));
const mockSearchParams = vi.fn(() => new URLSearchParams("kind=fomc"));

vi.mock("next/navigation", () => ({
  useParams: () => mockParams(),
  useSearchParams: () => mockSearchParams(),
}));
vi.mock("@/components/time/GameMonthTime", () => ({
  GameMonthTime: () => <span>Dec 2026</span>,
}));
vi.mock("./components/NominationVotingDeadline", () => ({
  NominationVotingDeadline: () => <span>Closes turn 580</span>,
}));
vi.mock("@/app/congress/bills/[id]/components/VoteTallyTable", () => ({
  VoteTallyTable: () => <div data-testid="vote-tally-table" />,
}));
vi.mock("@/app/congress/bills/[id]/components/VoteListTable", () => ({
  VoteListTable: () => <div data-testid="vote-list-table" />,
}));

import NominationDetailPage from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NominationDetailPage (Senate FOMC confirmation)", () => {
  it("loads FOMC Chair confirmation detail and submits Senator ballots to the FOMC vote route", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return { ok: true, json: async () => ({ success: true }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "nom-fomc-1",
          kind: "fomc",
          countryId: "US",
          seatId: "seat-1",
          makeChair: true,
          alignment: "hawk",
          positionName: "Federal Reserve Chair",
          nomineeCharacterId: "char-1",
          nomineeSequentialId: 42,
          nomineeCharacterName: "Jane Powell",
          nomineeParty: "independent",
          proposedByPresidentName: "President Smith",
          status: "active",
          votesFor: 52,
          votesAgainst: 41,
          votesAbstain: 0,
          voteByParty: [],
          voters: [],
          votingEndsAt: null,
          votingEndsOnTurn: 580,
          proposedAt: "2026-12-01T00:00:00.000Z",
          myVote: null,
          myWhippedFrom: null,
          isSenator: true,
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<NominationDetailPage />);

    expect(await screen.findByText(/Jane Powell → Federal Reserve Chair/)).toBeTruthy();
    expect(screen.getByText("Senate · Federal Reserve Chair nomination")).toBeTruthy();
    expect(screen.getByText("hawk")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "View Federal Reserve Committee →" }).getAttribute("href")
    ).toBe("/centralbank/usd?tab=committee");

    fireEvent.click(screen.getByRole("button", { name: "✓ For" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/country/us/fomc/nominations/nom-fomc-1/vote",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ vote: "for" }),
        })
      )
    );
  });
});
