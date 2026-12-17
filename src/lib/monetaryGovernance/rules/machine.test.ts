/**
 * Behaviour tests for the monetary governance state machine.
 *
 * These capture the CURRENT intended behaviour (mirroring fomcMeetingTurn,
 * updatePrimeRate and the rate/fomc route tests) before any production code
 * is routed through the machine. The machine must satisfy every case here.
 */

import { describe, expect, it } from "vitest";
import { RATE_CHANGES_PER_TERM } from "@/lib/db/types/centralBank";
import { decideGovernance, majorityNeeded, normalizedRateChoices } from "./machine";
import { seatedBallots } from "@/lib/centralBank/fomc";
import { allowedActionsFor } from "./allowedActions";
import type {
  GovernanceActor,
  GovernanceClock,
  JurisdictionState,
  MacroInputs,
  MeetingState,
  SeatState,
} from "./types";

function readResolvedMeeting(
  value: unknown
): { result: "passed" | "failed"; resolvedAtTurn: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (!("result" in value) || !("resolvedAtTurn" in value)) return undefined;
  const { result, resolvedAtTurn } = value;
  if ((result !== "passed" && result !== "failed") || typeof resolvedAtTurn !== "number") {
    return undefined;
  }
  return { result, resolvedAtTurn };
}

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const MACRO: MacroInputs = {
  neutralRate: 3,
  inflationRate: 5,
  targetInflation: 2,
  gdpGrowth: 2,
};

const SYSTEM: GovernanceActor = { kind: "system" };
const CHAIR: GovernanceActor = { kind: "chair", characterId: "char-chair", countryId: "US" };
const GOVERNMENT: GovernanceActor = {
  kind: "government",
  characterId: "char-gov",
  countryId: "UK",
};
const ADMIN: GovernanceActor = { kind: "admin", characterId: "char-admin" };

function clock(turn: number, now: number = NOW): GovernanceClock {
  return { turn, now, currentYear: 1960 };
}

function seat(seatId: string, overrides: Partial<SeatState> = {}): SeatState {
  return {
    seatId,
    isChair: false,
    occupantType: "npp",
    characterId: null,
    alignment: "hawk",
    termExpiresAtTurn: 900,
    ...overrides,
  };
}

function playerChair(): SeatState {
  return seat("seat-1", {
    isChair: true,
    occupantType: "player",
    characterId: "char-chair",
  });
}

function usBoard(): SeatState[] {
  return [
    playerChair(),
    seat("seat-2"),
    seat("seat-3"),
    seat("seat-4"),
    seat("seat-5"),
    seat("seat-6"),
    seat("seat-7"),
  ];
}

function vacantSeat(seatId: string): SeatState {
  return seat(seatId, { occupantType: "vacant", characterId: null, termExpiresAtTurn: null });
}

/** A voting meeting with all 6 NPP seats agreeing on a hike. */
function nppMajorityMeeting(openedTurn: number): MeetingState {
  return {
    meetingId: `US-m${openedTurn}`,
    openedAtTurn: openedTurn,
    motion: "hike",
    proposedDelta: 0.5,
    status: "voting",
    ballots: ["seat-2", "seat-3", "seat-4", "seat-5", "seat-6", "seat-7"].map((seatId) => ({
      seatId,
      vote: "hike" as const,
      auto: true,
    })),
    resolvesOnTurn: openedTurn + 24,
    playerVoteDeadlineMs: NOW + DAY,
  };
}

function baseState(overrides: Partial<JurisdictionState> = {}): JurisdictionState {
  return {
    institutionId: "US",
    currency: "USD",
    memberCountryIds: ["US"],
    anchorCountryId: "US",
    committeeBank: true,
    governmentControlled: false,
    primeRate: 5,
    chairInfamy: 0,
    board: usBoard(),
    activeMeeting: null,
    rateChangesThisTerm: 0,
    termStartedAtTurn: 100,
    lastMeetingTurn: 100,
    lastRateChangeTurn: null,
    chairCharacterId: "char-chair",
    controlsLocked: false,
    chairSelectionPending: false,
    fxCommitment: null,
    commandEconomy: false,
    lastVacancyNoticeAtTurn: null,
    ...overrides,
  };
}

function turnStart(state: JurisdictionState, turn: number, macro: MacroInputs | undefined = MACRO) {
  return decideGovernance(
    state,
    { type: "turn_start", turn, now: NOW, macro, countryId: "US" },
    SYSTEM,
    clock(turn)
  );
}

describe("majorityNeeded", () => {
  it("counts only seated governors on a board with vacancies", () => {
    const board = [
      playerChair(),
      seat("seat-2"),
      seat("seat-3"),
      seat("seat-4"),
      seat("seat-5"),
      vacantSeat("seat-6"),
      vacantSeat("seat-7"),
    ];

    expect(majorityNeeded(board)).toBe(3);
  });
});

describe("cadence", () => {
  it("opens a meeting when due and the board can carry a motion", () => {
    const decision = turnStart(baseState(), 108);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting?.status).toBe("voting");
    expect(decision.next.activeMeeting?.openedAtTurn).toBe(108);
    expect(decision.next.activeMeeting?.resolvesOnTurn).toBe(132);
    expect(decision.next.lastMeetingTurn).toBe(108);
    expect(decision.transition.set.lastFomcMeetingTurn).toBe(108);
    const kinds = decision.transition.events.map((e) => `${e.kind}:${e.command}`);
    expect(kinds).toContain("meeting.transitioned:monetary.meeting.open");
  });

  it("does not open before the interval elapses", () => {
    const decision = turnStart(baseState(), 104);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    expect(decision.transition.set.activeFomcMeeting).toBeUndefined();
  });

  it("never resolves a meeting on the turn it opened", () => {
    const decision = turnStart(baseState({ lastMeetingTurn: 100 }), 108);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting?.status).toBe("voting");
    expect(decision.transition.set.meetingHistoryAppend).toBeUndefined();
    expect(decision.transition.set.primeRate).toBeUndefined();
  });
});

