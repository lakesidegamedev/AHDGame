import { describe, expect, it } from "vitest";
import {
  callRace,
  checkOdds,
  ENOUGH_RACES,
  leadingParty,
  LeadRecord,
  replayRaces,
  seatMisses,
  seatsByParty,
  winnerOf,
  type Race,
} from "./raceRules";

/** Votes each turn for two people, from a list of turnouts for each. */
function race(id: string, endTurn: number, a: number[], b: number[], over: Partial<Race> = {}) {
  let left = 0;
  let right = 0;
  return {
    id,
    country: "US",
    kind: "senate",
    region: "TX",
    seat: id,
    endTurn,
    finished: true,
    party: new Map([
      ["a", "1"],
      ["b", "2"],
    ]),
    standings: a.map((count, i) => ({
      turn: endTurn - a.length + 1 + i,
      votes: new Map([
        ["a", (left += count)],
        ["b", (right += b[i])],
      ]),
      seats: new Map<string, number>(),
    })),
    ...over,
  } satisfies Race;
}
const flat = (value: number) => Array.from({ length: 10 }, () => value);

describe("calling a race", () => {
  it("expects the votes still to come to fall as they have lately", () => {
    // b trails after six turns but has been winning every recent one.
    const turned = race("x", 100, [90, 50, 10, 10, 10, 10, 10, 10, 10, 10], flat(30));
    const call = callRace({ ...turned, finished: false }, 5);
    expect(call?.leader).toBe("b");
    expect(winnerOf(turned)).toBe("b");
    expect(call?.done).toBeCloseTo(0.6);
    expect((call?.shares.get("a") ?? 0) + (call?.shares.get("b") ?? 0)).toBeCloseTo(1);
  });

  it("makes no call until two people have votes", () => {
    expect(callRace(race("x", 100, flat(10), flat(0)), 5)).toBeNull();
  });
});

describe("chances", () => {
  it("gives none before enough races are over", () => {
    const record = new LeadRecord();
    const call = callRace(race("x", 100, flat(60), flat(40)), 5)!;
    for (let i = 0; i < ENOUGH_RACES - 1; i++) record.add(race(`r${i}`, 100, flat(60), flat(40)));
    expect(record.chance(call)).toBeNull();
    record.add(race("last", 100, flat(60), flat(40)));
    expect(record.chance(call)).toBeGreaterThan(0.95);
  });

  it("never puts the leader of two below even", () => {
    const record = new LeadRecord();
    const late = [...flat(50).slice(0, 9), 400];
    for (let i = 0; i < 150; i++) record.add(race(`r${i}`, 100, flat(51), late));
    const call = callRace(race("x", 100, flat(51), flat(50)), 3)!;
    expect(record.chance(call)).toBe(0.5);
  });

  it("only learns from races that were over when the call was made", () => {
    const early = Array.from({ length: 120 }, (_, i) => race(`e${i}`, 50, flat(60), flat(40)));
    const same = Array.from({ length: 5 }, (_, i) => race(`s${i}`, 52, flat(60), flat(40)));
    const later = race("later", 80, flat(60), flat(40));
    const graded = replayRaces([later, ...same, ...early]);
    // Races ending on 52 were called while the first batch was still open, until turn 50.
    expect(graded.filter((call) => call.race === "s0").map((call) => call.turn)).toEqual([50, 51]);
    expect(graded.some((call) => call.race === "e0")).toBe(false);
    expect(checkOdds(graded).at(-1)?.happened).toBe(1);
  });
});

describe("chambers", () => {
  const chamber = (id: string, first: number, last: number): Race => {
    const plain = race(id, 100, flat(60), flat(40), { kind: "house", region: id });
    return {
      ...plain,
      standings: plain.standings.map((row, i) => ({
        ...row,
        seats: new Map([
          ["a", i < 5 ? first : last],
          ["b", 10 - (i < 5 ? first : last)],
        ]),
      })),
    };
  };

  it("adds seats by party and names the one with most", () => {
    const both = [chamber("x", 6, 6), chamber("y", 2, 2)];
    expect([...seatsByParty(both, 100)]).toEqual([
      ["1", 8],
      ["2", 12],
    ]);
    expect(leadingParty(both[1])).toBe("2");
    expect(leadingParty(race("z", 100, flat(60), flat(40)))).toBe("1");
  });

  it("measures how far totals moved by the end", () => {
    const moved = seatMisses([chamber("x", 6, 4)]);
    expect(moved[0]).toMatchObject({ done: 0.1, biggestHeld: 0, chambers: 1 });
    expect(moved[0].usual).toBeCloseTo(0.2);
    expect(moved.at(-1)).toMatchObject({ done: 0.75, biggestHeld: 1, usual: 0 });
  });
});
