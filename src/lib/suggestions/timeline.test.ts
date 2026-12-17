import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { suggestionReview, suggestionTimeline } from "./timeline";

const createdAt = new Date("2026-03-07T18:00:00Z");
const dueAt = "2026-03-10T18:00:00.000Z";
const plannedAt = new Date("2026-03-09T18:00:00Z");
const doneAt = new Date("2026-03-11T18:00:00Z");

describe("suggestion timeline", () => {
  it("measures 72 elapsed hours and leaves acknowledgments out of the first decision", () => {
    const suggestion = {
      createdAt,
      status: "not_reviewed" as const,
      statusHistory: [{ at: plannedAt, status: "not_reviewed", publicUpdate: "Checking this." }],
    };
    expect(suggestionReview(suggestion)).toEqual({ dueAt, decidedAt: null });
    expect(suggestionTimeline(suggestion).at(-1)).toEqual({
      at: plannedAt.toISOString(),
      kind: "update",
      message: "Checking this.",
    });
  });

  it("uses the first decision through implementation, ignores private edits, and only returns public copy", () => {
    const suggestion = {
      createdAt,
      status: "completed" as const,
      statusHistory: [
        { at: doneAt, status: "implemented", publicUpdate: "You can use it in the CEO office." },
        {
          at: new Date("2026-03-08T18:00:00Z"),
          status: "planned",
          note: "content update: priority",
        },
        { at: plannedAt, status: "planned", by: "private-actor", note: "Private triage notes" },
        { at: doneAt, status: "completed", note: "Internal follow-up" },
      ],
    };
    expect(suggestionTimeline(suggestion)).toEqual([
      { kind: "submitted", at: createdAt.toISOString() },
      { kind: "planned", at: plannedAt.toISOString() },
      { kind: "completed", at: doneAt.toISOString(), message: "You can use it in the CEO office." },
    ]);
    expect(suggestionReview(suggestion)).toEqual({ dueAt, decidedAt: plannedAt.toISOString() });
  });

  it("shows a known legacy status date and leaves undated legacy decisions unknown", () => {
    const suggestion = { createdAt, status: "planned" as const };
    expect(suggestionReview(suggestion)).toEqual({ dueAt, decidedAt: null });
    expect(suggestionReview({ ...suggestion, statusChangedAt: plannedAt })).toEqual({
      dueAt,
      decidedAt: plannedAt.toISOString(),
    });
  });

  it("distinguishes a merge from a decision to decline", () => {
    const suggestion = {
      createdAt,
      status: "not_implementing" as const,
      mergedInto: new ObjectId(),
      mergedAt: plannedAt,
      statusHistory: [{ at: plannedAt, status: "not_implementing", event: "merged" as const }],
    };
    expect(suggestionTimeline(suggestion)).toEqual([
      { kind: "submitted", at: createdAt.toISOString() },
      { kind: "merged", at: plannedAt.toISOString() },
    ]);
    expect(suggestionReview(suggestion)).toEqual({ dueAt, decidedAt: plannedAt.toISOString() });
  });
});