describe("vote window and deadlines", () => {
  it("resolves an irreversible majority on the next turn despite a player no-show", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(108), lastMeetingTurn: 108 });
    const decision = turnStart(state, 109);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    const resolved = readResolvedMeeting(decision.transition.set.meetingHistoryAppend);
    expect(resolved?.result).toBe("passed");
    expect(resolved?.resolvedAtTurn).toBe(109);
    expect(decision.next.primeRate).toBe(5.5);
    expect(decision.next.rateChangesThisTerm).toBe(1);
  });

  it("resolves an irreversible failure without waiting for a player no-show", () => {
    const meeting = nppMajorityMeeting(108);
    meeting.ballots = meeting.ballots.map((ballot, index) => ({
      ...ballot,
      vote: index < 4 ? "cut" : "hike",
    }));
    const decision = turnStart(baseState({ activeMeeting: meeting, lastMeetingTurn: 108 }), 109);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    const resolved = readResolvedMeeting(decision.transition.set.meetingHistoryAppend);
    expect(resolved?.result).toBe("failed");
    expect(decision.transition.set.primeRate).toBeUndefined();
    expect(decision.next.rateChangesThisTerm).toBe(0);
  });

  it("preserves the full voting window when the missing player's ballot can decide the motion", () => {
    const meeting = nppMajorityMeeting(108);
    meeting.ballots = meeting.ballots.map((ballot, index) => ({
      ...ballot,
      vote: index < 3 ? "hike" : "cut",
    }));
    const state = baseState({ activeMeeting: meeting, lastMeetingTurn: 108 });
    const pending = turnStart(state, 109);
    expect(pending.allowed).toBe(true);
    if (!pending.allowed) return;
    expect(pending.next.activeMeeting?.status).toBe("voting");
    expect(pending.transition.set.meetingHistoryAppend).toBeUndefined();
    const deadline = turnStart(pending.next, 132);
    expect(deadline.allowed).toBe(true);
    if (!deadline.allowed) return;
    expect(deadline.next.activeMeeting).toBeNull();
    const resolved = readResolvedMeeting(deadline.transition.set.meetingHistoryAppend);
    expect(resolved?.result).toBe("failed");
    expect(deadline.transition.set.primeRate).toBeUndefined();
  });

  it("resolves an undecided motion on the next turn when no seated player is left to vote", () => {
    // 1991 live world: a vacant chair, three vacant seats and four NPPs split
    // 3-2 on "hold". Nobody else can vote, so waiting out the window only froze
    // the rate.
    const board = [
      vacantSeat("seat-1"),
      vacantSeat("seat-2"),
      vacantSeat("seat-3"),
      seat("seat-4"),
      seat("seat-5"),
      seat("seat-6"),
      seat("seat-7"),
    ];
    const meeting: MeetingState = {
      ...nppMajorityMeeting(108),
      motion: "hold",
      proposedDelta: 0,
      ballots: [
        { seatId: "seat-4", vote: "hold", auto: true },
        { seatId: "seat-5", vote: "cut", auto: true },
        { seatId: "seat-6", vote: "hold", auto: true },
        { seatId: "seat-7", vote: "cut", auto: true },
      ],
    };
    const decision = turnStart(
      baseState({ board, chairCharacterId: null, activeMeeting: meeting, lastMeetingTurn: 108 }),
      109
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    const resolved = readResolvedMeeting(decision.transition.set.meetingHistoryAppend);
    expect(resolved?.result).toBe("failed");
    expect(resolved?.resolvedAtTurn).toBe(109);
  });

  it("opens the next meeting on the regular interval once an all-NPP meeting resolves", () => {
    const board = [
      vacantSeat("seat-1"),
      seat("seat-2"),
      seat("seat-3"),
      seat("seat-4"),
      seat("seat-5"),
    ];
    const opened = turnStart(
      baseState({ board, chairCharacterId: null, lastMeetingTurn: 100 }),
      108
    );
    expect(opened.allowed).toBe(true);
    if (!opened.allowed) return;
    expect(opened.next.activeMeeting?.openedAtTurn).toBe(108);
    const resolved = turnStart(opened.next, 109);
    expect(resolved.allowed).toBe(true);
    if (!resolved.allowed) return;
    expect(resolved.next.activeMeeting).toBeNull();
    const reopened = turnStart(resolved.next, 116);
    expect(reopened.allowed).toBe(true);
    if (!reopened.allowed) return;
    expect(reopened.next.activeMeeting?.openedAtTurn).toBe(116);
  });

  it("force-resolves at the deadline with the no-show abstaining", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(108), lastMeetingTurn: 108 });
    const decision = turnStart(state, 132);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    expect(decision.transition.set.activeFomcMeeting).toBeNull();
    expect(decision.next.primeRate).toBe(5.5);
    expect(decision.next.rateChangesThisTerm).toBe(1);
    const kinds = decision.transition.events.map((e) => e.kind);
    expect(kinds).toContain("meeting.transitioned");
    expect(kinds).toContain("policy.rate_changed");
  });

  it("refuses a resolve command on the opening turn", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(108), lastMeetingTurn: 108 });
    const decision = decideGovernance(
      state,
      { type: "resolve_meeting", countryId: "US" },
      SYSTEM,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("too-early");
  });

  it("refuses a ballot after the deadline", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(100), lastMeetingTurn: 100 });
    const decision = decideGovernance(
      state,
      { type: "cast_ballot", seatId: "seat-1", vote: "hike", countryId: "US" },
      { kind: "governor", seatId: "seat-1", characterId: "char-chair", countryId: "US" },
      clock(125)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("deadline-passed");
  });

  it("resolves when the last pending player ballots", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(108), lastMeetingTurn: 108 });
    const decision = decideGovernance(
      state,
      { type: "cast_ballot", seatId: "seat-1", vote: "cut", countryId: "US" },
      { kind: "governor", seatId: "seat-1", characterId: "char-chair", countryId: "US" },
      clock(109)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    expect(decision.next.primeRate).toBe(5.5);
    const voted = decision.transition.events.find((e) => e.kind === "meeting.voted");
    expect(voted?.outcome).toBe("ok");
  });

  it("keeps the meeting open while another player seat is still pending", () => {
    const board = [
      ...usBoard(),
      seat("seat-8", { occupantType: "player", characterId: "char-other" }),
    ];
    const meeting = nppMajorityMeeting(108);
    // 2 hike vs 4 cut among NPPs: after chair votes hike (3-4), seat-8 can tie 4-4 (chair wins) or defeat 3-5.
    meeting.ballots = meeting.ballots.map((ballot, index) => ({
      ...ballot,
      vote: index < 2 ? "hike" : "cut",
    }));
    const state = baseState({
      board,
      activeMeeting: meeting,
      lastMeetingTurn: 108,
    });
    const decision = decideGovernance(
      state,
      { type: "cast_ballot", seatId: "seat-1", vote: "hike", countryId: "US" },
      { kind: "governor", seatId: "seat-1", characterId: "char-chair", countryId: "US" },
      clock(109)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting?.status).toBe("voting");
    expect(decision.transition.set.primeRate).toBeUndefined();
  });

  it("passes the chair's policy at deadline when all other player governors abstain", () => {
    const board = [
      playerChair(),
      seat("seat-2", { occupantType: "player", characterId: "char-g2" }),
      seat("seat-3", { occupantType: "player", characterId: "char-g3" }),
      seat("seat-4", { occupantType: "player", characterId: "char-g4" }),
      seat("seat-5", { occupantType: "player", characterId: "char-g5" }),
      seat("seat-6", { occupantType: "player", characterId: "char-g6" }),
      seat("seat-7", { occupantType: "player", characterId: "char-g7" }),
    ];
    const meeting: MeetingState = {
      ...nppMajorityMeeting(108),
      motion: "hold",
      proposedDelta: 0,
      ballots: [],
    };
    const tabled = decideGovernance(
      baseState({ board, activeMeeting: meeting, lastMeetingTurn: 108 }),
      { type: "set_motion", motion: "hike", delta: 0.5, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(tabled.allowed).toBe(true);
    if (!tabled.allowed) return;
    // Still waits for other player governors until deadline.
    const midWindow = turnStart(tabled.next, 109);
    expect(midWindow.allowed).toBe(true);
    if (!midWindow.allowed) return;
    expect(midWindow.next.activeMeeting?.status).toBe("voting");

    // At deadline, 6 no-shows abstain; chair's 1-0 motion passes.
    const atDeadline = turnStart(midWindow.next, 132);
    expect(atDeadline.allowed).toBe(true);
    if (!atDeadline.allowed) return;
    expect(atDeadline.next.activeMeeting).toBeNull();
    expect(readResolvedMeeting(atDeadline.transition.set.meetingHistoryAppend)?.result).toBe(
      "passed"
    );
    expect(atDeadline.next.primeRate).toBe(5.5);
  });

  it("fails the chair's motion when active opponents outvote the chair despite abstentions", () => {
    const board = [
      playerChair(),
      seat("seat-2", { occupantType: "player", characterId: "char-g2" }),
      seat("seat-3", { occupantType: "player", characterId: "char-g3" }),
      seat("seat-4", { occupantType: "player", characterId: "char-g4" }),
      seat("seat-5", { occupantType: "player", characterId: "char-g5" }),
    ];
    const meeting: MeetingState = {
      ...nppMajorityMeeting(108),
      motion: "hike",
      proposedDelta: 0.5,
      ballots: [
        { seatId: "seat-1", vote: "hike", auto: false },
        { seatId: "seat-2", vote: "hold", auto: false },
        { seatId: "seat-3", vote: "cut", auto: false },
      ],
    };
    const atDeadline = turnStart(
      baseState({ board, activeMeeting: meeting, lastMeetingTurn: 108 }),
      132
    );
    expect(atDeadline.allowed).toBe(true);
    if (!atDeadline.allowed) return;
    expect(readResolvedMeeting(atDeadline.transition.set.meetingHistoryAppend)?.result).toBe(
      "failed"
    );
    expect(atDeadline.next.primeRate).toBe(5);
  });
});

