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
      if (text.includes("plural")) {
        const count = Number(values.count ?? 0);
        if (key === "summaryFindings") {
          text = count === 1 ? "1 finding" : `${count} findings`;
        } else if (key === "hiddenVacantCount") {
          text =
            count === 1
              ? "1 more vacant seat open for election"
              : `${count} more vacant seats open for election`;
        } else if (key === "agendaMeta") {
          text = count === 1 ? "1 item" : `${count} items`;
        } else if (key === "resolutionsMeta") {
          text = count === 1 ? "1 resolution" : `${count} resolutions`;
        }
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
      {
        kind: "character",
        id: "c2",
        name: "Nadia Okafor",
        shares: 120_000,
        superShares: 0,
        votingPower: 120_000,
      },
    ],
    candidates: [],
    ballots: Array.from({ length: 9 }, (_, seat) => ({ seat, totalVotes: 0, candidates: [] })),
    canVote: true,
    currentTurn: 564,
    totalVotingPower: 620_000,
    effectiveness: {
      overallScore: 35,
      attendance: 0,
      decisionSpeed: 50,
      shareholderAlignment: 50,
    },
    committees: [],
    dividendRecommendation: 5.5,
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
  dividendRate: 5,
  totalShares: 1_000_000,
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
    expect(screen.queryByText("What the board does")).toBeNull();
    expect(
      screen.getByText(
        "All 9 seats are currently vacant and open for election. Votes settle at turn end."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Director desk" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all 9 seats" }));
    expect(screen.getAllByText("Vacant")).toHaveLength(9);
  });

  it("renders medium audit risk, clean findings, committees, observers, and policies accurately from API shapes", async () => {
    const seatedData = makeBoardData({
      auditScore: 68,
      auditRiskLevel: "medium",
      auditFindings: ["No material findings; financial health is sound"],
      poisonPillActive: true,
      goldenParachuteEnabled: true,
      boardChairSeat: 0,
      boardChairTermEndTurn: 588,
      committees: [{ committee: "audit", chairSeat: 0, memberSeats: [0, 1] }],
      observers: [
        {
          characterId: "obs1",
          name: "Clara Vance",
          shares: 84_000,
          ownershipPct: 0.084,
          influence: 8,
          joinedTurn: 550,
        },
      ],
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
          : idx === 1
            ? {
                ...s,
                directorCharacterId: "c3",
                directorName: "Marcus Sterling",
                upForElection: false,
                status: "Active",
                compensation: 500,
              }
            : s
      ),
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(seatedData),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BoardTab
        corporation={corporation as never}
        corpId="c1"
        isCeo={false}
        myCharacterId="me"
        onRefresh={vi.fn()}
      />
    );

    expect(await screen.findByText("2 / 9")).toBeTruthy();
    // Medium risk is labelled Medium risk (never misclassified as Critical) and clean findings count as 0.
    expect(screen.getByText("/ 100 · Medium risk")).toBeTruthy();
    expect(screen.getByText("No findings")).toBeTruthy();
    expect(screen.getByText(/Term ends T588/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Seat 1 · Avery Lane" })).toBeNull();

    // Recall uses a single inline-confirmed action rather than competing buttons.
    expect(screen.queryByRole("button", { name: "Petition recall" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Vote recall" }));
    expect(screen.getByRole("button", { name: "Confirm recall" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Audit & policies" }));
    expect(
      screen.getByText(
        "No material findings. Internal controls and disclosures are in good standing."
      )
    ).toBeTruthy();
    expect(screen.getByText("Audit Committee")).toBeTruthy();
    expect(screen.getByText("Clara Vance")).toBeTruthy();
    expect(screen.getByText("8.4% ownership")).toBeTruthy();
    expect(screen.getByText("5%")).toBeTruthy();
    expect(screen.getByText("5.5% rec.")).toBeTruthy();
    expect(screen.getByText("$12,000/day")).toBeTruthy();
    expect(screen.getByText("$10,000/day rec.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Director desk" }));
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disable" })).toBeTruthy();

    // Appointing an observer picks an eligible >=5% holder and submits their characterId.
    const select = screen.getByLabelText("Eligible shareholder (5%+)");
    fireEvent.change(select, { target: { value: "c2" } });
    fireEvent.click(screen.getByRole("button", { name: "Appoint" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            action: "appoint_observer",
            characterId: "c2",
            name: "Nadia Okafor",
            shares: 120_000,
          }),
        })
      );
    });
  });

  it("hides the Director desk from a seated director who is not the board chair", async () => {
    const data = makeBoardData({
      boardChairSeat: 0,
      board: makeBoardData().board.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              directorCharacterId: "c3",
              directorName: "Marcus Sterling",
              upForElection: false,
              status: "Active",
              compensation: 500,
            }
          : idx === 1
            ? {
                ...s,
                directorCharacterId: "me",
                directorName: "Avery Lane",
                upForElection: false,
                status: "Active",
                compensation: 500,
              }
            : s
      ),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(data) })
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
    expect(await screen.findByText("2 / 9")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Director desk" })).toBeNull();
  });

  it("lets a seated director vote for the chair when the chair post is open", async () => {
    const data = makeBoardData({
      boardChairSeat: null,
      canVoteChair: true,
      chairVoteTally: {},
      board: makeBoardData().board.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              directorCharacterId: "me",
              directorName: "Avery Lane",
              upForElection: false,
              status: "Active",
              compensation: 500,
            }
          : idx === 1
            ? {
                ...s,
                directorCharacterId: "c3",
                directorName: "Marcus Sterling",
                upForElection: false,
                status: "Active",
                compensation: 500,
              }
            : s
      ),
    });
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.resolve({ ok: true, json: () => Promise.resolve({ message: "ok" }) })
        : Promise.resolve({ ok: true, json: () => Promise.resolve(data) })
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <BoardTab
        corporation={corporation as never}
        corpId="c1"
        isCeo={false}
        myCharacterId="me"
        onRefresh={vi.fn()}
      />
    );
    expect(await screen.findByText("Board chair")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Seat 2 · Marcus Sterling" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "elect_chair", seat: 1 }),
        })
      );
    });
  });
});
