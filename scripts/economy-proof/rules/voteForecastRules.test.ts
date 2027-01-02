import { describe, expect, it } from "vitest";
import type { Race } from "./raceRules";
import { leftOut } from "./voteCaptureRules";
import { lastWinners, markForecasts, type KeptForecast } from "./voteForecastRules";

const race = (
  id: string,
  seat: string,
  endTurn: number,
  winner: string,
  finished = true
): Race => ({
  id,
  country: "US",
  kind: "senate",
  region: seat,
  seat,
  endTurn,
  finished,
  party: new Map([
    ["first", winner],
    ["other", "9"],
  ]),
  standings: [
    {
      turn: endTurn,
      votes: new Map([
        ["first", 60],
        ["other", 40],
      ]),
      seats: new Map(),
    },
  ],
});
const forecast = (turn: number, calls: KeptForecast["calls"], plain = true): KeptForecast => ({
  madeAt: "",
  turn,
  commit: "",
  plain,
  calls,
});

describe("marking forecasts made before voting", () => {
  it("knows who held a seat at the time, not who won it later", () => {
    const races = [race("new", "TX", 200, "2"), race("old", "TX", 100, "1")];
    expect(lastWinners(races, 150).get("TX")).toBe("1");
    expect(lastWinners(races, 200).get("TX")).toBe("2");
    expect(lastWinners([race("open", "TX", 200, "2", false)], 250).size).toBe(0);
  });

  it("compares with the same party winning again, and needs enough election days", () => {
    const days = [100, 110, 120, 130, 140];
    const races = days.map((day) => race(`r${day}`, "TX", day, "1"));
    const made = days.map((day) =>
      forecast(day - 20, [{ race: `r${day}`, party: "1", lastTime: "2" }])
    );
    expect(markForecasts(made, races)[0]).toMatchObject({
      ahead: "1 to 24",
      right: 1,
      sameAgain: 0,
      electionDays: 5,
      grade: "beats the same party again",
    });
    expect(markForecasts(made.slice(1), races)[0].grade).toBe("too few elections");
  });

  it("counts a race once, and skips what-ifs, open races and late forecasts", () => {
    const call = [{ race: "r", party: "1", lastTime: "1" }];
    const over = [race("r", "TX", 100, "1")];
    expect(markForecasts([forecast(80, call), forecast(82, call)], over)[0].races).toBe(1);
    expect(markForecasts([forecast(80, call, false), forecast(100, call)], over)).toEqual([]);
    expect(markForecasts([forecast(80, call)], [race("r", "TX", 100, "1", false)])).toEqual([]);
  });
});

describe("chances given before voting", () => {
  it("compares what was said with what happened, for races and for chambers", () => {
    const over = [race("a", "TX", 100, "1"), race("b", "FL", 100, "2"), race("c", "ME", 100, "1")];
    const calls = over.map(({ id }) => ({ race: id, party: "1", lastTime: null, chance: 0.6 }));
    const made: KeptForecast = {
      ...forecast(
        80,
        calls.map((call) => ({ ...call, lastTime: "1" }))
      ),
      chambers: [{ country: "US", kind: "senate", endTurn: 100, party: "1", chance: 0.7 }],
    };
    const [mark] = markForecasts([made], over);
    expect(mark.said).toBeCloseTo(0.6);
    expect(mark.happened).toBeCloseTo(2 / 3);
    expect(mark).toMatchObject({ chambers: 1, chambersSaid: 0.7, chambersHappened: 1 });
  });
});

describe("what the vote reads", () => {
  it("names a table the live game has and the copy left out", () => {
    expect(leftOut(["states", "newTable", "gone"], ["states", "newTable"])).toEqual(["newTable"]);
    expect(leftOut(["notifications"], ["notifications"])).toEqual([]);
  });
});
