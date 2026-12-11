/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import BoardTab from "./BoardTab";
import type { BoardData } from "./board/types";
import corpMessages from "../../../messages/en/corporations.json";

vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => (key: string, values?: Record<string, string | number>) => {
    const parts = ns ? [...ns.split("."), key] : [key];
    let node: unknown = corpMessages;
    for (const part of parts) {
      if (node && typeof node === "object" && part in node) {
        node = (node as Record<string, unknown>)[part];
      } else {
        return key;
      }
    }
    let text = typeof node === "string" ? node : key;
    if (values) {
      for (const [k, v] of Object.entries(values)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
    }
    return text;
  },
}));

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatFull: (n: number) => `$${Math.round(n).toLocaleString("en-US")}.00`,
    formatListingPrice: (n: number) => `$${n.toFixed(2)}`,
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));

function makeBoardData(overrides: Partial<BoardData> = {}): BoardData {
  return {
    seatCount: 9,
    board: Array.from({ length: 9 }, (_, i) => ({
      seat: i,
      directorCharacterId: null,
      directorName: null,
      termStartTurn: 520,
      termEndTurn: 568,
      votesReceived: 0,
      upForElection: true,
      status: "Vacant",
      compensation: 0,
    })),
    upForElection: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    openSeats: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    nextElectionTurn: null,
    holders: [
      {
        kind: "character",
        id: "me",
        name: "Avery Lane",
        shares: 500_000,
        superShares: 0,
        votingPower: 500_000,
      },
    ],
    candidates: [],
    ballots: Array.from({ length: 9 }, (_, seat) => ({ seat, totalVotes: 0, candidates: [] })),
    canVote: true,
    currentTurn: 564,
    totalVotingPower: 500_000,
    effectiveness: {
      overallScore: 35,
      attendance: 0,
      decisionSpeed: 50,
      shareholderAlignment: 50,
    },
    committees: [],
    dividendRecommendation: 5,
    investmentThreshold: 250_000,
    agenda: [],
    boardChairSeat: null,
    boardReputation: 18,
    governanceRating: "F",
    boardDiversityScore: 0,
    boardIndependenceScore: 0,
    auditScore: 28,
    auditRiskLevel: "critical",
    auditFindings: ["Internal controls need strengthening"],
    ceoCompensation: 12_000,
    ceoCompensationRecommendation: 10_000,
    doInsuranceCoverage: 0,
    doInsuranceCost: 4_500,
    poisonPillActive: false,
    goldenParachuteEnabled: false,
    observers: [],
    proposals: [],
    sharePriceInfluence: 0.985,
    complianceScore: 31,
    shareholderEngagement: 25,
    ...overrides,
  };
}

const corporation = {
  _id: "c1",
  name: "Cobalt Finch Geological Works",
  countryId: "US",
  liquidCurrencyCode: "USD",
  shareholders: [{ characterId: "me", name: "Avery Lane", shares: 500_000 }],
};

describe("BoardTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("collapses an all-vacant 9-seat board cleanly and expands without repeating Vacant twice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(makeBoardData()),
      })
    );

    render(
      <BoardTab
        corporation={corporation as never}
        corpId="c1"
        isCeo={false}
        myCharacterId="me"
        onRefresh={vi.fn()}
      />
    );

    expect(await screen.findByText("0 / 9")).toBeTruthy();
    expect(screen.getByText("0.985x")).toBeTruthy();
    // Tutorial wall and permanent Board Powers block are no longer rendered on the main view.
    expect(screen.queryByText("What the board does")).toBeNull();
    expect(
      screen.getByText(
        "All 9 seats are currently vacant and open for election. Votes settle at turn end."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Director desk" })).toBeNull();

    // Expanding shows 9 seats, each printing Vacant exactly once (not twice).
    fireEvent.click(screen.getByRole("button", { name: "Show all 9 seats" }));
    expect(screen.getAllByText("Vacant")).toHaveLength(9);
  });

  it("shows Director desk for seated directors and reflects persisted defense toggles", async () => {
    const seatedData = makeBoardData({
      poisonPillActive: true,
      goldenParachuteEnabled: true,
      boardChairSeat: 0,
      board: makeBoardData().board.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              directorCharacterId: "me",
              directorName: "Avery Lane",
              upForElection: false,
              status: "Active",
              compensation: 600,
            }
          : s
      ),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(seatedData),
      })
    );

    render(
      <BoardTab
        corporation={corporation as never}
        corpId="c1"
        isCeo={false}
        myCharacterId="me"
        onRefresh={vi.fn()}
      />
    );

    expect(await screen.findByText("1 / 9")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Audit & scorecard" }));
    expect(screen.getByText("Internal controls need strengthening")).toBeTruthy();
    expect(screen.getByText("$250,000")).toBeTruthy();
    expect(screen.getByText("$10,000 rec.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Director desk" }));
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disable" })).toBeTruthy();

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });
});
