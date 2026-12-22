import { describe, it, expect } from "vitest";
import type { CandidateDetail, ElectionDetail } from "../components/ElectionDetailTypes";
import {
  buildGeneralBlendViewModel,
  TIER_BANDS,
  type GeneralBlendInput,
} from "./generalBlendViewModel";

function candidate(over: Partial<CandidateDetail> = {}): CandidateDetail {
  return {
    id: "c1",
    characterId: "ch1",
    characterName: "First Ticket",
    party: "1",
    partyName: "Democratic Party",
    partyColor: "#2563eb",
    partyEcon: -34,
    partySocial: 41,
    isNPP: false,
    nppId: null,
    economicPosition: -20,
    socialPosition: 30,
    favorability: 55,
    politicalInfluence: 10,
    nationalInfluence: 8,
    primaryScore: 90,
    sharePct: 49.2,
    enteredAt: new Date().toISOString(),
    endorsements: [],
    isYou: false,
    ...over,
  } as CandidateDetail;
}

const CANDIDATES = [
  candidate({
    id: "c1",
    characterName: "First Ticket",
    runningMateName: "First Mate",
    isYou: true,
  }),
  candidate({
    id: "c2",
    characterName: "Second Ticket",
    party: "2",
    partyName: "Republican Party",
    partyColor: "#dc2626",
    runningMateName: "Second Mate",
  }),
  candidate({
    id: "c3",
    characterName: "Third Ticket",
    party: "3",
    partyName: "Libertarian Party",
    partyColor: "#d4af37",
  }),
];

function election(over: Partial<ElectionDetail> = {}): ElectionDetail {
  return {
    id: "e1",
    seatId: null,
    electionType: "president",
    state: "National",
    countryId: "US",
    senateClass: null,
    chamberClass: null,
    cycle: 1,
    electionYear: 2028,
    status: "active",
    totalSeats: null,
    startTime: null,
    endTime: null,
    primaryEndTime: null,
    startTurn: 4100,
    endTurn: 4186,
    primaryEndTurn: 4150,
    durationHours: null,
    primaryDurationHours: null,
    inPrimary: false,
    isEnded: false,
    isUpcoming: false,
    inGeneral: true,
    primaryAdvanceCount: 1,
    byParty: [],
    allCandidates: CANDIDATES,
    snapshotHistory: [],
    myCharId: "ch1",
    myEndorsedCandidateId: null,
    gameState: { isActive: true, pausedAt: null, currentTurn: 4182 },
    generalVotes: {
      totalVotes: { c1: 69_473_000, c2: 67_213_000, c3: 4_519_000 },
      candidateNames: {},
      candidateParties: {},
      candidateColors: {},
      finalized: false,
      seatsEstimate: null,
      turnSnapshots: [],
      electoralVotesByCandidate: { c1: 276, c2: 251, c3: 0 },
      evByState: { CA: 54, TX: 40, PA: 19, AZ: 11 },
      stateVoteData: {
        CA: { votesByCandidate: { c1: 700, c2: 300 }, evByCandidate: { c1: 54 } },
        TX: { votesByCandidate: { c1: 400, c2: 600 }, evByCandidate: { c2: 40 } },
        PA: { votesByCandidate: { c1: 510, c2: 490 }, evByCandidate: { c1: 19 } },
        AZ: { votesByCandidate: { c1: 504, c2: 496 }, evByCandidate: { c1: 11 } },
      },
    },
    ...over,
  } as ElectionDetail;
}

function input(over: Partial<GeneralBlendInput> = {}): GeneralBlendInput {
  return { election: election(), wire: [], rail: "overview", ...over };
}

