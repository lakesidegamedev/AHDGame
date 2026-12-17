import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types/election";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PrimarySnapshot } from "@/lib/db/types/primarySnapshot";
import { buildPollingData, computeSeatEstimates, primaryLeadersByParty } from "./buildPollingData";
import { allocateSeats } from "@/lib/elections/resolution/seatAllocation";

// Minimal fixtures — buildPollingData only reads the fields set here.
function makeCandidate(overrides: Partial<ElectionCandidate>): ElectionCandidate {
  return {
    _id: new ObjectId(),
    electionId: new ObjectId(),
    characterId: new ObjectId(),
    characterName: "Candidate",
    party: "1",
    status: "active",
    enteredAt: new Date("1992-01-01T00:00:00Z"),
    ...overrides,
  } as unknown as ElectionCandidate;
}

function makeParty(seq: number, name: string, color: string): PoliticalParty {
  return {
    sequentialId: seq,
    countryId: "IE",
    name,
    color,
  } as unknown as PoliticalParty;
}

describe("buildPollingData — rows restored from a finished tally", () => {
  // #1276 / #1277. A contestant whose character or NPP is deleted after the
  // election loses its candidacy document, so it is absent from the raw docs
  // polling used to take. Left out, polling rescales to a survivors-only
  // denominator while the results panel uses the published one, and the same
  // race reads 37.1% on its card and 32.4% on its detail page.
  it("counts a restored row in the denominator, so shares match the results panel", () => {
    const wood = makeCandidate({ characterName: "Peter Wood", party: "2" });
    const brown = makeCandidate({ characterName: "David Brown", party: "1" });
    // No candidacy document survives for this one: structural row, no characterId.
    const restored = {
      _id: new ObjectId().toString(),
      characterId: null,
      characterName: "Tom Marshall",
      party: "6",
      isNPP: true,
    };
    const tally = {
      totalVotes: {
        [wood._id.toString()]: 808_931,
        [brown._id.toString()]: 533_035,
        [restored._id]: 320_910,
      },
      candidateParties: {},
      candidateNames: {},
    } as unknown as Parameters<typeof buildPollingData>[5];

    const polling = buildPollingData(
      "commons",
      "UK",
      false,
      [wood, brown, restored],
      [makeParty(2, "Conservative", "#35a1e3"), makeParty(1, "Labour", "#E4003B")],
      tally,
      null,
      new Map()
    );

    expect(polling).not.toBeNull();
    // 808,931 of 1,662,876 cast — not of the 1,341,966 the survivors alone hold.
    expect(polling!.sharesPct[wood._id.toString()]).toBeCloseTo(48.65, 1);
    expect(polling!.sharesPct[restored._id]).toBeCloseTo(19.3, 1);
    expect(polling!.candidateNames[restored._id]).toBe("Tom Marshall");
    // Shares still sum to 100 across the full field.
    const sum = Object.values(polling!.sharesPct).reduce((s, v) => s + v, 0);
    expect(sum).toBeCloseTo(100, 6);
  });
});

