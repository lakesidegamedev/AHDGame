import { afterEach, describe, expect, it, vi } from "vitest";
import { servicesConfig } from "@/lib/config/services";
import {
  BLOCKED_CN_ANTAGONIST_MODEL_TOKENS,
  callAntagonistLlm,
  isBlockedCnAntagonistModel,
  resolveAntagonistModelChain,
} from "./llm";

describe("servicesConfig antagonist defaults", () => {
  const originalFallback = process.env.ANTAGONIST_FALLBACK_MODELS;
  const originalAllowCn = process.env.ANTAGONIST_ALLOW_CN_MODELS;

  afterEach(() => {
    if (originalFallback === undefined) delete process.env.ANTAGONIST_FALLBACK_MODELS;
    else process.env.ANTAGONIST_FALLBACK_MODELS = originalFallback;
    if (originalAllowCn === undefined) delete process.env.ANTAGONIST_ALLOW_CN_MODELS;
    else process.env.ANTAGONIST_ALLOW_CN_MODELS = originalAllowCn;
  });

  it("drops deepseek from default antagonistFallbackModels", () => {
    delete process.env.ANTAGONIST_FALLBACK_MODELS;
    expect(servicesConfig.antagonistFallbackModels()).toEqual(["mistral-large-4", "gemma4:31b"]);
  });

  it("defaults antagonistAllowCnModels to false unless set to true", () => {
    delete process.env.ANTAGONIST_ALLOW_CN_MODELS;
    expect(servicesConfig.antagonistAllowCnModels()).toBe(false);
    process.env.ANTAGONIST_ALLOW_CN_MODELS = "true";
    expect(servicesConfig.antagonistAllowCnModels()).toBe(true);
  });
});

describe("resolveAntagonistModelChain", () => {
  it("blocks all Chinese-origin model tokens across every country by default", () => {
    const blockedCandidates = [
      "deepseek-v4.1-flash:1214",
      "Qwen3-32B",
      "glm-4.5",
      "MiMo-7B",
      "hunyuan-turbo",
      "hy4-preview",
      "big-pickle-1",
      "iceman-pro",
    ];
    for (const model of blockedCandidates) {
      expect(isBlockedCnAntagonistModel(model), model).toBe(true);
    }
    expect(BLOCKED_CN_ANTAGONIST_MODEL_TOKENS).toEqual([
      "deepseek",
      "qwen",
      "glm",
      "mimo",
      "hunyuan",
      "hy4",
      "big-pickle",
      "iceman",
    ]);

    for (const countryId of ["CN", "RU", "DE", "US"] as const) {
      const chain = resolveAntagonistModelChain(countryId, {
        primaryModel: "muse-spark-open",
        fallbackModels: ["mistral-large-4", "gemma4:31b", ...blockedCandidates],
        allowCnModels: false,
      });
      expect(chain).toEqual(["muse-spark-open", "mistral-large-4", "gemma4:31b"]);
    }

    const optedIn = resolveAntagonistModelChain("RU", {
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "deepseek-v4.1-flash:1214", "qwen3-32b"],
      allowCnModels: true,
    });
    expect(optedIn).toEqual([
      "muse-spark-open",
      "mistral-large-4",
      "deepseek-v4.1-flash:1214",
      "qwen3-32b",
    ]);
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

  it("falls back across timeout, refusal, and malformed JSON using non-CN models", async () => {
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
        model: "llama-4-scout",
        promptTokens: 30,
        completionTokens: 15,
      });

    const res = await callAntagonistLlm({
      countryId: "RU",
      messages: [{ role: "user", content: "brief" }],
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "gemma4:31b", "llama-4-scout"],
      chatFn,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.modelUsed).toBe("llama-4-scout");
      expect(res.fallbackUsed).toBe(true);
      expect(res.attempts).toEqual([
        { model: "muse-spark-open", outcome: "error_or_timeout" },
        { model: "mistral-large-4", outcome: "refusal" },
        { model: "gemma4:31b", outcome: "invalid_json" },
        { model: "llama-4-scout", outcome: "ok" },
      ]);
    }
  });

  it("skips blocked CN fallback models on all countries and fails cleanly if all others fail", async () => {
    const chatFn = vi.fn().mockResolvedValue(null);
    const res = await callAntagonistLlm({
      countryId: "RU",
      messages: [{ role: "user", content: "brief" }],
      primaryModel: "muse-spark-open",
      fallbackModels: ["mistral-large-4", "deepseek-v4.1-flash:1214", "qwen3-32b"],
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
