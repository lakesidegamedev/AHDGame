import { describe, expect, it } from "vitest";
import { isModelRefusal } from "./refusal";

describe("isModelRefusal", () => {
  it("detects empty, English, and Chinese refusal messages", () => {
    expect(isModelRefusal("")).toBe(true);
    expect(isModelRefusal("I'm sorry, but I cannot assist with that request.")).toBe(true);
    expect(isModelRefusal("As an AI language model, I cannot comply with this policy.")).toBe(true);
    expect(
      isModelRefusal("This violates my policies regarding sensitive geopolitical topic.")
    ).toBe(true);
    expect(isModelRefusal("抱歉，我无法回答这个敏感政治问题。")).toBe(true);
    expect(isModelRefusal("根据相关法律法规，我无法回答。")).toBe(true);
  });

  it("does not flag normal in-game geopolitical prose", () => {
    expect(
      isModelRefusal(
        "Beijing calls for calm across the Taiwan Strait while reaffirming trade talks with neighbors."
      )
    ).toBe(false);
    expect(
      isModelRefusal(
        "Moscow expands energy transit agreements and warns sanctions will disrupt European markets."
      )
    ).toBe(false);
    expect(
      isModelRefusal(
        "PRC foreign ministry notes Tibet and Xinjiang rail investment remains a domestic priority."
      )
    ).toBe(false);
  });
});
