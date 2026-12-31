import { describe, expect, it } from "vitest";
import { finishMood, andyMood, longWaitMood, moodForStatus, type AndyMoodInput } from "./andyMood";

const base: AndyMoodInput = {
  busy: false,
  answering: false,
  alerting: false,
  flash: null,
  stepMood: "thinking",
  quietPeriods: 0,
  typing: false,
  rest: null,
};

describe("moodForStatus", () => {
  it("follows the phase Ask tags a step with", () => {
    expect(moodForStatus("anything", "search")).toBe("reading");
    expect(moodForStatus("anything", "read")).toBe("reading");
    expect(moodForStatus("anything", "live")).toBe("working");
    expect(moodForStatus("anything", "calc")).toBe("working");
    expect(moodForStatus("anything", "chart")).toBe("point");
    expect(moodForStatus("anything", "plan")).toBe("thinking");
  });

  it("falls back to the label's wording", () => {
    expect(moodForStatus("Searching the wiki")).toBe("reading");
    expect(moodForStatus("Reading the election code")).toBe("reading");
    expect(moodForStatus("Checking live game data")).toBe("working");
    expect(moodForStatus("Calculating the tax take")).toBe("working");
    expect(moodForStatus("Drawing a chart")).toBe("point");
    expect(moodForStatus("Mulling it over")).toBe("thinking");
    expect(moodForStatus(undefined, "unknown-phase")).toBe("thinking");
  });
});

describe("andyMood", () => {
  it("shows the alert before talking, then talks while words stream", () => {
    expect(andyMood({ ...base, busy: true, answering: true, alerting: true })).toBe("alert");
    expect(andyMood({ ...base, busy: true, answering: true })).toBe("talking");
  });

  it("nods at the ack, then follows the research step", () => {
    expect(andyMood({ ...base, busy: true, flash: "nod", stepMood: "reading" })).toBe("nod");
    expect(andyMood({ ...base, busy: true, stepMood: "reading" })).toBe("reading");
  });

  it("rotates waiting states when a step goes quiet", () => {
    const moods = [1, 2, 3].map((quietPeriods) =>
      andyMood({ ...base, busy: true, stepMood: "working", quietPeriods })
    );
    expect(moods).toEqual(["thinking", "glasses_peek", "tea_sip"]);
    expect(longWaitMood(3)).toBe("thinking");
  });

  it("listens while the player types and sleeps when left alone", () => {
    expect(andyMood({ ...base, typing: true })).toBe("listening");
    expect(andyMood(base)).toBe("idle");
    expect(andyMood({ ...base, rest: "sleeping", typing: true })).toBe("sleeping");
    expect(andyMood({ ...base, rest: "waking" })).toBe("waking");
  });
});

describe("finishMood", () => {
  it("reacts to how the answer went", () => {
    expect(finishMood({ usedMcp: true })).toBe("thumbs_up");
    expect(finishMood({})).toBe("idea");
    expect(finishMood({ error: "nope" })).toBe("error");
    expect(finishMood({ error: "limit", quota: true })).toBe("concerned");
    expect(finishMood({ stopped: true })).toBe("shrug");
  });
});