describe("tickets", () => {
  it("ranks by electoral votes and carries the running mate", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tickets[0].name).toBe("First Ticket");
    expect(vm.tickets[0].mate).toBe("First Mate");
    expect(vm.tickets[0].ev).toBe(276);
  });

  it("computes each ticket's popular share from the tally", () => {
    const vm = buildGeneralBlendViewModel(input());
    // 69.473M of 141.205M = 49.2%
    expect(vm.tickets[0].pct).toBe("49.2");
  });

  it("compacts vote totals", () => {
    expect(buildGeneralBlendViewModel(input()).tickets[0].votes).toBe("69.5M");
  });

  it("marks the viewer's own ticket", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tickets.find((t) => t.isYou)?.name).toBe("First Ticket");
  });

  it("flags the ticket the viewer endorsed", () => {
    const endorsed = election({ myEndorsedCandidateId: "c2" });
    const vm = buildGeneralBlendViewModel(input({ election: endorsed }));
    expect(vm.tickets.find((t) => t.id === "c2")?.endorsed).toBe(true);
  });
});

describe("electoral college", () => {
  it("divides by the live apportionment total, not a hardcoded 538", () => {
    // The fixture's four states total 124 EV.
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.totalEv).toBe(124);
    expect(vm.threshold).toBe(63);
  });

  it("places the majority marker at the real threshold", () => {
    const vm = buildGeneralBlendViewModel(input());
    // 63 / 124 = 50.8%, not the mockup's fixed 50.19%.
    expect(vm.thresholdPct).toBeCloseTo(50.8, 1);
  });

  it("labels only segments wide enough to read", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.evSegments.every((s) => (s.widthPct > 8 ? s.label !== "" : s.label === ""))).toBe(
      true
    );
  });

  it("omits tickets with no electoral votes from the bar", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.evSegments.some((s) => s.id === "c3")).toBe(false);
  });
});

describe("battleground board", () => {
  it("builds one tile per state with votes, from the shared margin model", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tiles.map((t) => t.stateId)).toEqual(["AZ", "CA", "PA", "TX"]);
  });

  it("carries each state's electoral weight", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tiles.find((t) => t.stateId === "CA")?.ev).toBe(54);
  });

  it("inks every tile light, because no tier is pale on this board", () => {
    // The shades used to run toward white as the margin narrowed, so a
    // toss-up needed dark ink to stay legible. They now run toward the page
    // instead — a toss-up is the dimmest tile, not the brightest — and the ink
    // follows the shade's own lightness rather than the tier.
    const vm = buildGeneralBlendViewModel(input());
    // AZ is 50.4 to 49.6, a 0.8pp toss-up; CA is 70 to 30, safe.
    expect(vm.tiles.find((t) => t.stateId === "AZ")?.ink).toBe("#ffffff");
    expect(vm.tiles.find((t) => t.stateId === "CA")?.ink).toBe("#ffffff");
  });

  it("dims a state's tile as its margin narrows", () => {
    // The ordering is the board's whole message, and the old ramp did not have
    // one: safe came out darker than likely, then lean and toss-up blew past
    // both toward white. Certainty has to read as presence, monotonically.
    const vm = buildGeneralBlendViewModel(input());
    const luma = (id: string) => {
      const shade = vm.tiles.find((t) => t.stateId === id)?.background ?? "";
      const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(shade);
      if (!m) throw new Error(`tile ${id} is not an rgb shade: ${shade}`);
      return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
    };
    // CA safe (40pp), PA lean (?), AZ toss-up (0.8pp).
    expect(luma("CA")).toBeGreaterThan(luma("AZ"));
  });

  it("names the leader and margin in each tile's title", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tiles.find((t) => t.stateId === "CA")?.title).toContain("First Ticket");
  });

  it("is empty when no state has reported", () => {
    const noStates = election({
      generalVotes: { ...election().generalVotes!, stateVoteData: undefined },
    });
    expect(buildGeneralBlendViewModel(input({ election: noStates })).tiles).toEqual([]);
  });
});

