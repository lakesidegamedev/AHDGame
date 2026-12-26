import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  matchAcceptLanguage,
} from "./locales";
import { DEFAULT_BROWSER_PREFERENCES, parseBrowserPreferences } from "@/lib/browserPreferences";

describe("locales", () => {
  it("ships all six supported locales with native labels", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "de", "es", "fr", "pt", "it"]);
    expect(DEFAULT_LOCALE).toBe("en");
    expect(LOCALE_LABELS).toEqual({
      en: "English",
      de: "Deutsch",
      es: "Español",
      fr: "Français",
      pt: "Português",
      it: "Italiano",
    });
  });

  it("validates supported locales strictly", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(isSupportedLocale(locale)).toBe(true);
    }
    expect(isSupportedLocale("ja")).toBe(false);
    expect(isSupportedLocale("pt-BR")).toBe(false);
    expect(isSupportedLocale("")).toBe(false);
    expect(isSupportedLocale(undefined)).toBe(false);
    expect(isSupportedLocale(null)).toBe(false);
  });
});

describe("matchAcceptLanguage", () => {
  it("returns null for empty, missing, or unsupported headers", () => {
    expect(matchAcceptLanguage(null)).toBeNull();
    expect(matchAcceptLanguage(undefined)).toBeNull();
    expect(matchAcceptLanguage("")).toBeNull();
    expect(matchAcceptLanguage("*")).toBeNull();
    expect(matchAcceptLanguage("ja-JP, zh-CN;q=0.9, ko;q=0.8")).toBeNull();
  });

  it("matches regional subtags by base language prefix", () => {
    expect(matchAcceptLanguage("pt-BR,pt;q=0.9,en-US;q=0.8")).toBe("pt");
    expect(matchAcceptLanguage("es-MX,es-419;q=0.8")).toBe("es");
    expect(matchAcceptLanguage("fr-CA,fr;q=0.9")).toBe("fr");
    expect(matchAcceptLanguage("de-AT")).toBe("de");
    expect(matchAcceptLanguage("EN-GB")).toBe("en");
  });

  it("sorts by quality weight descending and skips q=0 or invalid weights", () => {
    expect(matchAcceptLanguage("en;q=0.5, es;q=0.9, fr;q=0.7")).toBe("es");
    expect(matchAcceptLanguage("en;q=0, de;q=0.4")).toBe("de");
    expect(matchAcceptLanguage("fr;q=1.5, pt;q=0.3")).toBe("pt");
    expect(matchAcceptLanguage("de;q=notanumber, es; q=0.6")).toBe("es");
  });

  it("preserves header order when quality weights tie", () => {
    expect(matchAcceptLanguage("fr;q=0.8, es;q=0.8, de;q=0.8")).toBe("fr");
    expect(matchAcceptLanguage("pt-BR, es-MX, en-US")).toBe("pt");
  });
});

describe("parseBrowserPreferences language validation", () => {
  it("accepts every supported locale and falls back on unsupported values", () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(parseBrowserPreferences({ language: locale }).language).toBe(locale);
    }
    expect(parseBrowserPreferences({ language: "nl" }).language).toBe(
      DEFAULT_BROWSER_PREFERENCES.language
    );
    expect(parseBrowserPreferences({ language: "pt-BR" }).language).toBe(
      DEFAULT_BROWSER_PREFERENCES.language
    );
    expect(parseBrowserPreferences({ language: null }).language).toBe(
      DEFAULT_BROWSER_PREFERENCES.language
    );
  });
});
