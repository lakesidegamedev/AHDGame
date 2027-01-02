import { describe, expect, it } from "vitest";
import { callRace, leadingParty, seatsByParty, winnerOf, type Race } from "./raceRules";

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
});