describe("battleground view", () => {
  it("lists the closest states first, from the shared margin model", () => {
    const vm = buildGeneralBlendViewModel(input());
    // AZ 0.8pp, PA 2pp, TX 20pp, CA 40pp.
    expect(vm.closestStates).toEqual(["AZ", "PA", "TX", "CA"]);
    expect(Object.keys(vm.marginByState).sort()).toEqual(["AZ", "CA", "PA", "TX"]);
  });

  it("highlights at most five states", () => {
    const base = election().generalVotes!;
    const extra = Object.fromEntries(
      ["NV", "GA", "MI"].map((id, i) => [
        id,
        { votesByCandidate: { c1: 501 + i, c2: 499 - i }, evByCandidate: { c1: 6 } },
      ])
    );
    const vm = buildGeneralBlendViewModel(
      input({
        election: election({
          generalVotes: { ...base, stateVoteData: { ...base.stateVoteData, ...extra } },
        }),
      })
    );
    // NV 0.2pp, GA 0.4pp, MI 0.6pp, AZ 0.8pp, PA 2pp; TX and CA drop off.
    expect(vm.closestStates).toEqual(["NV", "GA", "MI", "AZ", "PA"]);
  });

  it("names each state on its hover card", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.hoverCardByState.AZ?.stateName).toBe("Arizona");
  });
});

describe("your ticket", () => {
  it("reports the lead over the runner up", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.yourTicket?.leadText).toBe("+25 EV lead");
    expect(vm.yourTicket?.name).toContain("First Mate");
  });

  it("reports a deficit as behind, not as a negative lead", () => {
    const behind = election({
      generalVotes: {
        ...election().generalVotes!,
        electoralVotesByCandidate: { c1: 200, c2: 276, c3: 0 },
      },
    });
    const vm = buildGeneralBlendViewModel(input({ election: behind }));
    expect(vm.yourTicket?.leadText).toBe("76 EV behind");
  });

  it("is absent when the viewer has no ticket in the race", () => {
    const notMine = election({
      allCandidates: CANDIDATES.map((c) => ({ ...c, isYou: false })),
    });
    expect(buildGeneralBlendViewModel(input({ election: notMine })).yourTicket).toBeNull();
  });
});

describe("rail", () => {
  it("shows every section on overview", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect([vm.showCollege, vm.showBoard, vm.showTickets]).toEqual([true, true, true]);
  });

  it("narrows to one section when a rail item is picked", () => {
    const vm = buildGeneralBlendViewModel(input({ rail: "board" }));
    expect([vm.showCollege, vm.showBoard, vm.showTickets]).toEqual([false, true, false]);
  });

  it("badges the college with the leader's electoral votes", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.railItems.find((i) => i.id === "college")?.badge).toBe("276");
  });
});

describe("header", () => {
  it("reports the turn and the ballot count", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.turnReadout).toContain("4,182");
    expect(vm.turnReadout).toContain("141,205,000");
  });

  it("counts the turns left in the general", () => {
    expect(buildGeneralBlendViewModel(input()).closesIn).toBe(4);
    expect(buildGeneralBlendViewModel(input()).liveText).toContain("4");
  });

  it("generates a headline from the standing", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.headline).toContain("First Ticket");
    expect(vm.headline).toContain("63");
  });
});

describe("copy", () => {
  it("never emits an em or en dash", () => {
    const vm = buildGeneralBlendViewModel(input());
    const strings = [
      vm.headline,
      vm.standfirst,
      vm.turnReadout,
      vm.liveText,
      vm.yourTicket?.leadText ?? "",
      ...TIER_BANDS.map((t) => `${t.label} ${t.band}`),
    ];
    for (const s of strings) expect(s).not.toMatch(/[–—]/);
  });
});

describe("the masthead does not cry election night early", () => {
  // The general runs 48 turns. A race with half of them left is a campaign
  // being polled, not a count being read out.
  it("reads as a campaign while the count is far from closing", () => {
    const vm = buildGeneralBlendViewModel(
      input({
        election: election({
          endTurn: 100,
          gameState: { isActive: true, pausedAt: null, currentTurn: 60 },
        }),
      })
    );
    expect(vm.kicker).toBe("The Campaign");
  });

  it("becomes election night once the count is closing", () => {
    const vm = buildGeneralBlendViewModel(
      input({
        election: election({
          endTurn: 100,
          gameState: { isActive: true, pausedAt: null, currentTurn: 98 },
        }),
      })
    );
    expect(vm.kicker).toBe("Election Night");
  });

  it("always carries a line saying the figures are a projection", () => {
    for (const currentTurn of [60, 98, 100]) {
      const vm = buildGeneralBlendViewModel(
        input({
          election: election({
            endTurn: 100,
            gameState: { isActive: true, pausedAt: null, currentTurn },
          }),
        })
      );
      expect(vm.projectionNote).toMatch(/projection|projected/i);
    }
  });
});

