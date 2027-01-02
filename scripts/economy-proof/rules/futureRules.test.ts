import { describe, expect, it } from "vitest";
import {
  chamberOdds,
  chooseWidening,
  contestAt,
  dice,
  ENOUGH_PAST,
  lastStretch,
  learnPast,
  playOut,
  rangeOf,
  VOTING_TURNS,
  WIDENINGS,
  type Contest,
} from "./futureRules";
import type { Race } from "./raceRules";

/** A race of two in which each turn's vote wanders a little around a starting share. */
function race(id: number, endTurn: number, share: number, random: () => number): Race {
  let left = 0;
  let right = 0;
  let now = share;
  return {
    id: String(id),
    country: "US",
    kind: "senate",
    region: String(id),
    seat: String(id),
    endTurn,
    finished: true,
    party: new Map([
      ["a", "1"],
      ["b", "2"],
    ]),
    standings: Array.from({ length: VOTING_TURNS }, (_, i) => {
      now = Math.min(0.95, Math.max(0.05, now + (random() - 0.5) * 0.03));
      return {
        turn: endTurn - VOTING_TURNS + 1 + i,
        votes: new Map([
          ["a", (left += 1000 * now)],
          ["b", (right += 1000 * (1 - now))],
        ]),
        seats: new Map<string, number>(),
      };
    }),
  };
}

const random = dice(5);
const races = Array.from({ length: 400 }, (_, i) =>
  race(i, 100 + 30 * (i % 40), 0.3 + 0.4 * random(), random)
);
const past = learnPast(races, 0)!;
const at = (share: number, over: Partial<Contest> = {}): Contest => ({
  group: "US|senate",
  party: ["1", "2"],
  now: Float64Array.from([share, 1 - share]),
  counted: Float64Array.from([0, 0]),
  each: 1000,
  left: VOTING_TURNS,
  wait: 0,
  ...over,
});
const firstShare = (contest: Contest, widen = 1, seed = 1) => {
  const [ending] = playOut([contest], past, dice(seed));
  return Array.from({ length: 400 }, (_, i) => {
    const [a, b] = ending(i, widen);
    return a / (a + b);
  });
};
const width = (values: number[]) => {
  const [low, high] = rangeOf(values);
  return high - low;
};
const wins = (values: number[]) => values.filter((value) => value > 0.5).length / values.length;

describe("possible endings", () => {
  it("learns nothing from too few races", () => {
    expect(learnPast(races.slice(0, ENOUGH_PAST - 1), 0)).toBeNull();
    expect(learnPast(races, 0)).not.toBeNull();
  });

  it("gives an even race even odds and a wide lead near certainty", () => {
    expect(wins(firstShare(at(0.5)))).toBeGreaterThan(0.35);
    expect(wins(firstShare(at(0.5)))).toBeLessThan(0.65);
    expect(wins(firstShare(at(0.75)))).toBeGreaterThan(0.99);
  });

  it("is less sure the longer there is to wait, and when told to widen", () => {
    const soon = width(firstShare(at(0.5)));
    expect(width(firstShare(at(0.5, { wait: 48 })))).toBeGreaterThan(soon * 1.5);
    expect(width(firstShare(at(0.5, { left: 48 })))).toBeGreaterThan(soon * 1.3);
    expect(width(firstShare(at(0.5), 2))).toBeGreaterThan(soon * 1.5);
  });

  it("never takes back votes already counted", () => {
    const [ending] = playOut(
      [at(0.4, { counted: Float64Array.from([9000, 1000]), left: 5 })],
      past,
      dice(1)
    );
    for (let i = 0; i < 400; i++) {
      const votes = ending(i, 2.5);
      expect(votes[0]).toBeGreaterThanOrEqual(9000);
      expect(votes[1]).toBeGreaterThanOrEqual(1000);
      expect(votes[0] + votes[1]).toBeCloseTo(15_000);
    }
  });

  it("gives the same answer to the same question", () => {
    expect(firstShare(at(0.52), 1, 9)).toEqual(firstShare(at(0.52), 1, 9));
  });

  it("moves a party together across its races", () => {
    const swinging = { ...past, moves: past.moves.map((m) => m.map(() => 0)), swings: [0.1] };
    const [one, two] = playOut([at(0.5), at(0.5)], swinging, dice(3));
    for (let i = 0; i < 400; i++) expect(one(i, 1)).toEqual(two(i, 1));
  });

  it("keeps a race as it is when a move would leave nobody with votes", () => {
    const wiped = { ...past, moves: past.moves.map((m) => m.map(() => -1)), swings: [] };
    const [ending] = playOut([at(0.6)], wiped, dice(1));
    expect(ending(0, 2)[0]).toBeCloseTo(0.6 * 1000 * VOTING_TURNS);
  });

  it("has ranges that hold about as often as they claim", () => {
    const held = races.slice(0, 200).map((one) => {
      const [low, high] = rangeOf(firstShare(contestAt(one, 0)!, 1, Number(one.id)));
      const last = one.standings[VOTING_TURNS - 1].votes;
      const actual = last.get("a")! / (last.get("a")! + last.get("b")!);
      return actual >= low && actual <= high;
    });
    const share = held.filter(Boolean).length / held.length;
    expect(share).toBeGreaterThan(0.7);
    expect(share).toBeLessThan(0.95);
  });
});