describe("ballots from vacated seats (ticket #1463)", () => {
  function splitMeeting(): MeetingState {
    // seat-3 hold, seat-4 cut, seat-5 hold, seat-6 cut, seat-7 hold, chair cut.
    const votes: Record<string, "hold" | "cut"> = {
      "seat-1": "cut",
      "seat-3": "hold",
      "seat-4": "cut",
      "seat-5": "hold",
      "seat-6": "cut",
      "seat-7": "hold",
    };
    return {
      meetingId: "US-m75",
      openedAtTurn: 75,
      motion: "hold",
      proposedDelta: 0,
      status: "voting",
      ballots: Object.entries(votes).map(([seatId, vote]) => ({
        seatId,
        vote,
        auto: seatId !== "seat-1",
      })),
      resolvesOnTurn: 99,
      playerVoteDeadlineMs: NOW + DAY,
    };
  }

  it("does not count a ballot left behind by a seat that is now vacant", () => {
    const meeting = splitMeeting();
    // Stale seat-3 hold gave a 3-2 edge over cut; dropping it leaves a 2-2 tie
    // with the chair opposing, which fails.
    const board = usBoard().map((s) => (s.seatId === "seat-3" ? vacantSeat("seat-3") : s));
    const state = baseState({ board, activeMeeting: meeting, lastMeetingTurn: 75 });
    const decision = turnStart(state, 99);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    const resolved = readResolvedMeeting(decision.transition.set.meetingHistoryAppend);
    expect(resolved?.result).toBe("failed");
  });

  it("drops the ballot when a seat expires mid-meeting", () => {
    const board = usBoard().map((s) =>
      s.seatId === "seat-3" ? { ...s, termExpiresAtTurn: 80 } : s
    );
    // Chair has not voted yet, so the meeting stays open after seat-3 expires.
    const meeting = splitMeeting();
    meeting.ballots = meeting.ballots.filter((b) => b.seatId !== "seat-1");
    const state = baseState({ board, activeMeeting: meeting, lastMeetingTurn: 75 });
    const decision = turnStart(state, 80);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    const ballots = decision.next.activeMeeting?.ballots ?? [];
    expect(ballots.map((b) => b.seatId)).not.toContain("seat-3");
    expect(ballots).toHaveLength(4);
  });

  it("seatedBallots ignores vacant seats and duplicate seat ballots", () => {
    const board = [seat("a"), vacantSeat("b"), seat("c")];
    const kept = seatedBallots(
      [
        { seatId: "a", vote: "hold" },
        { seatId: "b", vote: "hold" },
        { seatId: "a", vote: "cut" },
        { seatId: "c", vote: "cut" },
      ],
      board
    );
    expect(kept.map((b) => `${b.seatId}:${b.vote}`)).toEqual(["a:hold", "c:cut"]);
  });
});