describe("the tickets table", () => {
  // One table for standing and campaign operations, so it is drawn for a
  // two-way race as well: the hero carries the top two's figures, but only the
  // table carries their manager, funds, actions and levels.
  it("is drawn, with a rail pane, for a two-way race", () => {
    const twoWay = election({
      allCandidates: (election().allCandidates as unknown[]).slice(0, 2),
    } as never);
    const vm = buildGeneralBlendViewModel(input({ election: twoWay }));
    expect(vm.tickets).toHaveLength(2);
    expect(vm.showTicketsTable).toBe(true);
    expect(vm.railItems.some((i) => i.id === "tickets")).toBe(true);
  });

  it("is drawn for a field of three, which the hero cannot show", () => {
    // The default fixture already runs three candidates.
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tickets.length).toBeGreaterThan(2);
    expect(vm.showTicketsTable).toBe(true);
    expect(vm.railItems.some((i) => i.id === "tickets")).toBe(true);
  });

  it("keys each ticket by the id its campaign uses", () => {
    const vm = buildGeneralBlendViewModel(input());
    for (const t of vm.tickets) expect(t.candidateKey).toBeTruthy();
  });
});

describe("the national mood carries its own breakdown", () => {
  // The figure used to appear twice on the page — here and in a card lower
  // down — under the same heading, with different bars beneath each. The rows
  // next to this one in the rail are the persuasion drivers behind a
  // candidate's vote, which is a different quantity from the economy's push on
  // the incumbent, so the components have to travel with the number that they
  // actually explain.
  const withReferendum = (over: Record<string, unknown> = {}) =>
    buildGeneralBlendViewModel({
      election: {
        ...election(),
        economicReferendum: {
          miseryIndex: 0.3,
          sharePts: -0.1,
          components: [
            { key: "unemployment", label: "Unemployment", contributionPts: 0 },
            { key: "inflation", label: "Inflation", contributionPts: -0.14 },
            { key: "realIncomes", label: "Real incomes", contributionPts: 0.02 },
          ],
          fatigueMultiplier: 1,
          recordedTurn: 7,
          ...over,
        },
      } as unknown as ElectionDetail,
      wire: [],
      rail: "overview",
    });

  it("lists what fed the figure, largest contribution first", () => {
    const mood = withReferendum().mood;
    expect(mood?.components.map((c) => c.label)).toEqual([
      "Inflation",
      "Real incomes",
      "Unemployment",
    ]);
  });

  it("signs each contribution so a drag reads as a drag", () => {
    const mood = withReferendum().mood;
    expect(mood?.components[0]).toMatchObject({ value: "-0.1", positive: false });
    expect(mood?.components[1]).toMatchObject({ value: "+0.0", positive: true });
  });

  it("says when enacted bills forgave part of the penalty", () => {
    expect(withReferendum({ forgivenessFrac: 0.25 }).mood?.credit).toMatch(/25%/);
    expect(withReferendum().mood?.credit).toBeNull();
  });

  it("says when time in office weighs the penalty heavier", () => {
    expect(withReferendum({ fatigueMultiplier: 1.5 }).mood?.fatigue).toMatch(/1\.5/);
    expect(withReferendum().mood?.fatigue).toBeNull();
  });

  it("names the turn it was read on, since it is a snapshot", () => {
    expect(withReferendum().mood?.readOn).toBe("Read on turn 7.");
  });

  it("has no mood at all for a race with no referendum snapshot", () => {
    expect(
      buildGeneralBlendViewModel({ election: election(), wire: [], rail: "overview" }).mood
    ).toBeNull();
  });

  it("signs the figure and says what it does to the vote", () => {
    const mood = withReferendum().mood;
    expect(mood?.signedApproval).toBe("-0.1");
    expect(mood?.effectNote).toMatch(/-0\.1 pts/);
    expect(mood?.effectNote).toMatch(/Already counted/);
    expect(mood?.pointsHint).toMatch(/percentage points of national vote share/);
  });

  it("splits misery and median so the view can tooltip each", () => {
    const mood = withReferendum().mood;
    expect(mood?.misery).toBe("0.3");
    expect(mood?.miseryHint).toMatch(/unemployment above 6%/i);
    expect(mood?.medianHint).toMatch(/EV-weighted average voter/);
  });

  it("normalizes a negative-zero median voter for display", () => {
    const vm = buildGeneralBlendViewModel({
      election: {
        ...election(),
        medianVoter: { ep: -0, sp: -0 },
        economicReferendum: {
          miseryIndex: 1.6,
          sharePts: 0.5,
          components: [],
          fatigueMultiplier: 1,
          recordedTurn: 775,
        },
      } as unknown as ElectionDetail,
      wire: [],
      rail: "overview",
    });
    expect(vm.mood?.median).toBe("0 economic, 0 social");
  });

  it("tooltips every component and the credit and fatigue lines", () => {
    const mood = withReferendum({ forgivenessFrac: 0.25, fatigueMultiplier: 1.5 }).mood;
    expect(mood?.components.every((c) => c.hint.length > 0)).toBe(true);
    expect(mood?.components.find((c) => c.label === "Inflation")?.hint).toMatch(/1 to 4%/);
    expect(mood?.creditHint).toMatch(/up to 40%/);
    expect(mood?.fatigueHint).toMatch(/1\.5 times/);
  });
});

