import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import {
  seatDesiredStep,
  directionFromStep,
  seatPreferredVote,
  proposeChairMotion,
  ballotAgrees,
  majorityThreshold,
  seatedCount,
  tallyMeeting,
  boardCanCarryMotions,
  FOMC_MOVE_THRESHOLD,
  type FomcMacroContext,
} from "./fomc";
import type { FomcBallot, FomcSeat, FomcVote } from "@/lib/db/types/centralBank";

// Neutral rate 4, target inflation 2. Vary inflation/growth to drive the rule.
function ctx(overrides: Partial<FomcMacroContext> = {}): FomcMacroContext {
  return {
    neutralRate: 4,
    inflationRate: 2,
    targetInflation: 2,
    gdpGrowth: 2,
    currentRate: 4,
    ...overrides,
  };
}

function ballot(seatId: string, vote: FomcVote, auto = true): FomcBallot {
  return { seatId, vote, auto, castAt: new Date(0) };
}

describe("directionFromStep deadband", () => {
  it("holds inside the threshold, moves outside it", () => {
    expect(directionFromStep(0)).toBe("hold");
    expect(directionFromStep(FOMC_MOVE_THRESHOLD - 0.001)).toBe("hold");
    expect(directionFromStep(FOMC_MOVE_THRESHOLD + 0.01)).toBe("hike");
    expect(directionFromStep(-(FOMC_MOVE_THRESHOLD + 0.01))).toBe("cut");
  });
});

describe("seat views react to macro conditions", () => {
  it("wants a hike when inflation runs hot", () => {
    const step = seatDesiredStep("hawk", ctx({ inflationRate: 8 }));
    expect(step).toBeGreaterThan(0);
    expect(seatPreferredVote("hawk", ctx({ inflationRate: 8 }))).toBe("hike");
  });

  it("wants a cut when growth collapses and inflation is tame", () => {
    expect(seatPreferredVote("dove", ctx({ inflationRate: 1, gdpGrowth: -3 }))).toBe("cut");
  });

  it("holds when inflation sits at the seat's own tolerance", () => {
    // Hawk tolerates 1.5% (target −0.5), dove tolerates 2.5% (target +0.5).
    expect(seatPreferredVote("hawk", ctx({ inflationRate: 1.5 }))).toBe("hold");
    expect(seatPreferredVote("dove", ctx({ inflationRate: 2.5 }))).toBe("hold");
  });

  it("hawks and doves diverge in the same conditions", () => {
    // Mild inflation overshoot: hawk leans tighten, dove tolerates.
    const hawk = seatDesiredStep("hawk", ctx({ inflationRate: 3.5 }));
    const dove = seatDesiredStep("dove", ctx({ inflationRate: 3.5 }));
    expect(hawk).toBeGreaterThan(dove);
  });
});

describe("proposeChairMotion", () => {
  it("tables a hold when the cap/cooldown blocks a change", () => {
    const m = proposeChairMotion("hawk", ctx({ inflationRate: 12 }), { canChangeRate: false });
    expect(m.motion).toBe("hold");
    expect(m.proposedDelta).toBe(0);
  });

  it("proposes a signed delta matching the direction when a change is allowed", () => {
    const m = proposeChairMotion("hawk", ctx({ inflationRate: 12 }), { canChangeRate: true });
    expect(m.motion).toBe("hike");
    expect(m.proposedDelta).toBeGreaterThan(0);
  });
});

describe("majorityThreshold", () => {
  it("is a strict majority of the seated governor count", () => {
    expect(majorityThreshold(7)).toBe(4);
    expect(majorityThreshold(5)).toBe(3);
  });
});

