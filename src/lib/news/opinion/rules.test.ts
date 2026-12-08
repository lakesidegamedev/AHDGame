import { describe, expect, it } from "vitest";
import { isOpinionVisible, validateOpinionDraft } from "./rules";

describe("op-ed desk rules", () => {
  it("accepts a title and body inside the limits", () => {
    const result = validateOpinionDraft({ title: "A serious title", content: "x".repeat(400) });
    expect(result.ok).toBe(true);
  });

  it("rejects short titles and bodies", () => {
    expect(validateOpinionDraft({ title: "short", content: "x".repeat(400) }).ok).toBe(false);
    expect(validateOpinionDraft({ title: "A serious title", content: "too short" }).ok).toBe(false);
  });

  it("only publishes approved pieces", () => {
    expect(isOpinionVisible({ opinion: { status: "approved" } })).toBe(true);
    expect(isOpinionVisible({ opinion: { status: "pending" } })).toBe(false);
    expect(isOpinionVisible({})).toBe(false);
  });
});
