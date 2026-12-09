import { describe, expect, it } from "vitest";
import { buildRaceIndex } from "@/lib/campaignManager/rules/raceIndex";
import { election, cand } from "@/lib/campaignManager/rules/__fixtures__/election";
import { countySourceFor, unitRowsFrom, visibleRegions } from "./mapModel";

const ctx = { currentTurn: 10, nationalChamberKeys: ["senate", "house"] };

describe("countySourceFor", () => {
  it("reads a general race's tally", () => {
    const race = buildRaceIndex(
      [election({ id: "e1", cands: [{ id: "a", name: "A", party: "1", share: 60 }] })],
      ctx
    )[0];
    const src = countySourceFor(race)!;
    expect(src.id).toBe("general");
    expect(src.url("OH")).toBe("/api/elections/e1/state/OH/subdivision-results");
  });

  it("projects one party's primary from its live shares", () => {
    const race = buildRaceIndex(
      [
        election({
          id: "e2",
          inPrimary: true,
          inGeneral: false,
          byParty: [
            {
              partyId: "7",
              partyName: "P",
              partyColor: "#000000",
              candidates: [cand({ id: "a", name: "A", party: "7", share: 100 })],
            },
          ] as never,
        }),
      ],
      ctx
    )[0];
    const src = countySourceFor(race)!;
    expect(src.id).toBe("projected:7");
    expect(src.url("OH")).toBe("/api/elections/e2/state/OH/projected-subdivisions?party=7");
  });

  it("projects a general that has no counted votes yet", () => {
    const race = buildRaceIndex(
      [election({ id: "e4", polling: null, cands: [{ id: "a", name: "A", party: "1" }] })],
      ctx
    )[0];
    const src = countySourceFor(race)!;
    expect(src.id).toBe("projected:general");
    expect(src.url("OH")).toBe("/api/elections/e4/state/OH/projected-subdivisions");
  });

  it("has nothing to read in a primary nobody has entered", () => {
    const race = buildRaceIndex(
      [election({ id: "e3", inPrimary: true, inGeneral: false, byParty: [] })],
      ctx
    )[0];
    expect(countySourceFor(race)).toBeNull();
  });
});

describe("unitRowsFrom", () => {
  it("shades each sub-unit by its leader and margin, with shares and the holder baseline", () => {
    const rows = unitRowsFrom(
      {
        viewBox: "0 0 1 1",
        subdivisions: [
          {
            id: "u1",
            name: "Adams",
            path: "M0,0Z",
            votes: { a: 70, b: 30 },
            margin: 40,
            winner: "a",
            baselineLeader: "CON",
          },
          {
            id: "u2",
            name: "Allen",
            path: "M1,1Z",
            votes: { a: 51, b: 49 },
            margin: 2,
            winner: "a",
          },
        ],
        candidateNames: { a: "Ann", b: "Bo" },
        candidateParties: { a: "1", b: "2" },
        partyColors: { "1": "#2563eb", "2": "#dc2626" },
      },
      "#0c0c12"
    );
    expect(rows[0]).toMatchObject({
      id: "u1",
      tier: "safe",
      leaderPartyId: "1",
      baselineLeader: "CON",
    });
    expect(rows[0].shares[0]).toEqual({ name: "Ann", partyId: "1", color: "#2563eb", pct: 70 });
    expect(rows[1].tier).toBe("tossup");
    expect(rows[0].fill).not.toBe(rows[1].fill);
  });
});

describe("visibleRegions", () => {
  it("keeps regions whose boxes overlap the view", () => {
    const regions = {
      A: { n: "A", d: "", bb: [0, 0, 10, 10] as [number, number, number, number], nb: [] },
      B: { n: "B", d: "", bb: [100, 100, 110, 110] as [number, number, number, number], nb: [] },
    };
    expect(visibleRegions(regions, { k: 4, x: 0, y: 0 }, 100, 100)).toEqual(["A"]);
    expect(visibleRegions(regions, { k: 1, x: 0, y: 0 }, 200, 200).sort()).toEqual(["A", "B"]);
  });
});