describe("buildPollingData — primary phase", () => {
  it("excludes primary-snapshot entries whose candidate is no longer active", () => {
    // Active candidate that remains in the race.
    const activeRow = makeCandidate({ characterName: "Margaret Connolly", party: "1" });
    const activeId = activeRow._id.toString();

    // A candidate who withdrew (e.g. switched races) AFTER the last snapshot was
    // recorded. They are NOT in activeCandidates, but the snapshot still lists them.
    const staleId = new ObjectId().toString();

    const snapshot: PrimarySnapshot = {
      _id: new ObjectId(),
      electionId: new ObjectId(),
      recordedAt: new Date("1992-01-01T00:00:00Z"),
      byParty: {
        "1": [
          {
            candidateId: staleId,
            characterName: "Senator",
            party: "1",
            primaryScore: 100,
            sharePct: 100,
          },
          {
            candidateId: activeId,
            characterName: "Margaret Connolly",
            party: "1",
            primaryScore: 52,
            sharePct: 36.6,
          },
        ],
      },
    };

    const polling = buildPollingData(
      "governor",
      "IE",
      true, // inPrimary
      [activeRow],
      [makeParty(1, "Fine Gael", "#1d4ed8")],
      null,
      snapshot,
      new Map()
      // no live groups → snapshot fallback
    );

    expect(polling).not.toBeNull();
    // The ghost (withdrawn) candidate must not appear anywhere in the payload.
    expect(polling!.sharesPct).not.toHaveProperty(staleId);
    expect(polling!.candidateNames).not.toHaveProperty(staleId);
    expect(polling!.candidateParties).not.toHaveProperty(staleId);
    // The active candidate is still present.
    expect(polling!.sharesPct).toHaveProperty(activeId);
    // Leader is computed only among active candidates (not the 100% ghost).
    expect(polling!.leaderId).toBe(activeId);
    expect(polling!.leaderName).toBe("Margaret Connolly");
  });

  it("keeps all active candidates present in the snapshot", () => {
    const a = makeCandidate({ characterName: "Janice Boylan", party: "2" });
    const b = makeCandidate({ characterName: "Oisín O'Reilly", party: "2" });
    const aId = a._id.toString();
    const bId = b._id.toString();

    const snapshot: PrimarySnapshot = {
      _id: new ObjectId(),
      electionId: new ObjectId(),
      recordedAt: new Date("1992-01-01T00:00:00Z"),
      byParty: {
        "2": [
          {
            candidateId: aId,
            characterName: "Janice Boylan",
            party: "2",
            primaryScore: 60,
            sharePct: 40.6,
          },
          {
            candidateId: bId,
            characterName: "Oisín O'Reilly",
            party: "2",
            primaryScore: 55,
            sharePct: 40.3,
          },
        ],
      },
    };

    const polling = buildPollingData(
      "dail",
      "IE",
      true,
      [a, b],
      [makeParty(2, "Fianna Fáil", "#16a34a")],
      null,
      snapshot,
      new Map()
    );

    expect(polling!.sharesPct).toHaveProperty(aId, 40.6);
    expect(polling!.sharesPct).toHaveProperty(bId, 40.3);
    expect(polling!.leaderId).toBe(aId);
  });

  // ticket-1022: party/list cards used the hourly snapshot, so a late joiner
  // showed 0% while the election detail page already had live softmax shares.
  it("prefers live party-group shares over a stale snapshot (late joiner)", () => {
    const early = makeCandidate({ characterName: "Larry", party: "1" });
    const late = makeCandidate({ characterName: "Isabel Streibl", party: "1" });
    const earlyId = early._id.toString();
    const lateId = late._id.toString();

    const staleSnapshot: PrimarySnapshot = {
      _id: new ObjectId(),
      electionId: new ObjectId(),
      recordedAt: new Date("1953-01-01T00:00:00Z"),
      byParty: {
        "1": [
          {
            candidateId: earlyId,
            characterName: "Larry",
            party: "1",
            primaryScore: 80,
            sharePct: 91.8,
          },
          // late joiner absent from snapshot → old UI appended them at 0%
        ],
      },
    };

    const liveGroups = [
      {
        partyId: "1",
        partyName: "Labour Party",
        partyColor: "#E4003B",
        countryId: "UK" as const,
        partyEcon: -0.3,
        partySocial: -0.2,
        hasCompetitivePrimary: true,
        candidates: [
          {
            id: lateId,
            characterName: "Isabel Streibl",
            sharePct: 64.8,
          },
          {
            id: earlyId,
            characterName: "Larry",
            sharePct: 33.9,
          },
        ],
      },
    ];

    const polling = buildPollingData(
      "commons",
      "UK",
      true,
      [early, late],
      [makeParty(1, "Labour Party", "#E4003B")],
      null,
      staleSnapshot,
      new Map(),
      liveGroups as never
    );

    expect(polling!.source).toBe("primary");
    expect(polling!.sharesPct[lateId]).toBe(64.8);
    expect(polling!.sharesPct[earlyId]).toBe(33.9);
    expect(polling!.leaderId).toBe(lateId);
    expect(polling!.leaderName).toBe("Isabel Streibl");
  });
});

// ── computeSeatEstimates parity with allocateSeats — ticket #1032 ────────────
//
// The projected-seats panel and the resolver are two separate implementations
// of the same allocation. When they disagree, players see one seat total on
// the election page and a different one on election night — the "inconsistent
// results totals" report on ticket #1032. These tests pin them together on the
// shapes that used to diverge.

