// Locales the UI chrome ships in. This list gates the chrome message catalogs
// under /messages; player-written content in other languages is automatically
// translated when displayed.
export const SUPPORTED_LOCALES = ["en", "de", "es", "fr", "pt", "it"] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

// Cookie-based locale selection, no URL prefix: every existing path, redirect
// and deep link keeps working, and crawlers keep seeing the English site.
export const LOCALE_COOKIE = "ahd-locale";

export const LOCALE_LABELS: Record<Locale, string> = {
  en: "English",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  pt: "Português",
  it: "Italiano",
};

export function isSupportedLocale(value: string | null | undefined): value is Locale {
  return !!value && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Match an HTTP Accept-Language header against SUPPORTED_LOCALES.
 * Splits comma-separated ranges, parses optional `;q=` weights, sorts by
 * quality descending (preserving header order on ties), and matches the base
 * language subtag (e.g. `pt-BR` -> `pt`).
 */
export function matchAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;

  const candidates: Array<{ base: string; quality: number; order: number }> = [];
  const entries = header.split(",");

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i].trim();
    if (!entry) continue;

    const parts = entry.split(";");
    const rawTag = parts[0].trim().toLowerCase();
    if (!rawTag || rawTag === "*") continue;

    let quality = 1;
    let validQuality = true;
    for (let j = 1; j < parts.length; j++) {
      const param = parts[j].trim();
      const eq = param.indexOf("=");
      if (eq === -1) continue;
      const key = param.slice(0, eq).trim().toLowerCase();
      if (key !== "q") continue;
      const rawValue = param.slice(eq + 1).trim();
      const parsed = rawValue.length > 0 ? Number(rawValue) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        validQuality = false;
        break;
      }
      quality = parsed;
    }

    if (!validQuality || quality <= 0) continue;

    const dash = rawTag.indexOf("-");
    const base = dash === -1 ? rawTag : rawTag.slice(0, dash);
    if (!base) continue;

    candidates.push({ base, quality, order: i });
  }

  candidates.sort((a, b) => {
    if (b.quality !== a.quality) return b.quality - a.quality;
    return a.order - b.order;
  });

  for (const candidate of candidates) {
    if (isSupportedLocale(candidate.base)) {
      return candidate.base;
    }
  }

  return null;
}
