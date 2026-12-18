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
        } else if (key === "boardVoteClosesIn") {
          const turns = Number(values.turns ?? 0);
          text = turns === 1 ? "Closes in 1 turn" : `Closes in ${turns} turns`;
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
      canOpenRemovalVote: true,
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

    // Removal vote uses a single inline-confirmed action for the chair or CEO.
    expect(screen.queryByRole("button", { name: "Petition recall" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open removal vote" }));
    expect(screen.getByRole("button", { name: "Confirm removal vote" })).toBeTruthy();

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

  it("opens the Director desk on load when deep-linked as board chair", async () => {
    const chairData = makeBoardData({
      boardChairSeat: 0,
      board: makeBoardData().board.map((seat, idx) =>
        idx === 0
          ? {
              ...seat,
              directorCharacterId: "me",
              directorName: "Avery Lane",
              upForElection: false,
              status: "Active",
              compensation: 600,
            }
          : seat
      ),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(chairData) })
    );
    render(
      <BoardTab
        corporation={corporation as never}
        corpId="c1"
        isCeo={false}
        myCharacterId="me"
        onRefresh={vi.fn()}
        initialSubTab="director"
      />
    );
    expect(await screen.findByRole("button", { name: "Approve salary" })).toBeTruthy();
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

  it("shows an open removal vote tally and voting options to shareholders", async () => {
    const data = makeBoardData({
      boardChairSeat: 0,
      removalVote: {
        seat: 1,
        openedTurn: 560,
        openedByName: "Avery Lane",
        openedBySeat: 0,
        resolvesTurn: 566,
        yesShares: 500_000,
        noShares: 100_000,
        totalCastShares: 600_000,
        thresholdShares: 360_000,
        myVote: null,
      },
      canOpenRemovalVote: false,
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
                directorCharacterId: "c4",
                directorName: "Nadia Okafor",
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
    expect(await screen.findByText("Board removal vote")).toBeTruthy();
    expect(screen.getByText("Vote to remove Nadia Okafor from the board.")).toBeTruthy();
    expect(screen.getByText("Opened by Avery Lane (Seat 1)")).toBeTruthy();
    expect(
      screen.getByText(
        "FOR: 500,000 shares · AGAINST: 100,000 shares · Needed: 360,000 of 600,000 voted shares (60%)"
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "FOR removal" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "vote_recall", seat: 1, vote: "yes" }),
        })
      );
    });
  });

  it("shows remaining turns for board seat elections and CEO appointment votes", async () => {
    const data = makeBoardData({
      currentTurn: 564,
      upForElection: [0],
      board: makeBoardData().board.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              directorCharacterId: "c3",
              directorName: "Marcus Sterling",
              termStartTurn: 520,
              termEndTurn: 568,
              upForElection: true,
              status: "Active",
              compensation: 500,
            }
          : s
      ),
      ballots: [
        {
          seat: 0,
          openedTurn: 560,
          resolvesTurn: 566,
          totalVotes: 120_000,
          candidates: [
            {
              characterId: "c2",
              name: "Nadia Okafor",
              shares: 120_000,
              votes: 120_000,
              opposedVotes: 0,
              netVotes: 120_000,
            },
          ],
        },
      ],
    });
    const ceoState = {
      tallies: [{ characterId: "c2", name: "Nadia Okafor", votes: 1 }],
      myVote: null,
      totalVotes: 1,
      ceoVoteOpenedTurn: 561,
      ceoVacant: false,
      ceoInterim: false,
      canAppointInterim: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(url.includes("/ceo/vote") ? ceoState : data),
        })
      )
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
    expect(await screen.findByText("Closes in 2 turns")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /CEO appointment/ }));
    expect(await screen.findByText("Closes in 3 turns")).toBeTruthy();
  });

  it("shows a saved resolution vote and hides its vote buttons", async () => {
    const resolution = {
      title: "Approve special dividend",
      description: "Pay an extra dividend this year",
      category: "dividend",
      proposerId: "c2",
      proposerName: "Nadia Okafor",
      proposedTurn: 560,
      closesTurn: 572,
      status: "open" as const,
      yesVotes: 500_000,
      noVotes: 0,
      abstentions: 0,
      binding: true,
    };
    const data = makeBoardData({
      proposals: [
        { ...resolution, id: "r1" },
        { ...resolution, id: "r2", title: "Approve annual report" },
      ],
      myResolutionVotes: { r1: "yes" },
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
    await screen.findByText("0 / 9");
    fireEvent.click(screen.getByRole("button", { name: /Agenda & votes/ }));
    expect(screen.getByText("You voted: Yes")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Yes" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "No" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Abstain" })).toHaveLength(1);
  });

  it("shows who proposed each agenda item by name or seat number", async () => {
    const data = makeBoardData({
      agenda: [
        {
          id: "a1",
          type: "dividend_change",
          title: "Raise dividend",
          description: "Pay more to shareholders",
          proposedBy: "c3",
          proposedByName: "Marcus Sterling",
          proposedBySeat: 0,
          proposedTurn: 560,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
        },
        {
          id: "a2",
          type: "policy_change",
          title: "Update policy",
          description: "Change a board policy",
          proposedBy: "legacy-proposer",
          proposedByName: null,
          proposedBySeat: 2,
          proposedTurn: 561,
          status: "pending",
          yesVotes: 0,
          noVotes: 0,
          abstentions: 0,
        },
      ],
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
    await screen.findByText("0 / 9");
    fireEvent.click(screen.getByRole("button", { name: /Agenda & votes/ }));
    expect(screen.getByText("Proposed by Marcus Sterling (Seat 1)")).toBeTruthy();
    expect(screen.getByText("Proposed by Seat 3")).toBeTruthy();
  });

  it("proposes a weighted voting rights change with the selected multiplier", async () => {
    const data = makeBoardData();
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
    await screen.findByText("0 / 9");
    fireEvent.click(screen.getByRole("button", { name: /Agenda & votes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Propose item" }));
    const topic = screen.getByLabelText("Topic");
    expect(screen.getByRole("option", { name: "Weighted voting rights (WVR)" })).toBeTruthy();
    fireEvent.change(topic, { target: { value: "voting_structure_change" } });
    const structure = screen.getByLabelText("Voting structure after approval");
    expect(screen.getByRole("option", { name: "Single class (remove WVR)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "2x votes per supershare" })).toBeTruthy();
    fireEvent.change(structure, { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Adopt WVR" } });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Give the founder five votes per share" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit proposal" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            action: "propose_agenda",
            type: "voting_structure_change",
            title: "Adopt WVR",
            description: "Give the founder five votes per share",
            superShareMultiplier: 5,
          }),
        })
      );
    });
  });

  it("shows class consent tally and submits class consent votes", async () => {
    const data = makeBoardData({
      superShareMultiplier: 5,
      votingStructureConsent: {
        agendaId: "agenda-1",
        targetMultiplier: 7,
        targetClass: "common",
        openedTurn: 560,
        resolvesTurn: 566,
        yesShares: 600_000,
        noShares: 100_000,
        totalCast: 700_000,
        passed: false,
        myVote: "no",
      },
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
    await screen.findByText("0 / 9");
    fireEvent.click(screen.getByRole("button", { name: /Agenda & votes/ }));
    expect(screen.getByText("WVR class consent vote")).toBeTruthy();
    expect(
      screen.getByText("Common class: 600,000 for, 100,000 against. Resolves at turn 566.")
    ).toBeTruthy();
    expect(screen.getByText("Proposed change: 7x votes per supershare")).toBeTruthy();
    expect(screen.getByText("Your vote: Vote AGAINST")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vote FOR" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "vote_structure_consent", vote: "yes" }),
        })
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Vote AGAINST" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "vote_structure_consent", vote: "no" }),
        })
      );
    });
  });

  it("proposes a voting structure change and records a class consent vote as a shareholder", async () => {
    const data = makeBoardData({
      superShareMultiplier: 5,
      votingStructureConsent: {
        agendaId: "agenda-1",
        targetMultiplier: 7,
        targetClass: "common",
        openedTurn: 560,
        resolvesTurn: 566,
        yesShares: 600_000,
        noShares: 100_000,
        totalCast: 700_000,
        passed: false,
        myVote: null,
      },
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
    await screen.findByText("0 / 9");
    fireEvent.click(screen.getByRole("button", { name: /Agenda & votes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Propose item" }));
    fireEvent.change(screen.getByLabelText("Topic"), {
      target: { value: "voting_structure_change" },
    });
    fireEvent.change(screen.getByLabelText("Voting structure after approval"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Adopt WVR" } });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Give the founder five votes per share" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit proposal" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            action: "propose_agenda",
            type: "voting_structure_change",
            title: "Adopt WVR",
            description: "Give the founder five votes per share",
            superShareMultiplier: 5,
          }),
        })
      );
    });
    expect(screen.getByText("WVR class consent vote")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vote FOR" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/c1/board",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "vote_structure_consent", vote: "yes" }),
        })
      );
    });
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