describe("computeSeatEstimates — parity with allocateSeats (ticket #1032)", () => {
  it("withholds a generic seat projection while the founding parallel count is pending", () => {
    const tally = {
      totalVotes: { candidate: 1000 },
      candidateParties: { candidate: "1" },
      bulgarianFoundingBallot: true,
    } as never;
    expect(
      computeSeatEstimates("nationalAssembly", 80, tally, new Set(["candidate"]), "BG")
    ).toBeNull();
  });
  it("fills a 1991 Japan region proportionally even from a legacy SNTV snapshot", () => {
    const votes = { a: 500 };
    const tally = {
      totalVotes: votes,
      candidateParties: { a: "LDP" },
    } as never;
    expect(
      computeSeatEstimates("shugiin", 34, tally, new Set(Object.keys(votes)), "JP", "sntv")
    ).toEqual({ a: 34 });
  });
  it("keeps legacy JP projections in parity with proportional final resolution", () => {
    const votes = { ldp: 600, jsp: 400, player: 250 };
    const tally = {
      totalVotes: votes,
      candidateParties: { ldp: "LDP", jsp: "JSP", player: "LDP" },
      candidateIsNPP: { ldp: true, jsp: true, player: false },
    } as never;
    const projection = computeSeatEstimates(
      "shugiin",
      4,
      tally,
      new Set(Object.keys(votes)),
      "JP",
      "sntv"
    );
    const resolution = allocateSeats(
      "shugiin",
      "KAN",
      4,
      [
        { id: "ldp", votes: 600, isNPP: true },
        { id: "jsp", votes: 400, isNPP: true },
        { id: "player", votes: 250, isNPP: false },
      ],
      1250,
      undefined,
      undefined,
      undefined,
      "JP",
      "sntv"
    ).seatsEstimate;
    expect(projection).toEqual(resolution);
    expect(projection).toEqual({ ldp: 2, jsp: 1, player: 1 });
  });
  it("uses totalSeats for the House delegation-aware threshold (#2466)", () => {
    const tally = {
      totalVotes: { major: 830, minor: 170 },
      candidateParties: { major: "major", minor: "minor" },
    } as never;
    const active = new Set(["major", "minor"]);

    expect(computeSeatEstimates("house", 5, tally, active, "US")).toEqual({
      major: 4,
      minor: 1,
    });
    expect(computeSeatEstimates("house", 4, tally, active, "US")).toEqual({
      major: 4,
      minor: 0,
    });
    expect(computeSeatEstimates("house", 5, tally, active, "NG")).toEqual({
      major: 5,
      minor: 0,
    });
  });

  it("projects a multi-seat Nigerian Senate race with the final allocator", () => {
    const votes = { major: 600, minor: 400 };
    const tally = {
      totalVotes: votes,
      candidateParties: { major: "major", minor: "minor" },
    } as never;
    const projection = computeSeatEstimates(
      "senate",
      3,
      tally,
      new Set(Object.keys(votes)),
      "NG",
      undefined,
      "NG-NORTH"
    );
    const resolution = allocateSeats(
      "senate",
      "NG-NORTH",
      3,
      [
        { id: "major", votes: 600, party: "major" },
        { id: "minor", votes: 400, party: "minor" },
      ],
      1000,
      { "NG-NORTH": 3 },
      undefined,
      undefined,
      "NG"
    ).seatsEstimate;
    expect(projection).toEqual(resolution);
    expect(projection).toEqual({ major: 2, minor: 1 });
  });

  it("projects the final two-seat House winner-take-all exception", () => {
    const tally = {
      totalVotes: { major: 830, minor: 170 },
      candidateParties: { major: "major", minor: "minor" },
    } as never;
    expect(
      computeSeatEstimates("house", 2, tally, new Set(["major", "minor"]), "US", undefined, "US-XX")
    ).toEqual({ major: 2, minor: 0 });
  });

  /** Runs both engines over the same votes and returns per-party seat totals. */
  function bothEngines(
    region: string,
    seats: number,
    votes: Record<string, number>,
    parties: Record<string, string>
  ) {
    const tally = { totalVotes: votes, candidateParties: parties } as never;
    const projection = computeSeatEstimates("commons", seats, tally, new Set(Object.keys(votes)));
    const ranked = Object.entries(votes)
      .map(([id, v]) => ({ id, votes: v, party: parties[id] }))
      .sort((a, b) => b.votes - a.votes);
    const totalVotes = ranked.reduce((s, c) => s + c.votes, 0);
    const resolution = allocateSeats("commons", region, seats, ranked, totalVotes).seatsEstimate;
    const byParty = (est: Record<string, number> | null) => {
      const out: Record<string, number> = {};
      for (const [id, s] of Object.entries(est ?? {})) {
        if (!s) continue;
        const p = parties[id] ?? "ind";
        out[p] = (out[p] ?? 0) + s;
      }
      return out;
    };
    return { projection: byParty(projection), resolution: byParty(resolution) };
  }

  it("pools a split party's candidates instead of gating each one alone", () => {
    // Live LON shape: Labour split across three candidates (26.4/15.0/13.8)
    // and Conservative across three (22.0/12.0/1.9), plus a 7.1% third party
    // and a 1.9% minor. Judged per-candidate, four of those six major-party
    // candidates sit under the 10% gate; pooled, both majors clear it easily.
    const { projection, resolution } = bothEngines(
      "LON",
      75,
      {
        lab1: 441_139,
        lab2: 250_370,
        lab3: 231_630,
        con1: 368_520,
        con2: 200_235,
        con3: 31_104,
        third: 118_602,
        minor: 31_164,
      },
      {
        lab1: "lab",
        lab2: "lab",
        lab3: "lab",
        con1: "con",
        con2: "con",
        con3: "con",
        third: "third",
        minor: "minor",
      }
    );
    expect(projection).toEqual(resolution);
    // Both sub-gate parties are zero on both surfaces.
    expect(projection["third"]).toBeUndefined();
    expect(projection["minor"]).toBeUndefined();
  });

  it("matches the resolver when a party clears the 10% Commons gate", () => {
    // Live WAL shape: Labour 75.1% pooled across two candidates, Conservative
    // 17.9% on one, and two minors at 4.2% / 2.8%. The minors used to collect
    // largest-remainder seats on the panel that the resolver never awards.
    const { projection, resolution } = bothEngines(
      "WAL",
      32,
      { lab1: 276_629, lab2: 171_948, con1: 106_882, nat: 25_316, lib: 16_697 },
      { lab1: "lab", lab2: "lab", con1: "con", nat: "nat", lib: "lib" }
    );
    expect(projection).toEqual(resolution);
    expect(projection["nat"]).toBeUndefined();
    expect(projection["lib"]).toBeUndefined();
  });

  it("does not re-admit sub-threshold parties when candidates are fewer than seats", () => {
    // NIR shape: one dominant party and three minors, 4 candidates for 18
    // seats. The old fallback fired here (it required EVERY candidate to
    // clear the gate) and handed the minors seats the resolver never gives.
    const { projection, resolution } = bothEngines(
      "NIR",
      18,
      { uup: 87_000, lib: 6_600, nat: 3_400, lab: 3_000 },
      { uup: "con", lib: "lib", nat: "nat", lab: "lab" }
    );
    expect(projection).toEqual(resolution);
    expect(projection).toEqual({ con: 18 });
  });

  it("keeps an above-gate third party on both surfaces", () => {
    const { projection, resolution } = bothEngines(
      "NEE",
      27,
      { lab: 45_000, con: 34_000, lib: 21_000 },
      { lab: "lab", con: "con", lib: "lib" }
    );
    expect(projection).toEqual(resolution);
    expect(projection["lib"]).toBeGreaterThan(0);
  });

  it("still fills seats when no party clears the gate at all", () => {
    // Degenerate: eleven parties at about 9.1% each. Both engines fall back to
    // ranked order rather than returning nothing.
    const votes = {
      a: 91,
      b: 91,
      c: 91,
      d: 91,
      e: 91,
      f: 91,
      g: 91,
      h: 91,
      i: 91,
      j: 91,
      k: 91,
    };
    const parties = {
      a: "pa",
      b: "pb",
      c: "pc",
      d: "pd",
      e: "pe",
      f: "pf",
      g: "pg",
      h: "ph",
      i: "pi",
      j: "pj",
      k: "pk",
    };
    const { projection, resolution } = bothEngines("UNKNOWN_REGION", 10, votes, parties);
    expect(projection).toEqual(resolution);
    const total = Object.values(projection).reduce((s, v) => s + v, 0);
    expect(total).toBe(10);
  });
});

describe("primaryLeadersByParty", () => {
  const group = (partyId: string, partyName: string, cands: [string, string, number][]) =>
    ({
      partyId,
      partyName,
      partyColor: "#000",
      candidates: cands.map(([id, characterName, sharePct]) => ({ id, characterName, sharePct })),
    }) as never;

  it("is the same whichever order the party groups arrive in", () => {
    const a = group("1", "Liberal", [["a", "Rachel Paquette", 100]]);
    const b = group("2", "Conservative", [["b", "Benjamin Nasser", 100]]);
    expect(primaryLeadersByParty([a, b])).toEqual(primaryLeadersByParty([b, a]));
  });

  it("breaks ties on candidate id and reports field size", () => {
    const g = group("1", "Liberal", [
      ["z", "Zed", 50],
      ["a", "Abe", 50],
    ]);
    const [l] = primaryLeadersByParty([g]);
    expect(l.name).toBe("Abe");
    expect(l.fieldSize).toBe(2);
  });
});