describe("longer votes", () => {
  it("keeps the last stretch, without the votes counted before it", () => {
    const short = race(1, 100, 0.5, dice(2));
    const earlier = Array.from({ length: 5 }, (_, i) => ({
      turn: 71 + i,
      votes: new Map([
        ["a", 100 * (i + 1)],
        ["b", 300 * (i + 1)],
      ]),
      seats: new Map<string, number>(),
    }));
    const later = short.standings.map((row) => ({
      ...row,
      votes: new Map([...row.votes].map(([id, n]) => [id, n + (id === "a" ? 500 : 1500)])),
    }));
    const kept = lastStretch({ ...short, standings: [...earlier, ...later] })!;
    expect(kept.standings).toHaveLength(VOTING_TURNS);
    expect(kept.standings[0].votes.get("a")).toBeCloseTo(short.standings[0].votes.get("a")!);
    expect(contestAt(kept, 0)!.now[0]).toBeCloseTo(contestAt(short, 0)!.now[0]);
  });

  it("leaves out votes that were too short or skipped turns", () => {
    const short = race(1, 100, 0.5, dice(2));
    expect(lastStretch({ ...short, standings: short.standings.slice(1) })).toBeNull();
    const gap = short.standings.map((row, i) => (i === 0 ? { ...row, turn: row.turn - 3 } : row));
    expect(lastStretch({ ...short, standings: gap })).toBeNull();
  });
});

describe("widening", () => {
  const day = (enoughFrom: number) => ({
    day: 1,
    held: WIDENINGS.map((_, i) => Array.from({ length: 10 }, () => i >= enoughFrom)),
  });

  it("takes the least that held often enough, and the most when none did", () => {
    expect(chooseWidening([day(2), day(2)])).toBe(WIDENINGS[2]);
    expect(chooseWidening([day(99), day(99)])).toBe(WIDENINGS[WIDENINGS.length - 1]);
  });
});

describe("chambers", () => {
  const ending = (a: number, b: number) =>
    new Map([
      ["1", a],
      ["2", b],
    ]);

  it("counts chances over the endings and adds the seats that stay", () => {
    const up = [ending(6, 4), ending(6, 4), ending(6, 4), ending(3, 7)];
    const [first] = chamberOdds(up);
    expect(first).toMatchObject({ party: "1", seats: 6, most: 0.75, majority: 0.75 });
    const held = chamberOdds(up, new Map([["2", 10]]));
    expect(held[0]).toMatchObject({ party: "2", seats: 14, majority: 1 });
  });

  it("splits a tie for first and gives nobody a majority", () => {
    const odds = chamberOdds([ending(5, 5)]);
    expect(odds.map((one) => one.most)).toEqual([0.5, 0.5]);
    expect(odds.map((one) => one.majority)).toEqual([0, 0]);
  });
});
