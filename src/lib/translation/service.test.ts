import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { callOllamaChat } from "@/lib/ai/ollamaClient";
import {
  buildTranslationCacheKey,
  resetTranslationIndexStateForTests,
  translateTexts,
} from "./service";

vi.mock("@/lib/ai/ollamaClient", () => ({
  callOllamaChat: vi.fn(),
  parseJsonObjectFromText: (text: string) => {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return null;
    }
  },
}));

describe("translation service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTranslationIndexStateForTests();
    delete process.env.TRANSLATION_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.OLLAMA_API_KEY;
    delete process.env.TRANSLATION_BASE_URL;
    delete process.env.TRANSLATION_MODEL;
  });

  it("skips provider calls for text already likely matching target locale", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const db = createMockDb();

    const results = await translateTexts(
      db as unknown as Db,
      ["The senate passed the bill today.", "ok"],
      "en"
    );

    expect(callOllamaChat).not.toHaveBeenCalled();
    expect(results).toHaveLength(2);
    expect(results[0].translated).toBe(false);
    expect(results[0].alreadyInTarget).toBe(true);
    expect(results[1].translated).toBe(false);
  });

  it("returns cached translations via a single batched lookup without calling provider", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const db = createMockDb();
    const german = "Wir brauchen eine neue Steuerreform";
    const key = buildTranslationCacheKey(german, "en");

    db.collection("textTranslations").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: key,
          targetLocale: "en",
          detectedLanguage: "de",
          detectedLanguageName: "German",
          translatedText: "We need a new tax reform",
          alreadyInTarget: false,
          model: "deepseek-chat",
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      ]),
    });

    const results = await translateTexts(db as unknown as Db, [german, german], "en");

    expect(db.collection("textTranslations").find).toHaveBeenCalledOnce();
    expect(callOllamaChat).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({
      originalText: german,
      translatedText: "We need a new tax reform",
      detectedLanguage: "de",
      detectedLanguageName: "German",
      alreadyInTarget: false,
      translated: true,
    });
    expect(results[1].translatedText).toBe("We need a new tax reform");
  });

  it("calls DeepSeek without reasoning_effort and persists cache misses via bulkWrite", async () => {
    process.env.DEEPSEEK_API_KEY = "ds-key";
    const db = createMockDb();
    const textTranslations = db.collection("textTranslations") as unknown as Record<
      string,
      ReturnType<typeof vi.fn>
    >;
    textTranslations.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) });
    textTranslations.createIndex = vi.fn().mockResolvedValue("textTranslations_expiresAt_ttl");
    textTranslations.bulkWrite = vi.fn().mockResolvedValue({ ok: 1 });

    vi.mocked(callOllamaChat).mockResolvedValue({
      content: JSON.stringify({
        detectedLanguage: "de",
        detectedLanguageName: "German",
        translatedText: "We need a new tax reform \u2014 now",
        alreadyInTarget: false,
      }),
      model: "deepseek-chat",
      promptTokens: 50,
      completionTokens: 20,
    });

    const german = "Wir brauchen eine neue Steuerreform";
    const results = await translateTexts(db as unknown as Db, [german], "en");

    expect(callOllamaChat).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "ds-key",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        includeReasoningEffort: false,
      })
    );
    expect(results[0]).toMatchObject({
      translated: true,
      translatedText: "We need a new tax reform, now",
      detectedLanguage: "de",
      detectedLanguageName: "German",
    });
    expect(textTranslations.bulkWrite).toHaveBeenCalledOnce();
    expect(textTranslations.bulkWrite.mock.calls[0][0]).toHaveLength(1);
    expect(textTranslations.bulkWrite.mock.calls[0][0][0]).toMatchObject({
      updateOne: {
        upsert: true,
      },
    });
  });

  it("falls back to original text when no translation API key is configured", async () => {
    const db = createMockDb();
    db.collection("textTranslations").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const russian = "Привет, как дела сегодня?";
    const results = await translateTexts(db as unknown as Db, [russian], "en");

    expect(callOllamaChat).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({
      originalText: russian,
      translatedText: russian,
      translated: false,
    });
  });
});
