import { describe, expect, it } from "vitest";
import { gradeOutlook, standingAt, Teacher, trackOf, type Track } from "./outlookRules";

/** Fixed pseudo-random knocks between -0.5 and 0.5. */
function noise(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  };
}

const TURNS = 900;

/** Ten made-up countries, each moved on every turn by the given step. */
const world = (seed: number, step: (value: number, knock: number, who: number) => number) => {
  const next = noise(seed);
  return Array.from({ length: 10 }, (_, who) => {
    let value = 5;
    const rows = Array.from({ length: TURNS }, (_unused, turn) => {
      value = step(value, next(), who);
      return { turn, value: Math.exp(value) };
    });
    return trackOf(String(who), rows, TURNS - 1, "amount");
  });
};
const growing = (seed: number) =>
  world(seed, (value, knock, who) => value + 0.002 * (who + 1) + knock * 0.02);
const settling = (seed: number) => world(seed, (value, knock) => 5 + (value - 5) * 0.9 + knock);
const wandering = (seed: number) => world(seed, (value, knock) => value + knock * 0.05);
const grade = (tracks: Track[], ahead: number) => gradeOutlook(new Teacher(tracks, ahead), ahead)!;

describe("outlook", () => {
  it("finds growth that lasts and figures that return to normal", () => {
    for (const seed of [3, 7, 11]) {
      expect(grade(growing(seed), 72)).toMatchObject({ grade: "beats no change" });
      expect(grade(settling(seed), 72)).toMatchObject({ grade: "beats no change" });
    }
  });

  it("finds nothing in figures that only wander", () => {
    for (const seed of [3, 7, 11, 19, 23, 31])
      expect(grade(wandering(seed), 72).grade).toBe("no better than no change");
  });

  it("calls a short record early signs, never more", () => {
    expect(grade(growing(3), 168).separate).toBeLessThan(5);
    expect(grade(growing(3), 168).grade).toBe("early signs");
  });

  it("gives ranges that hold about as often as they claim", () => {
    for (const tracks of [growing(5), settling(5), wandering(5)]) {
      const { inside } = grade(tracks, 24);
      expect(inside).toBeGreaterThan(0.72);
      expect(inside).toBeLessThan(0.92);
    }
  });

  it("never sees past the turn it forecasts from", () => {
    const calm = growing(9);
    const changed = calm.map((track) => ({
      ...track,
      usual: new Map<number, number>(),
      values: track.values.map((value, turn) => (turn > 600 ? 1 : value)),
    }));
    const before = new Teacher(calm, 72);
    const after = new Teacher(changed, 72);
    expect(after.forecast(changed[0], 600)).toEqual(before.forecast(calm[0], 600));
    const early = (teacher: Teacher) => teacher.replays.filter((row) => row.turn + 72 <= 600);
    expect(early(before).length).toBeGreaterThan(5);
    expect(early(after)).toEqual(early(before));
  });

  it("lets a wilder world widen ranges and never change the forecast", () => {
    const calm = growing(5);
    const wild = new Teacher(
      world(5, (value, knock) => value + knock * 0.5),
      72
    );
    const alone = new Teacher(calm, 72).forecast(calm[0], TURNS - 1)!;
    const both = new Teacher(calm, 72, [wild]).forecast(calm[0], TURNS - 1)!;
    expect(both.expected).toBe(alone.expected);
    expect(both.high - both.low).toBeGreaterThan(alone.high - alone.low);
  });

  /** What the other figures would say, for every turn stood at. */
  const besideBy = (tracks: Track[], say: (track: Track, turn: number) => number) =>
    new Map(
      standingAt(TURNS - 1).map((turn) => [
        turn,
        new Map(tracks.map((track) => [track.who, say(track, turn)])),
      ])
    );

  it("listens to other figures that know more, and drops ones that mislead", () => {
    const tracks = wandering(7);
    const alone = gradeOutlook(new Teacher(tracks, 72), 72)!;
    const moved = (track: Track, turn: number) => {
      const by = track.values[turn + 72] - track.values[turn];
      return Number.isFinite(by) ? by : 0;
    };
    const wise = gradeOutlook(new Teacher(tracks, 72, [], besideBy(tracks, moved)), 72)!;
    expect(wise.grade).toBe("beats no change");
    const wrong = besideBy(tracks, (track, turn) => -moved(track, turn));
    const fooled = new Teacher(tracks, 72, [], wrong);
    const late = fooled.replays.filter((row) => row.turn > 400);
    for (const row of late) expect(row.miss).toBeCloseTo(row.byShare[1], 9);
    expect(gradeOutlook(fooled, 72)!.grade).toBe(alone.grade);
  });

  it("lets a young world learn from one that is over", () => {
    const young = growing(3).map((track) => ({ ...track, values: track.values.slice(0, 260) }));
    expect(gradeOutlook(new Teacher(young, 72), 72)!.starts).toBeLessThan(3);
    const older = new Teacher(growing(5), 72);
    expect(gradeOutlook(new Teacher(young, 72, [older]), 72)!.starts).toBeGreaterThan(1);
    expect(new Teacher(young, 100, [new Teacher(growing(5), 100)]).replays[0].turn).toBe(144);
  });

  it("carries a figure over a short gap but not a long one", () => {
    const track = trackOf("a", [{ turn: 0, value: 4 }], 60, "rate");
    expect(track.values[30]).toBe(4);
    expect(track.values[31]).toBeNaN();
  });

  it("says nothing without enough history", () => {
    const young = growing(3).map((track) => ({ ...track, values: track.values.slice(0, 100) }));
    expect(gradeOutlook(new Teacher(young, 72), 72)).toBeNull();
  });
});