describe("countySourceFor on a finished race", () => {
  const withFinal = { ...ctx, includeFinal: true };
  const done = (over = {}) =>
    election({
      id: "f",
      status: "resolved",
      isEnded: true,
      inGeneral: false,
      cands: [
        { id: "a", name: "A", party: "1", share: 60 },
        { id: "b", name: "B", party: "2", share: 40 },
      ],
      ...over,
    });

  it("draws a finished race from its counted results", () => {
    const src = countySourceFor(buildRaceIndex([done()], withFinal)[0])!;
    expect(src.id).toBe("general");
    expect(src.url("OH")).toBe("/api/elections/f/state/OH/subdivision-results");
  });

  it("draws a finished party primary from its stored result", () => {
    const rows = buildRaceIndex(
      [
        done({
          primaryResults: {
            "1": [{ candidateId: "a", characterName: "A", sharePct: 100, won: true }],
          },
        }),
      ],
      withFinal
    );
    const src = countySourceFor(rows.find((r) => r.key === "f:1")!)!;
    expect(src.url("OH")).toBe("/api/elections/f/state/OH/projected-subdivisions?party=1");
  });

  it("draws nothing, never a projection, when a finished race counted no votes", () => {
    const race = buildRaceIndex(
      [done({ polling: { sharesPct: {} }, cands: [{ id: "a", name: "A", party: "1" }] })],
      withFinal
    )[0];
    expect(countySourceFor(race)).toBeNull();
  });
});

describe("unitRowsFrom for seat-ordered results", () => {
  it("colours a district by the winner it seated when the count has no votes per district", () => {
    const [row] = unitRowsFrom(
      {
        viewBox: "0 0 1 1",
        subdivisions: [
          { id: "CT-04", name: "CT-04", path: "M0,0Z", winner: "b", margin: 0 } as never,
        ],
        candidateNames: { a: "Ann", b: "Bo" },
        candidateParties: { a: "1", b: "2" },
        partyColors: { "1": "#2563eb", "2": "#dc2626" },
      },
      "#0c0c12"
    );
    expect(row.fill).not.toBe("#0c0c12");
    expect(row.tier).toBe("safe");
    expect(row.leaderPartyId).toBe("2");
    expect(row.shares).toEqual([{ name: "Bo", partyId: "2", color: "#dc2626", pct: 100 }]);
  });
});

describe("seat placement map colors", () => {
  const data = {
    mode: "seatConsistent",
    viewBox: "0 0 1 1",
    subdivisions: [
      {
        id: "CA-FED-2023-10001",
        name: "Riding",
        path: "M0,0Z",
        votes: { a: 70, b: 30 },
        margin: -40,
        winner: "b",
      },
    ],
    candidateNames: { a: "A", b: "B" },
    candidateParties: { a: "1", b: "2" },
    partyColors: { "1": "#ff0000", "2": "#0000ff" },
  };
  it("colors the assigned winner while retaining the actual ballot shares", () => {
    const row = unitRowsFrom(data, "#111111")[0];
    expect(row.leaderPartyId).toBe("2");
    expect(row.shares.map((s) => s.pct)).toEqual([70, 30]);
    expect(row.fill).toBe(
      unitRowsFrom(
        { ...data, subdivisions: [{ ...data.subdivisions[0], votes: {} }] },
        "#111111"
      )[0].fill
    );
  });
  it("leaves a vacant riding neutral instead of coloring its vote leader", () => {
    expect(
      unitRowsFrom(
        { ...data, subdivisions: [{ ...data.subdivisions[0], winner: "" }] },
        "#111111"
      )[0]
    ).toMatchObject({ fill: "#111111", leaderPartyId: "" });
  });
  it("keeps vote-leader coloring on ordinary county and primary projections", () => {
    expect(unitRowsFrom({ ...data, mode: "projected" }, "#111111")[0].leaderPartyId).toBe("1");
  });
});