describe("tickets link out", () => {
  it("points characters at their profile and parties at the party page", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.tickets.find((t) => t.id === "c1")).toMatchObject({
      href: "/character/ch1",
      partyHref: "/country/us/parties/1",
    });
  });

  it("points NPP candidates at their politician page", () => {
    const npp = election({
      allCandidates: [
        candidate({ id: "c9", characterName: "Machine Candidate", isNPP: true, nppId: "npp-7" }),
      ],
    });
    const vm = buildGeneralBlendViewModel(input({ election: npp }));
    expect(vm.tickets[0].href).toBe("/politicians/npp/npp-7");
  });
});

describe("close summary", () => {
  const withEnd = (endTime: string | null, currentTurn = 4182) =>
    buildGeneralBlendViewModel(
      input({
        election: election({ endTime, gameState: { isActive: true, pausedAt: null, currentTurn } }),
      })
    );

  it("pairs the turns left with the local close time", () => {
    const vm = withEnd("2026-11-10T15:24:00.000Z");
    expect(vm.endsLocal).toMatch(/2026/);
    expect(vm.closeSummary).toMatch(/^4 turns left, closes /);
    expect(vm.closeSummary).toContain(vm.endsLocal as string);
  });

  it("reads turns alone when the race carries no end timestamp", () => {
    const vm = withEnd(null);
    expect(vm.endsLocal).toBeNull();
    expect(vm.closeSummary).toBe("4 turns left");
  });

  it("reads turns alone when the end timestamp is unusable", () => {
    const vm = withEnd("not-a-date");
    expect(vm.endsLocal).toBeNull();
    expect(vm.closeSummary).toBe("4 turns left");
  });

  it("singularizes one turn and names the final turn", () => {
    expect(withEnd(null, 4185).closeSummary).toBe("1 turn left");
    expect(withEnd(null, 4186).closeSummary).toBe("Final turn");
  });
});

describe("driver and vote-weight explanations", () => {
  it("tooltips every driver row", () => {
    const vm = buildGeneralBlendViewModel(input());
    expect(vm.drivers.length).toBeGreaterThan(0);
    expect(vm.drivers.every((d) => d.hint.length > 0)).toBe(true);
    expect(vm.drivers.find((d) => d.label === "Incumbency")?.hint).toContain("approval-scaled");
  });

  it("says what the units move, once, under the rows", () => {
    expect(buildGeneralBlendViewModel(input()).driversNote).toMatch(/persuadable slice/);
  });

  it("keeps the vote-weighting line as a tooltip, not a footnote", () => {
    expect(buildGeneralBlendViewModel(input()).voteWeightHint).toMatch(/final four turns/);
  });
});