describe("dead board", () => {
  function deadBoardState(): JurisdictionState {
    return baseState({
      board: Array.from({ length: 7 }, (_, index) => vacantSeat(`seat-${index + 1}`)),
    });
  }

  it("opens no meeting when the board cannot carry a motion", () => {
    const decision = turnStart(deadBoardState(), 108);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
    expect(decision.transition.set.lastFomcMeetingTurn).toBeUndefined();
  });

  it("lets the only seated chair carry a motion with their own vote", () => {
    const board = [
      playerChair(),
      ...Array.from({ length: 6 }, (_, index) => vacantSeat(`seat-${index + 2}`)),
    ];
    const opened = turnStart(baseState({ board }), 108);
    expect(opened.allowed).toBe(true);
    if (!opened.allowed) return;
    expect(opened.next.activeMeeting?.motion).toBe("hike");

    const voted = decideGovernance(
      opened.next,
      { type: "cast_ballot", seatId: "seat-1", vote: "hike", countryId: "US" },
      { kind: "governor", seatId: "seat-1", characterId: "char-chair", countryId: "US" },
      clock(109)
    );
    expect(voted.allowed).toBe(true);
    if (!voted.allowed) return;
    expect(readResolvedMeeting(voted.transition.set.meetingHistoryAppend)?.result).toBe("passed");
  });

  it("gives the chair fallback authority on a dead board", () => {
    const decision = decideGovernance(
      deadBoardState(),
      { type: "set_rate", rate: 4.75, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.primeRate).toBe(4.75);
    expect(decision.next.rateChangesThisTerm).toBe(1);
  });
});

describe("term rollover and caps", () => {
  it("resets the per-term budget when the term elapses", () => {
    const decision = turnStart(
      baseState({ termStartedAtTurn: 100, rateChangesThisTerm: 16, lastMeetingTurn: 300 }),
      292
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.termStartedAtTurn).toBe(292);
    expect(decision.next.rateChangesThisTerm).toBe(0);
  });

  it("refuses a direct set once the term budget is spent", () => {
    const decision = decideGovernance(
      baseState({ board: [], rateChangesThisTerm: 16 }),
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("term-cap");
  });

  it("refuses a direct set on cooldown", () => {
    const decision = decideGovernance(
      baseState({ board: [], lastRateChangeTurn: 105 }),
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("cooldown");
  });

  it("refuses hikes beyond the delta cap and cuts beyond the cut cap", () => {
    const hike = decideGovernance(
      baseState({ board: [] }),
      { type: "set_rate", rate: 6, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(hike.allowed).toBe(false);
    if (hike.allowed) return;
    expect(hike.reason).toBe("delta-hike");

    const cut = decideGovernance(
      baseState({ board: [] }),
      { type: "set_rate", rate: 3, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(cut.allowed).toBe(false);
    if (cut.allowed) return;
    expect(cut.reason).toBe("delta-cut");
  });

  it("widens the hike cap for a chair when inflation is 5pp over target", () => {
    const ask = (rate: number, inflationGap: number | null) =>
      decideGovernance(
        baseState({ board: [], inflationGap }),
        { type: "set_rate", rate, countryId: "US" },
        CHAIR,
        clock(108)
      );
    const wide = ask(8, 6);
    expect(wide.allowed).toBe(true);
    if (wide.allowed) {
      expect(wide.next.primeRate).toBe(8);
      // Hikes never carry scrutiny, however large.
      expect(wide.next.chairInfamy).toBe(baseState().chairInfamy);
    }
    const tooFar = ask(8.25, 6);
    expect(tooFar.allowed).toBe(false);
    if (!tooFar.allowed) expect(tooFar.reason).toBe("delta-hike");
    // Just under the threshold, and with no inflation data, the ordinary cap holds.
    for (const gap of [4.9, null]) {
      const refused = ask(7, gap);
      expect(refused.allowed).toBe(false);
      if (!refused.allowed) expect(refused.reason).toBe("delta-hike");
    }
  });

  it("applies the widened hike cap to the government rate setter too", () => {
    const decision = decideGovernance(
      baseState({ board: [], governmentControlled: true, inflationGap: 12 }),
      { type: "set_rate", rate: 8, countryId: "US" },
      GOVERNMENT,
      clock(108)
    );
    expect(decision.allowed).toBe(true);
  });

  it("leaves the cut cap alone when inflation is high", () => {
    const decision = decideGovernance(
      baseState({ board: [], inflationGap: 12 }),
      { type: "set_rate", rate: 3, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toBe("delta-cut");
  });

  it("widens the offered rate grid with the hike cap", () => {
    const narrow = normalizedRateChoices(baseState({ primeRate: 4, inflationGap: 1 }));
    const wide = normalizedRateChoices(baseState({ primeRate: 4, inflationGap: 8 }));
    expect(Math.max(...narrow)).toBe(4.75);
    expect(Math.max(...wide)).toBe(7);
    expect(Math.min(...wide)).toBe(Math.min(...narrow));
  });

  it("applies aggressive-cut scrutiny to an oversized cut", () => {
    const decision = decideGovernance(
      baseState({ board: [], chairInfamy: 5 }),
      { type: "set_rate", rate: 3.5, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.primeRate).toBe(3.5);
    expect(decision.next.chairInfamy).toBe(15);
    const event = decision.transition.events.find((e) => e.kind === "policy.rate_changed");
    expect(event?.meta?.scrutinyApplied).toBe(true);
  });

  it("widens the cut cap up to -12pp without aggressive-cut scrutiny when unwinding extreme post-crisis rates", () => {
    // Canada at 29% prime in -6% deflation (gap -8, neutral 2.75% -> restrictive excess 34.25pp).
    const state = baseState({
      board: [],
      primeRate: 29,
      chairInfamy: 40,
      inflationGap: -8,
      neutralRate: 2.75,
      lastRateChangeTurn: 106,
    });
    // Cooldown shortens to 2 turns, so turn 108 (2 turns after 106) is allowed.
    const allowedCut = decideGovernance(
      state,
      { type: "set_rate", rate: 17, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(allowedCut.allowed).toBe(true);
    if (!allowedCut.allowed) return;
    expect(allowedCut.next.primeRate).toBe(17);
    expect(allowedCut.next.chairInfamy).toBe(40);
    const event = allowedCut.transition.events.find((e) => e.kind === "policy.rate_changed");
    expect(event?.meta?.scrutinyApplied).toBe(false);

    // Exceeding the -12pp tier is still rejected with delta-cut.
    const tooDeep = decideGovernance(
      state,
      { type: "set_rate", rate: 16.75, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(tooDeep.allowed).toBe(false);
    if (!tooDeep.allowed) expect(tooDeep.reason).toBe("delta-cut");

    // Rate grid reflects the widened floor (17.00%..29.75%).
    const choices = normalizedRateChoices(state);
    expect(Math.min(...choices)).toBe(17);
    expect(Math.max(...choices)).toBe(29.75);
  });
});

describe("authority", () => {
  it("lets the chair set the rate directly and opens no meetings when the FOMC is disabled", () => {
    const state = baseState({ committeeBank: false, lastMeetingTurn: 100 });
    const rate = decideGovernance(
      state,
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(rate.allowed).toBe(true);
    if (rate.allowed) {
      expect(rate.next.primeRate).toBe(5.25);
      expect(rate.next.rateChangesThisTerm).toBe(1);
    }

    const turn = turnStart(state, 108);
    expect(turn.allowed).toBe(true);
    if (turn.allowed) {
      expect(turn.next.activeMeeting).toBeNull();
      expect(turn.transition.set.lastFomcMeetingTurn).toBeUndefined();
    }
  });

  it("keeps the rate cooldown when the FOMC is disabled", () => {
    const decision = decideGovernance(
      baseState({ committeeBank: false, lastRateChangeTurn: 105 }),
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toBe("cooldown");
  });

  it("refuses a chair direct set while a functional committee sits", () => {
    const decision = decideGovernance(
      baseState(),
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("committee-decides");
  });

  it("lets the government set the rate on a government-controlled bank", () => {
    const state = baseState({
      institutionId: "UK",
      memberCountryIds: ["UK", "SCO", "WAL"],
      anchorCountryId: "UK",
      committeeBank: false,
      governmentControlled: true,
      board: [],
    });
    const gov = decideGovernance(
      state,
      { type: "set_rate", rate: 4.75, countryId: "UK" },
      GOVERNMENT,
      clock(108)
    );
    expect(gov.allowed).toBe(true);
    if (!gov.allowed) return;
    expect(gov.next.primeRate).toBe(4.75);
    const event = gov.transition.events.find((e) => e.kind === "policy.rate_changed");
    expect(event?.meta?.interferenceApplied).toBe(true);

    const chair = decideGovernance(
      state,
      { type: "set_rate", rate: 4.75, countryId: "UK" },
      CHAIR,
      clock(108)
    );
    expect(chair.allowed).toBe(false);
    if (chair.allowed) return;
    expect(chair.reason).toBe("not-authorized");
  });

  it("holds no meetings on a government-controlled bank", () => {
    const decision = turnStart(
      baseState({ governmentControlled: true, lastMeetingTurn: 100 }),
      108
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.activeMeeting).toBeNull();
  });

  it.each(["cast_ballot", "resolve_meeting", "meeting_deadline"] as const)(
    "refuses %s on an existing meeting after independence is revoked",
    (type) => {
      const state = baseState({
        governmentControlled: true,
        activeMeeting: nppMajorityMeeting(100),
      });
      const command =
        type === "cast_ballot"
          ? { type, seatId: "seat-1", vote: "hike" as const, countryId: "US" }
          : type === "resolve_meeting"
            ? { type, force: true, countryId: "US" }
            : { type, turn: 124, now: NOW + DAY, countryId: "US" };

      const decision = decideGovernance(state, command, CHAIR, clock(108));

      expect(decision).toMatchObject({ allowed: false, reason: "government-controlled" });
      expect(state.primeRate).toBe(5);
    }
  );

  it("lets an admin override a seated committee, spending a term move", () => {
    const decision = decideGovernance(
      baseState({ rateChangesThisTerm: 3 }),
      { type: "set_rate", rate: 5.25, countryId: "US" },
      ADMIN,
      clock(108)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.primeRate).toBe(5.25);
    expect(decision.next.rateChangesThisTerm).toBe(4);
  });

  it("refuses commands from outside the jurisdiction membership", () => {
    const decision = decideGovernance(
      baseState(),
      { type: "set_rate", rate: 5.25, countryId: "DE" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("not-member");
  });

  it("refuses committee actions for non-committee institutions", () => {
    const state = baseState({ institutionId: "ECB", committeeBank: false, board: [] });
    const open = decideGovernance(
      state,
      { type: "open_meeting", macro: MACRO },
      SYSTEM,
      clock(108)
    );
    expect(open.allowed).toBe(false);
    if (open.allowed) return;
    expect(open.reason).toBe("no-committee");

    const ballot = decideGovernance(
      state,
      { type: "cast_ballot", seatId: "seat-1", vote: "hike" },
      SYSTEM,
      clock(108)
    );
    expect(ballot.allowed).toBe(false);
    if (ballot.allowed) return;
    expect(ballot.reason).toBe("no-committee");
  });
});

describe("seats and vacancies", () => {
  it("vacates the expired chair without enabling automatic selection", () => {
    const board = [
      seat("seat-1", { isChair: true, termExpiresAtTurn: 109 }),
      seat("seat-2", { termExpiresAtTurn: 900 }),
    ];
    const decision = turnStart(baseState({ board, lastMeetingTurn: 108 }), 109);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    const chair = decision.next.board.find((s) => s.isChair);
    expect(chair?.occupantType).toBe("vacant");
    expect(chair?.termExpiresAtTurn).toBeNull();
    expect(decision.transition.set.vacancyAwaitingAutomaticSelection).toBe(false);
    expect(decision.transition.set.chairMode).toBe("character");
    expect(decision.transition.set.chairCharacterId).toBeNull();
  });

  it("does not re-flag a vacancy while a player offer is pending", () => {
    const board = [
      seat("seat-1", { isChair: true, termExpiresAtTurn: 109 }),
      seat("seat-2", { termExpiresAtTurn: 900 }),
    ];
    const decision = turnStart(
      baseState({ board, lastMeetingTurn: 108, chairSelectionPending: true }),
      109
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.transition.set.vacancyAwaitingAutomaticSelection).toBe(false);
  });

  it("notifies once on new vacancies and throttles repeats", () => {
    const board = [playerChair(), vacantSeat("seat-2")];
    const first = turnStart(baseState({ board, lastMeetingTurn: 108 }), 109);
    expect(first.allowed).toBe(true);
    if (!first.allowed) return;
    expect(first.transition.notifications).toHaveLength(1);
    expect(first.transition.notifications[0].kind).toBe("vacancy_notice");
    expect(first.transition.set.lastFomcVacancyNoticeAtTurn).toBe(109);

    const second = turnStart({ ...first.next, lastMeetingTurn: 109, activeMeeting: null }, 110);
    expect(second.allowed).toBe(true);
    if (!second.allowed) return;
    expect(second.transition.notifications).toHaveLength(0);
  });

  it("waits while a nomination is before the Senate", () => {
    const board = [playerChair(), vacantSeat("seat-2")];
    const state = baseState({ board, lastMeetingTurn: 108 });
    const decision = decideGovernance(
      state,
      { type: "turn_start", turn: 109, now: NOW, macro: MACRO, hasActiveNomination: true },
      SYSTEM,
      clock(109)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.transition.notifications).toHaveLength(0);
  });
});

describe("replay and grid", () => {
  it("refuses the same ballot twice with an already reason", () => {
    const meeting = nppMajorityMeeting(108);
    meeting.ballots = meeting.ballots.map((ballot, index) => ({
      ...ballot,
      vote: index < 2 ? "hike" : "cut",
    }));
    const state = baseState({ activeMeeting: meeting, lastMeetingTurn: 108 });
    const actor = {
      kind: "governor",
      seatId: "seat-1",
      characterId: "char-chair",
      countryId: "US",
    } as const;
    const first = decideGovernance(
      {
        ...state,
        board: [
          ...state.board,
          seat("seat-8", { occupantType: "player", characterId: "char-other" }),
        ],
      },
      { type: "cast_ballot", seatId: "seat-1", vote: "hike", countryId: "US" },
      actor,
      clock(109)
    );
    expect(first.allowed).toBe(true);
    if (!first.allowed) return;
    const second = decideGovernance(
      first.next,
      { type: "cast_ballot", seatId: "seat-1", vote: "hike", countryId: "US" },
      actor,
      clock(109)
    );
    expect(second.allowed).toBe(false);
    if (second.allowed) return;
    expect(second.reason).toContain("already");
  });

  it("refuses a repeat set at the current rate with an already reason", () => {
    const state = baseState({ board: [] });
    const first = decideGovernance(
      state,
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(first.allowed).toBe(true);
    if (!first.allowed) return;
    const second = decideGovernance(
      first.next,
      { type: "set_rate", rate: 5.25, countryId: "US" },
      CHAIR,
      clock(114)
    );
    expect(second.allowed).toBe(false);
    if (second.allowed) return;
    expect(second.reason).toContain("already");
  });

  it("refuses a second resolve with an already reason", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(100), lastMeetingTurn: 100 });
    const atDeadline = turnStart(state, 124);
    expect(atDeadline.allowed).toBe(true);
    if (!atDeadline.allowed) return;
    expect(atDeadline.next.activeMeeting).toBeNull();
    const again = decideGovernance(
      atDeadline.next,
      { type: "resolve_meeting", countryId: "US" },
      SYSTEM,
      clock(125)
    );
    expect(again.allowed).toBe(false);
    if (again.allowed) return;
    expect(again.reason).toContain("already");
  });

  it("accepts a valid on-grid action on a bank with an off-grid stored rate", () => {
    const decision = decideGovernance(
      baseState({ board: [], primeRate: 4.1 }),
      { type: "set_rate", rate: 4.25, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.primeRate).toBe(4.25);
  });

  it("snaps committee moves onto the grid", () => {
    const state = baseState({
      primeRate: 4.13,
      activeMeeting: nppMajorityMeeting(100),
      lastMeetingTurn: 100,
    });
    const decision = turnStart(state, 124);
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) return;
    expect(decision.next.primeRate).toBe(4.75);
  });
});

describe("allowedActionsFor", () => {
  it("reports command economy before a live committee for direct rate actions", () => {
    const state = baseState({ commandEconomy: true });
    const decision = decideGovernance(
      state,
      { type: "set_rate", rate: 4.75, countryId: "US" },
      CHAIR,
      clock(108)
    );
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe("command-economy");

    const view = allowedActionsFor(state, CHAIR, clock(108));
    expect(view.actions.find((action) => action.action === "set_rate")).toMatchObject({
      allowed: false,
      reason: expect.stringMatching(/command economy/i),
    });
  });

  it.each([
    { lastRateChangeTurn: 107 },
    { rateChangesThisTerm: RATE_CHANGES_PER_TERM },
    { commandEconomy: true },
    { fxCommitment: { regime: "peg" as const, capitalControls: false } },
  ])("applies rate restrictions to the government: %j", (restriction) => {
    const state = baseState({
      institutionId: "UK",
      memberCountryIds: ["UK"],
      anchorCountryId: "UK",
      governmentControlled: true,
      ...restriction,
    });
    const view = allowedActionsFor(state, GOVERNMENT, clock(108));
    expect(view.actions.find((action) => action.action === "set_rate")?.allowed).toBe(false);
    expect(
      decideGovernance(state, { type: "set_rate", rate: 5.25 }, GOVERNMENT, clock(108)).allowed
    ).toBe(false);
  });

  it("hides ballot and resolution actions when an existing committee becomes dormant", () => {
    const view = allowedActionsFor(
      baseState({ governmentControlled: true, activeMeeting: nppMajorityMeeting(100) }),
      { ...CHAIR, seatId: "seat-1" },
      clock(108)
    );
    for (const action of ["open_meeting", "cast_ballot", "resolve_meeting"]) {
      expect(view.actions.find((item) => item.action === action)).toMatchObject({
        allowed: false,
        reason: expect.stringMatching(/government/),
      });
    }
  });

  it("lists every action with reasons, the next deadline and rate choices", () => {
    const state = baseState({ activeMeeting: nppMajorityMeeting(108), lastMeetingTurn: 108 });
    const view = allowedActionsFor(
      state,
      { kind: "governor", seatId: "seat-1", characterId: "char-chair", countryId: "US" },
      clock(109)
    );
    expect(view.actions.map((a) => a.action).sort()).toEqual(
      ["cast_ballot", "open_meeting", "resolve_meeting", "set_motion", "set_rate"].sort()
    );
    const ballot = view.actions.find((a) => a.action === "cast_ballot");
    expect(ballot?.allowed).toBe(true);
    expect(ballot?.deadlineTurn).toBe(132);
    const setRate = view.actions.find((a) => a.action === "set_rate");
    expect(setRate?.allowed).toBe(false);
    expect(setRate?.reason).toBeTruthy();
    expect(view.nextDeadline).toEqual({ turn: 132, kind: "meeting_deadline" });
    expect(view.normalizedRateChoices.length).toBeGreaterThan(0);
    expect(view.primeRateOnGrid).toBe(5);
  });

  it("reports the cadence deadline when no meeting is active", () => {
    const view = allowedActionsFor(baseState({ lastMeetingTurn: 100 }), CHAIR, clock(104));
    expect(view.nextDeadline).toEqual({ turn: 108, kind: "cadence" });
  });

  it("refuses everything for a non-member viewpoint", () => {
    const view = allowedActionsFor(baseState(), { kind: "chair", countryId: "DE" }, clock(108));
    expect(view.actions.every((a) => !a.allowed)).toBe(true);
  });

  it("builds rate choices from the snapped stored rate", () => {
    const choices = normalizedRateChoices(baseState({ primeRate: 4.13 }));
    expect(choices).toContain(4.25);
    expect(choices.every((r) => Math.abs(r - 4.25) <= 1.75 + 1e-9)).toBe(true);
  });
});

describe("policy constraints at committee execution", () => {
  it.each([
    ["fx-committed", { fxCommitment: { regime: "peg", capitalControls: false } }],
    ["command-economy", { commandEconomy: true }],
    ["term-cap", { rateChangesThisTerm: RATE_CHANGES_PER_TERM }],
    ["cooldown", { lastRateChangeTurn: 123 }],
  ] as const)(
    "records a carried motion blocked by %s without changing the rate",
    (reason, policy) => {
      const meeting = nppMajorityMeeting(100);
      const state = baseState({ ...policy, activeMeeting: meeting });
      const decision = decideGovernance(
        state,
        { type: "resolve_meeting", force: true },
        SYSTEM,
        clock(124)
      );
      expect(decision.allowed).toBe(true);
      if (!decision.allowed) return;
      expect(decision.next.primeRate).toBe(5);
      expect(decision.transition.set.rateHistoryAppend).toBeUndefined();
      expect(decision.transition.set.meetingHistoryAppend).toMatchObject({
        result: "passed",
        executionOutcome: "blocked",
        executionBlockedReason: reason,
        ballots: meeting.ballots,
      });
      expect(decision.next.activeMeeting).toBeNull();
    }
  );
});

it("normalizes a carried move from an off-grid stored rate", () => {
  const decision = decideGovernance(
    baseState({
      primeRate: 4.1,
      activeMeeting: { ...nppMajorityMeeting(100), proposedDelta: 0.25 },
    }),
    { type: "resolve_meeting", force: true },
    SYSTEM,
    clock(124)
  );
  expect(decision.allowed).toBe(true);
  if (decision.allowed) expect(decision.next.primeRate).toBe(4.25);
});

it("uses the reset term budget when a meeting resolves on term rollover", () => {
  const decision = turnStart(
    baseState({
      termStartedAtTurn: 0,
      rateChangesThisTerm: RATE_CHANGES_PER_TERM,
      activeMeeting: nppMajorityMeeting(100),
    }),
    600
  );
  expect(decision.allowed).toBe(true);
  if (!decision.allowed) return;
  expect(decision.next.rateChangesThisTerm).toBe(1);
  expect(decision.next.primeRate).toBe(5.5);
});

it("allows a carried hold under an exchange-rate commitment", () => {
  const meeting = nppMajorityMeeting(100);
  meeting.motion = "hold";
  meeting.proposedDelta = 0;
  meeting.ballots = meeting.ballots.map((ballot) => ({ ...ballot, vote: "hold" }));
  const decision = decideGovernance(
    baseState({ activeMeeting: meeting, fxCommitment: { regime: "peg", capitalControls: false } }),
    { type: "resolve_meeting", force: true },
    SYSTEM,
    clock(124)
  );
  expect(decision.allowed).toBe(true);
  if (!decision.allowed) return;
  expect(decision.transition.set.meetingHistoryAppend).toMatchObject({
    result: "passed",
    executionOutcome: "not-required",
  });
  expect(decision.next.primeRate).toBe(5);
});

it.each([
  ["out-of-range", 100, 0.5],
  ["delta-hike", 5, 3.5],
  ["delta-cut", 5, -3],
] as const)("blocks a carried proposal violating %s", (reason, primeRate, proposedDelta) => {
  const meeting = nppMajorityMeeting(100);
  meeting.proposedDelta = proposedDelta;
  const decision = decideGovernance(
    baseState({ primeRate, activeMeeting: meeting }),
    { type: "resolve_meeting", force: true },
    SYSTEM,
    clock(124)
  );
  expect(decision.allowed).toBe(true);
  if (!decision.allowed) return;
  expect(decision.next.primeRate).toBe(primeRate);
  expect(decision.transition.set.meetingHistoryAppend).toMatchObject({
    executionOutcome: "blocked",
    executionBlockedReason: reason,
  });
});

describe("player chair sets the motion (ticket #1523)", () => {
  const T = 120;
  const open = (overrides: Partial<MeetingState> = {}) =>
    baseState({ activeMeeting: { ...nppMajorityMeeting(T), ...overrides } });

  it("replaces the automatic motion with the chair's cut, keeps NPP ballots, and records the chair's vote", () => {
    const d = decideGovernance(
      open(),
      { type: "set_motion", motion: "cut", delta: -0.5 },
      CHAIR,
      clock(T)
    );
    expect(d.allowed).toBe(true);
    if (!d.allowed) return;
    expect(d.next.activeMeeting?.motion).toBe("cut");
    expect(d.next.activeMeeting?.proposedDelta).toBe(-0.5);
    expect(d.next.activeMeeting?.ballots).toHaveLength(7);
    expect(d.next.activeMeeting?.ballots.find((b) => b.seatId === "seat-1")).toMatchObject({
      vote: "cut",
      auto: false,
    });
    expect(d.transition.set.activeFomcMeeting).toMatchObject({
      motion: "cut",
      proposedDelta: -0.5,
    });
  });

  it("sets a hold with zero delta", () => {
    const d = decideGovernance(open(), { type: "set_motion", motion: "hold" }, CHAIR, clock(T));
    expect(d.allowed && d.next.activeMeeting?.proposedDelta).toBe(0);
  });

  it("refuses anyone but the player chair", () => {
    const other: GovernanceActor = { kind: "governor", characterId: "char-x", countryId: "US" };
    const d = decideGovernance(open(), { type: "set_motion", motion: "hold" }, other, clock(T));
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.reason).toBe("not-chair");
  });

  it("refuses an NPP chair board", () => {
    const board = usBoard().map((s) =>
      s.isChair ? { ...s, occupantType: "npp" as const, characterId: null } : s
    );
    const state = baseState({ board, activeMeeting: nppMajorityMeeting(T) });
    const d = decideGovernance(state, { type: "set_motion", motion: "hold" }, CHAIR, clock(T));
    expect(d.allowed).toBe(false);
  });

  it("refuses once another player governor has balloted, while letting the chair revise before then", () => {
    const m = nppMajorityMeeting(T);
    const chairOnly = open({
      ballots: [...m.ballots, { seatId: "seat-1", vote: "hike", auto: false }],
    });
    const revised = decideGovernance(
      chairOnly,
      { type: "set_motion", motion: "cut", delta: -0.25 },
      CHAIR,
      clock(T)
    );
    expect(revised.allowed).toBe(true);
    if (revised.allowed) {
      expect(revised.next.activeMeeting?.ballots.find((b) => b.seatId === "seat-1")?.vote).toBe(
        "cut"
      );
    }

    const withOtherPlayer = open({
      ballots: [...m.ballots, { seatId: "seat-2", vote: "hike", auto: false }],
    });
    const d = decideGovernance(
      withOtherPlayer,
      { type: "set_motion", motion: "cut", delta: -0.25 },
      CHAIR,
      clock(T)
    );
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.reason).toBe("ballots-cast");
  });

  it("refuses a delta that is missing, off-grid, the wrong way or too large", () => {
    const cases: Array<[string, number | undefined, string]> = [
      ["hike", undefined, "invalid-rate"],
      ["hike", 0.1, "off-grid"],
      ["cut", 0.25, "wrong-direction"],
      ["hike", 5, "delta-hike"],
      ["cut", -10, "delta-cut"],
    ];
    for (const [motion, delta, reason] of cases) {
      const d = decideGovernance(
        open(),
        {
          type: "set_motion",
          motion: motion as "hike" | "cut",
          ...(delta !== undefined ? { delta } : {}),
        },
        CHAIR,
        clock(T)
      );
      expect(d.allowed).toBe(false);
      if (!d.allowed) expect(d.reason).toBe(reason);
    }
  });

  it("only allows a hold during cooldown or past the term cap", () => {
    const cooled = baseState({ activeMeeting: nppMajorityMeeting(T), lastRateChangeTurn: T - 1 });
    const hike = decideGovernance(
      cooled,
      { type: "set_motion", motion: "hike", delta: 0.25 },
      CHAIR,
      clock(T)
    );
    expect(hike.allowed).toBe(false);
    const capped = baseState({
      activeMeeting: nppMajorityMeeting(T),
      rateChangesThisTerm: RATE_CHANGES_PER_TERM,
    });
    expect(
      decideGovernance(capped, { type: "set_motion", motion: "cut", delta: -0.25 }, CHAIR, clock(T))
        .allowed
    ).toBe(false);
    expect(
      decideGovernance(capped, { type: "set_motion", motion: "hold" }, CHAIR, clock(T)).allowed
    ).toBe(true);
  });

  it("refuses without a voting meeting or after the window", () => {
    expect(
      decideGovernance(baseState(), { type: "set_motion", motion: "hold" }, CHAIR, clock(T)).allowed
    ).toBe(false);
    expect(
      decideGovernance(open(), { type: "set_motion", motion: "hold" }, CHAIR, clock(T, NOW + DAY))
        .allowed
    ).toBe(false);
  });

  it("passes the chair's motion when NPP preferences match it", () => {
    const set = decideGovernance(
      open({ motion: "hold", proposedDelta: 0 }),
      { type: "set_motion", motion: "hike", delta: 0.5 },
      CHAIR,
      clock(T)
    );
    expect(set.allowed).toBe(true);
    if (!set.allowed) return;
    const resolved = turnStart(set.next, T + 1);
    expect(resolved.allowed).toBe(true);
    if (resolved.allowed)
      expect(
        resolved.transition.events.some(
          (e) => e.kind === "policy.rate_changed" && e.outcome === "ok"
        )
      ).toBe(true);
  });

  it("offers the chair the motion control until another player ballots", () => {
    const actor: GovernanceActor = {
      kind: "chair",
      seatId: "seat-1",
      characterId: "char-chair",
      countryId: "US",
    };
    const motion = (state: JurisdictionState) =>
      allowedActionsFor(state, actor, clock(T)).actions.find((a) => a.action === "set_motion");
    expect(motion(open())?.allowed).toBe(true);
    const m = nppMajorityMeeting(T);
    expect(
      motion(open({ ballots: [...m.ballots, { seatId: "seat-1", vote: "hike", auto: false }] }))
        ?.allowed
    ).toBe(true);
    expect(
      motion(open({ ballots: [...m.ballots, { seatId: "seat-2", vote: "hike", auto: false }] }))
        ?.allowed
    ).toBe(false);
    const other = allowedActionsFor(
      open(),
      { kind: "governor", seatId: "seat-2", characterId: "char-x", countryId: "US" },
      clock(T)
    );
    expect(other.actions.find((a) => a.action === "set_motion")?.allowed).toBe(false);
  });
});

describe("motion policy explanations", () => {
  const turn = 243;
  const meetingState = (overrides: Partial<JurisdictionState> = {}, openedAtTurn = 240) =>
    baseState({
      primeRate: 0.5,
      rateChangesThisTerm: 3,
      lastRateChangeTurn: 213,
      activeMeeting: {
        ...nppMajorityMeeting(openedAtTurn),
        motion: "hold",
        proposedDelta: 0,
        ballots: [],
      },
      ...overrides,
    });
  const hike = { type: "set_motion", motion: "hike", delta: 0.5 } as const;

  it.each([
    ["peg", "The currency is pegged", "Float the currency"],
    ["band", "The currency is committed to an intervention band", "Cancel the band"],
  ] as const)(
    "explains the %s with open capital without changing the refusal",
    (regime, policy, escape) => {
      for (const openedAtTurn of [240, turn]) {
        const state = meetingState(
          { fxCommitment: { regime, capitalControls: false } },
          openedAtTurn
        );
        const before = structuredClone(state);
        expect(allowedActionsFor(state, CHAIR, clock(turn)).actions).toContainEqual(
          expect.objectContaining({ action: "set_motion", allowed: true })
        );
        const decision = decideGovernance(state, hike, CHAIR, clock(turn));
        expect(decision.allowed).toBe(false);
        if (decision.allowed) continue;
        expect(decision.reason).toBe("fx-committed");
        expect(decision.message).toContain(policy);
        expect(decision.message).toContain("capital account is open");
        expect(decision.message).toContain(`${escape} or impose capital controls`);
        expect(state).toEqual(before);
      }
    }
  );

  it.each([
    ["float/open", { regime: "float", capitalControls: false }],
    ["peg/controls", { regime: "peg", capitalControls: true }],
    ["legacy absent FX", null],
  ] as const)("still allows a valid hike with %s", (_name, fxCommitment) => {
    for (const openedAtTurn of [240, turn]) {
      const state = meetingState({ fxCommitment }, openedAtTurn);
      const decision = decideGovernance(state, hike, CHAIR, clock(turn));
      expect(decision.allowed).toBe(true);
      if (!decision.allowed) continue;
      expect(decision.next.activeMeeting).toMatchObject({ motion: "hike", proposedDelta: 0.5 });
      expect(decision.next.primeRate).toBe(0.5);
      expect(decision.next.rateChangesThisTerm).toBe(3);
      expect(decision.next.lastRateChangeTurn).toBe(213);
      expect(decision.next.fxCommitment).toEqual(fxCommitment);
      expect(Object.keys(decision.transition.set)).toEqual(["activeFomcMeeting"]);
    }
  });

  it.each(["peg", "band"] as const)("keeps hold behavior under a %s", (regime) => {
    const state = meetingState({
      fxCommitment: { regime, capitalControls: false },
      rateChangesThisTerm: RATE_CHANGES_PER_TERM,
      lastRateChangeTurn: turn - 1,
    });
    const hold = { type: "set_motion", motion: "hold" } as const;
    expect(decideGovernance(state, hold, CHAIR, clock(turn))).toMatchObject({
      allowed: false,
      reason: "already-motion",
    });
    state.activeMeeting = { ...nppMajorityMeeting(240), ballots: [] };
    const decision = decideGovernance(state, hold, CHAIR, clock(turn));
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.next.activeMeeting).toMatchObject({ motion: "hold", proposedDelta: 0 });
      expect(decision.next.primeRate).toBe(0.5);
    }
  });

  it("preserves earlier validation and execution refusal ordering", () => {
    const state = meetingState({ fxCommitment: { regime: "peg", capitalControls: false } });
    for (const [delta, reason] of [
      [0.1, "off-grid"],
      [-0.5, "wrong-direction"],
      [5, "delta-hike"],
    ] as const) {
      expect(decideGovernance(state, { ...hike, delta }, CHAIR, clock(turn))).toMatchObject({
        allowed: false,
        reason,
      });
    }
    expect(decideGovernance({ ...state, commandEconomy: true }, hike, CHAIR, clock(turn))).toEqual({
      allowed: false,
      reason: "command-economy",
      message: "The committee cannot move the rate by that much right now.",
    });
    for (const [overrides, reason] of [
      [{ rateChangesThisTerm: RATE_CHANGES_PER_TERM }, "term-cap"],
      [{ lastRateChangeTurn: turn - 1 }, "cooldown"],
    ] as const) {
      expect(decideGovernance(meetingState(overrides), hike, CHAIR, clock(turn))).toEqual({
        allowed: false,
        reason,
        message: "The committee cannot move the rate by that much right now.",
      });
    }
  });
});
