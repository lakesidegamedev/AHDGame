import { describe, expect, it } from "vitest";
import {
  baseLocaleCode,
  likelyMatchesTargetLocale,
  normalizeTranslationInput,
  sanitizeTranslatedText,
  validateTranslationPayload,
} from "./rules";

describe("translation rules", () => {
  it("normalizes whitespace runs and line endings without regex", () => {
    expect(normalizeTranslationInput("  hello   world\t\tagain  ")).toBe("hello world again");
    expect(normalizeTranslationInput("first  line\r\n\r\n\r\nsecond   line")).toBe(
      "first line\n\nsecond line"
    );
    expect(normalizeTranslationInput("one\ntwo")).toBe("one\ntwo");
  });

  it("extracts base locale codes", () => {
    expect(baseLocaleCode("en-US")).toBe("en");
    expect(baseLocaleCode("pt_BR")).toBe("pt");
    expect(baseLocaleCode("de")).toBe("de");
  });

  it("skips very short strings, numbers, URLs, and symbols", () => {
    expect(likelyMatchesTargetLocale("ok", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("1234567890", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("https://example.com/some/path", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("!!! ??? ---", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("user@example.com", "en")).toBe(true);
  });

  it("detects non-Latin scripts as needing translation for Latin-script targets", () => {
    expect(likelyMatchesTargetLocale("Привет, как дела?", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("こんにちは世界", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("我们需要降低税收", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("안녕하세요 여러분", "de")).toBe(false);
    expect(likelyMatchesTargetLocale("مرحبا بالعالم", "es")).toBe(false);
    expect(likelyMatchesTargetLocale("שלום עולם", "fr")).toBe(false);
    expect(likelyMatchesTargetLocale("Καλημέρα κόσμε", "pt")).toBe(false);
    expect(likelyMatchesTargetLocale("नमस्ते दुनिया", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("สวัสดีชาวโลก", "en")).toBe(false);
  });

  it("skips plain English text for English target and flags obvious foreign Latin text", () => {
    expect(likelyMatchesTargetLocale("The senate passed the bill today.", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("Lower corporate taxes immediately", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("No new taxes today", "en")).toBe(true);
    expect(likelyMatchesTargetLocale("My son voted yes", "en")).toBe(true);

    expect(likelyMatchesTargetLocale("Wir brauchen eine neue Steuerreform", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Necesitamos aprobar esta ley hoy", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("El presidente firmó el decreto", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Nous devons voter cette loi", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Precisamos votar essa lei agora", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Große Änderungen für die Wirtschaft", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Dobbiamo approvare questa legge oggi", "en")).toBe(false);
    expect(likelyMatchesTargetLocale("Il senato ha votato più tasse", "en")).toBe(false);
  });

  it("handles non-English Latin targets", () => {
    expect(likelyMatchesTargetLocale("Der Senat hat das Gesetz heute verabschiedet", "de")).toBe(
      true
    );
    expect(likelyMatchesTargetLocale("The senate passed the bill today", "de")).toBe(false);
    expect(likelyMatchesTargetLocale("Bonjour tout le monde", "fr")).toBe(true);
    expect(likelyMatchesTargetLocale("Hello everyone, thanks for voting", "fr")).toBe(false);
    expect(likelyMatchesTargetLocale("Il senato ha approvato questa legge oggi", "it")).toBe(true);
    expect(likelyMatchesTargetLocale("The senate passed the bill today", "it")).toBe(false);
    expect(likelyMatchesTargetLocale("Привет, как дела?", "it")).toBe(false);
  });

  it("sanitizes em and en dashes", () => {
    expect(sanitizeTranslatedText("Tax cut \u2014 phase 1 \u2013 2")).toBe("Tax cut, phase 1 - 2");
  });

  it("validates translation payloads", () => {
    expect(validateTranslationPayload(null, "hello", "en")).toBeNull();
    expect(
      validateTranslationPayload(
        {
          detectedLanguage: "de",
          detectedLanguageName: "German",
          translatedText: "Lower taxes \u2014 now \u2013 please",
          alreadyInTarget: false,
        },
        "Steuern senken",
        "en"
      )
    ).toEqual({
      detectedLanguage: "de",
      detectedLanguageName: "German",
      translatedText: "Lower taxes, now - please",
      alreadyInTarget: false,
    });
    expect(
      validateTranslationPayload(
        {
          detectedLanguage: "EN",
          detectedLanguageName: "English",
          translatedText: "Hello world",
          alreadyInTarget: true,
        },
        "Hello world",
        "en"
      )
    ).toEqual({
      detectedLanguage: "en",
      detectedLanguageName: "English",
      translatedText: "Hello world",
      alreadyInTarget: true,
    });
    expect(
      validateTranslationPayload(
        {
          detectedLanguage: "",
          detectedLanguageName: "Unknown",
          translatedText: "hi",
          alreadyInTarget: false,
        },
        "hi",
        "en"
      )
    ).toBeNull();
  });
});