describe("boardCanCarryMotions — the carry-a-motion threshold", () => {
  const seat = (seatId: string, occupant: FomcSeat["occupantType"] = "npp"): FomcSeat => ({
    seatId,
    isChair: seatId === "seat-1",
    occupantType: occupant,
    characterId: null,
    characterName: occupant === "npp" ? "Governor" : null,
    nppId: occupant === "npp" ? new ObjectId() : null,
    alignment: "hawk",
    appointedByPresidentId: null,
    appointedAtTurn: 1,
    termExpiresAtTurn: null,
  });

  it("can carry a motion with any seated governor", () => {
    const board = [seat("seat-1", "player"), seat("seat-2", "vacant"), seat("seat-3", "vacant")];
    expect(boardCanCarryMotions(board)).toBe(true);
  });

  it("is dead only when no governor is seated", () => {
    const board = [seat("seat-1", "vacant"), seat("seat-2", "vacant"), seat("seat-3", "vacant")];
    expect(boardCanCarryMotions(board)).toBe(false);
  });

  it("needs 3 of 5 seated governors on a 7-seat board with 2 vacancies", () => {
    const board = [
      ...["seat-1", "seat-2", "seat-3", "seat-4", "seat-5"].map((s) => seat(s)),
      seat("seat-6", "vacant"),
      seat("seat-7", "vacant"),
    ];
    const ballots = [ballot("seat-1", "hike"), ballot("seat-2", "hike"), ballot("seat-3", "hike")];

    expect(seatedCount(board)).toBe(5);
    expect(boardCanCarryMotions(board)).toBe(true);
    const tally = tallyMeeting(ballots, "hike", seatedCount(board));
    expect(tally.needed).toBe(3);
    expect(tally.abstain).toBe(2);
    expect(tally.passed).toBe(true);
  });
});

describe("tallyMeeting — majority of cast ballots with chair tie-break", () => {
  it("passes immediately once seated majority agrees", () => {
    // 7 seated governors, motion hike. 4 agree -> mathematically irreversible pass.
    const ballots = [
      ballot("1", "hike"),
      ballot("2", "hike"),
      ballot("3", "hike"),
      ballot("4", "hike"),
      ballot("5", "cut"),
    ];
    const t = tallyMeeting(ballots, "hike", 7);
    expect(t.agree).toBe(4);
    expect(t.passed).toBe(true);
    expect(t.decided).toBe(true);
  });

  it("passes when governors abstain without opposing, while waiting for pending ballots", () => {
    // 3 of 7 seated governors voted hike; 4 no-shows abstain (0 opposed).
    const ballots = [ballot("1", "hike"), ballot("2", "hike"), ballot("3", "hike")];
    const t = tallyMeeting(ballots, "hike", 7);
    expect(t.agree).toBe(3);
    expect(t.disagree).toBe(0);
    expect(t.abstain).toBe(4);
    // Passes if resolved at deadline, but remains undecided while 4 votes could still oppose.
    expect(t.passed).toBe(true);
    expect(t.decided).toBe(false);
  });

  it("lets a sole voting chair carry the motion when the rest of the committee abstains", () => {
    const ballots = [ballot("seat-1", "hike", false)];
    const t = tallyMeeting(ballots, "hike", 7, "seat-1");
    expect(t.agree).toBe(1);
    expect(t.disagree).toBe(0);
    expect(t.abstain).toBe(6);
    expect(t.passed).toBe(true);
    expect(t.decided).toBe(false);
  });

  it("breaks an even tie in favor of the motion only when the chair voted for it", () => {
    const withChair = tallyMeeting(
      [ballot("seat-1", "hike", false), ballot("seat-2", "cut", false)],
      "hike",
      7,
      "seat-1"
    );
    expect(withChair.passed).toBe(true);
    expect(withChair.decided).toBe(false);

    const withoutChair = tallyMeeting(
      [ballot("seat-2", "hike", false), ballot("seat-3", "cut", false)],
      "hike",
      7,
      "seat-1"
    );
    expect(withoutChair.passed).toBe(false);
    expect(withoutChair.decided).toBe(false);
  });

  it("fails when zero ballots are cast (entire board abstains)", () => {
    const t = tallyMeeting([], "hike", 7, "seat-1");
    expect(t.passed).toBe(false);
    expect(t.decided).toBe(false);
  });

  it("decides early once a majority is mathematically impossible", () => {
    // 7 seated governors, motion hike. 4 voted cut -> even if all 3 remaining agree, 3 < 4.
    const ballots = [
      ballot("1", "cut"),
      ballot("2", "cut"),
      ballot("3", "cut"),
      ballot("4", "cut"),
    ];
    const t = tallyMeeting(ballots, "hike", 7);
    expect(t.passed).toBe(false);
    expect(t.decided).toBe(true);
  });

  it("treats a hold ballot as disagreement with a hike motion", () => {
    expect(ballotAgrees("hold", "hike")).toBe(false);
    expect(ballotAgrees("hike", "hike")).toBe(true);
  });
});
