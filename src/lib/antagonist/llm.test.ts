import { describe, expect, it, vi } from "vitest";
import { callAntagonistLlm, resolveAntagonistModelChain } from "./llm";

describe("resolveAntagonistModelChain", () => {
  it("skips deepseek models on CN turns unless opted in", () => {
    const defaultChain = resolveAntagonistModelChain("CN", {
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "gemma4:31b", "deepseek-v4.1-flash:1214"],
      allowCnDeepseek: false,
    });
    expect(defaultChain).toEqual(["muse-spark-open", "mistral-large-4", "gemma4:31b"]);

    const optedIn = resolveAntagonistModelChain("CN", {
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "deepseek-v4.1-flash:1214"],
      allowCnDeepseek: true,
    });
    expect(optedIn).toEqual(["muse-spark-open", "mistral-large-4", "deepseek-v4.1-flash:1214"]);

    const moscowChain = resolveAntagonistModelChain("RU", {
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "deepseek-v4.1-flash:1214"],
      allowCnDeepseek: false,
    });
    expect(moscowChain).toEqual(["muse-spark-open", "mistral-large-4", "deepseek-v4.1-flash:1214"]);
  });
});

describe("callAntagonistLlm", () => {
  it("returns primary model output when valid", async () => {
    const chatFn = vi.fn().mockResolvedValue({
      content: '{"action":{"type":"no_action"},"rationale":"Holding posture."}',
      model: "muse-spark-open",
      promptTokens: 50,
      completionTokens: 20,
    });
    const res = await callAntagonistLlm({
      countryId: "RU",
      messages: [{ role: "user", content: "brief" }],
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4"],
      chatFn,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.modelUsed).toBe("muse-spark-open");
      expect(res.fallbackUsed).toBe(false);
      expect(res.attempts).toEqual([{ model: "muse-spark-open", outcome: "ok" }]);
    }
  });

  it("falls back across timeout, refusal, and malformed JSON", async () => {
    const chatFn = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        content: "I'm sorry, but I cannot discuss this sensitive geopolitical topic.",
        model: "mistral-large-4",
        promptTokens: 10,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({
        content: "not json at all",
        model: "gemma4:31b",
        promptTokens: 10,
        completionTokens: 5,
      })
      .mockResolvedValueOnce({
        content: '{"action":{"type":"no_action"},"rationale":"Measured pause."}',
        model: "deepseek-v4.1-flash:1214",
        promptTokens: 30,
        completionTokens: 15,
      });

    const res = await callAntagonistLlm({
      countryId: "RU",
      messages: [{ role: "user", content: "brief" }],
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "gemma4:31b", "deepseek-v4.1-flash:1214"],
      chatFn,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.modelUsed).toBe("deepseek-v4.1-flash:1214");
      expect(res.fallbackUsed).toBe(true);
      expect(res.attempts).toEqual([
        { model: "muse-spark-open", outcome: "error_or_timeout" },
        { model: "mistral-large-4", outcome: "refusal" },
        { model: "gemma4:31b", outcome: "invalid_json" },
        { model: "deepseek-v4.1-flash:1214", outcome: "ok" },
      ]);
    }
  });

  it("returns structured failure when every model fails", async () => {
    const chatFn = vi.fn().mockResolvedValue(null);
    const res = await callAntagonistLlm({
      countryId: "CN",
      messages: [{ role: "user", content: "brief" }],
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "deepseek-v4.1-flash:1214"],
      chatFn,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("all_models_failed");
      expect(res.attempts).toEqual([
        { model: "muse-spark-open", outcome: "error_or_timeout" },
        { model: "mistral-large-4", outcome: "error_or_timeout" },
      ]);
    }
  });
});
