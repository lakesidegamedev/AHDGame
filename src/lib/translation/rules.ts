import type { ValidatedTranslationPayload } from "./types";

export const MAX_TRANSLATION_BATCH_SIZE = 20;
export const MAX_TRANSLATION_TEXT_LENGTH = 4000;
export const TRANSLATION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const LATIN_LOCALES = new Set(["en", "de", "es", "fr", "pt", "it"]);

const DIACRITICS_DE = new Set("äöüßÄÖÜ");
const DIACRITICS_ES = new Set("ñáéíóúü¿¡ÑÁÉÍÓÚÜ");
const DIACRITICS_FR = new Set("àâæçéèêëîïôœùûüÿÀÂÆÇÉÈÊËÎÏÔŒÙÛÜŸ");
const DIACRITICS_PT = new Set("ãõçáàâéêíóôúÃÕÇÁÀÂÉÊÍÓÔÚ");
const DIACRITICS_IT = new Set("àèéìòùÀÈÉÌÒÙ");

const STOPWORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set([
    "the",
    "and",
    "for",
    "that",
    "this",
    "with",
    "from",
    "have",
    "has",
    "are",
    "was",
    "were",
    "been",
    "will",
    "would",
    "could",
    "should",
    "not",
    "but",
    "you",
    "your",
    "our",
    "they",
    "their",
    "what",
    "when",
    "where",
    "which",
    "there",
    "about",
    "into",
    "more",
    "than",
    "only",
    "also",
    "can",
    "very",
    "because",
    "after",
    "before",
    "while",
    "between",
    "during",
    "without",
    "under",
    "again",
    "through",
    "does",
    "did",
    "hello",
    "thanks",
    "please",
    "sorry",
    "welcome",
    "yes",
    "today",
  ]),
  de: new Set([
    "der",
    "die",
    "das",
    "und",
    "ist",
    "nicht",
    "ein",
    "eine",
    "einer",
    "einem",
    "einen",
    "es",
    "sie",
    "wir",
    "ich",
    "auf",
    "für",
    "mit",
    "von",
    "zu",
    "den",
    "dem",
    "des",
    "sich",
    "auch",
    "als",
    "noch",
    "nur",
    "wie",
    "aber",
    "oder",
    "wenn",
    "über",
    "nach",
    "aus",
    "bei",
    "zum",
    "zur",
    "werden",
    "wird",
    "haben",
    "hat",
    "sind",
    "kann",
    "muss",
    "dass",
    "schon",
    "mehr",
    "hallo",
    "danke",
    "bitte",
    "heute",
  ]),
  es: new Set([
    "el",
    "la",
    "los",
    "las",
    "un",
    "una",
    "unos",
    "unas",
    "de",
    "en",
    "que",
    "por",
    "con",
    "para",
    "es",
    "fue",
    "del",
    "al",
    "se",
    "su",
    "sus",
    "pero",
    "como",
    "más",
    "este",
    "esta",
    "estos",
    "estas",
    "sobre",
    "entre",
    "cuando",
    "donde",
    "todos",
    "también",
    "hay",
    "muy",
    "puede",
    "hacer",
    "tiene",
    "porque",
    "sin",
    "hasta",
    "desde",
    "nosotros",
    "ellos",
    "hola",
    "gracias",
    "hoy",
  ]),
  fr: new Set([
    "le",
    "la",
    "les",
    "un",
    "une",
    "des",
    "et",
    "de",
    "du",
    "au",
    "aux",
    "en",
    "que",
    "qui",
    "dans",
    "pour",
    "par",
    "sur",
    "avec",
    "est",
    "sont",
    "pas",
    "plus",
    "mais",
    "ou",
    "donc",
    "nous",
    "vous",
    "ils",
    "elles",
    "ce",
    "cette",
    "ces",
    "ses",
    "leur",
    "leurs",
    "tout",
    "tous",
    "être",
    "avoir",
    "fait",
    "faire",
    "bien",
    "aussi",
    "très",
    "comme",
    "sans",
    "sous",
    "chez",
    "même",
    "quand",
    "après",
    "avant",
    "encore",
    "bonjour",
    "merci",
  ]),
  pt: new Set([
    "um",
    "uma",
    "uns",
    "umas",
    "de",
    "da",
    "dos",
    "das",
    "em",
    "na",
    "nos",
    "nas",
    "que",
    "por",
    "para",
    "com",
    "são",
    "foi",
    "não",
    "mas",
    "como",
    "mais",
    "esse",
    "essa",
    "isso",
    "este",
    "esta",
    "isto",
    "seu",
    "sua",
    "seus",
    "suas",
    "sobre",
    "entre",
    "quando",
    "onde",
    "todos",
    "também",
    "tem",
    "muito",
    "pode",
    "fazer",
    "porque",
    "sem",
    "até",
    "desde",
    "nós",
    "eles",
    "elas",
    "você",
    "vocês",
    "ser",
    "está",
    "olá",
    "obrigado",
    "obrigada",
    "agora",
    "hoje",
  ]),
  it: new Set([
    "il",
    "lo",
    "la",
    "gli",
    "un",
    "uno",
    "una",
    "del",
    "dello",
    "della",
    "dei",
    "degli",
    "delle",
    "di",
    "da",
    "che",
    "chi",
    "cui",
    "non",
    "per",
    "con",
    "tra",
    "fra",
    "nel",
    "nello",
    "nella",
    "nei",
    "negli",
    "nelle",
    "sul",
    "sulla",
    "sui",
    "sulle",
    "sono",
    "siamo",
    "siete",
    "essere",
    "avere",
    "abbiamo",
    "hanno",
    "questo",
    "questa",
    "questi",
    "queste",
    "quello",
    "quella",
    "anche",
    "come",
    "quando",
    "dove",
    "perché",
    "perche",
    "molto",
    "più",
    "senza",
    "dopo",
    "prima",
    "sempre",
    "oggi",
    "ciao",
    "grazie",
    "prego",
    "legge",
  ]),
};

export function baseLocaleCode(locale: string): string {
  const lower = locale.trim().toLowerCase();
  const dash = lower.indexOf("-");
  const under = lower.indexOf("_");
  if (dash === -1 && under === -1) return lower;
  const cut = dash === -1 ? under : under === -1 ? dash : Math.min(dash, under);
  return lower.slice(0, cut);
}

/** Normalizes line endings and collapses repeated whitespace without regex. */
export function normalizeTranslationInput(text: string): string {
  let out = "";
  let pendingSpace = false;
  let newlineCount = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\r") {
      if (text[i + 1] === "\n") continue;
      pendingSpace = false;
      newlineCount += 1;
      continue;
    }
    if (ch === "\n") {
      pendingSpace = false;
      newlineCount += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v") {
      if (out.length > 0 && newlineCount === 0) pendingSpace = true;
      continue;
    }

    if (newlineCount > 0 && out.length > 0) {
      out += newlineCount >= 2 ? "\n\n" : "\n";
    } else if (pendingSpace && out.length > 0) {
      out += " ";
    }
    pendingSpace = false;
    newlineCount = 0;
    out += ch;
  }

  return out;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isLatinExtendedLetter(code: number): boolean {
  return (
    (code >= 0x00c0 && code <= 0x00d6) ||
    (code >= 0x00d8 && code <= 0x00f6) ||
    (code >= 0x00f8 && code <= 0x024f)
  );
}

function isLatinLetter(code: number): boolean {
  return isAsciiLetter(code) || isLatinExtendedLetter(code);
}

const NON_LATIN_SCRIPT_RANGES: readonly (readonly [number, number])[] = [
  [0x0370, 0x03ff],
  [0x0400, 0x052f],
  [0x0590, 0x05ff],
  [0x0600, 0x06ff],
  [0x0750, 0x077f],
  [0x08a0, 0x08ff],
  [0x0900, 0x097f],
  [0x0e00, 0x0e7f],
  [0x1100, 0x11ff],
  [0x3040, 0x309f],
  [0x30a0, 0x30ff],
  [0x3130, 0x318f],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
];

function isNonLatinScriptCodePoint(code: number): boolean {
  for (const [start, end] of NON_LATIN_SCRIPT_RANGES) {
    if (code >= start && code <= end) return true;
  }
  return false;
}

function isUrlOrEmailToken(token: string): boolean {
  const lower = token.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("www.")) {
    return true;
  }
  const atIndex = lower.indexOf("@");
  if (atIndex > 0 && lower.indexOf(".", atIndex) > atIndex + 1) {
    return true;
  }
  return false;
}

function extractLatinWords(text: string): string[] {
  const tokens = normalizeTranslationInput(text).split("\n").join(" ").split(" ");
  const words: string[] = [];

  for (const raw of tokens) {
    if (!raw || isUrlOrEmailToken(raw)) continue;
    let current = "";
    for (const ch of raw) {
      const code = ch.codePointAt(0) ?? 0;
      if (isLatinLetter(code)) {
        current += ch.toLowerCase();
      } else if (current.length > 0) {
        words.push(current);
        current = "";
      }
    }
    if (current.length > 0) words.push(current);
  }

  return words;
}

function countNonLatinAndLatinLetters(text: string): { nonLatin: number; latin: number } {
  const tokens = normalizeTranslationInput(text).split("\n").join(" ").split(" ");
  let nonLatin = 0;
  let latin = 0;

  for (const raw of tokens) {
    if (!raw || isUrlOrEmailToken(raw)) continue;
    for (const ch of raw) {
      const code = ch.codePointAt(0) ?? 0;
      if (isAsciiDigit(code)) continue;
      if (isNonLatinScriptCodePoint(code)) nonLatin += 1;
      else if (isLatinLetter(code)) latin += 1;
    }
  }

  return { nonLatin, latin };
}

function countDiacritics(text: string, set: ReadonlySet<string>): number {
  let count = 0;
  for (const ch of text) {
    if (set.has(ch)) count += 1;
  }
  return count;
}

/**
 * Heuristic check to avoid unnecessary translation API calls when player text
 * is too short, purely numeric/URL/symbol, or already likely in targetLocale.
 */
export function likelyMatchesTargetLocale(
  text: string,
  targetLocale: string,
  options?: { requireStopwordMatch?: boolean }
): boolean {
  const normalized = normalizeTranslationInput(text);
  if (!normalized) return true;

  const target = baseLocaleCode(targetLocale) || "en";
  const { nonLatin, latin } = countNonLatinAndLatinLetters(normalized);
  const totalLetters = nonLatin + latin;

  if (totalLetters < 4) return true;

  if (LATIN_LOCALES.has(target)) {
    if (nonLatin >= 2 || (totalLetters > 0 && nonLatin / totalLetters >= 0.15)) {
      return false;
    }
  }

  const words = extractLatinWords(normalized);
  if (words.length === 0) return nonLatin === 0;

  const scores: Record<string, number> = { en: 0, de: 0, es: 0, fr: 0, pt: 0, it: 0 };
  for (const word of words) {
    for (const [loc, stopwordSet] of Object.entries(STOPWORDS)) {
      if (stopwordSet.has(word)) {
        scores[loc] += 1;
      }
    }
  }

  const deDiacritics = countDiacritics(normalized, DIACRITICS_DE);
  const esDiacritics = countDiacritics(normalized, DIACRITICS_ES);
  const frDiacritics = countDiacritics(normalized, DIACRITICS_FR);
  const ptDiacritics = countDiacritics(normalized, DIACRITICS_PT);
  const itDiacritics = countDiacritics(normalized, DIACRITICS_IT);
  const nonEnDiacritics = deDiacritics + esDiacritics + frDiacritics + ptDiacritics + itDiacritics;

  if (target === "en") {
    const foreignScore = Math.max(scores.de, scores.es, scores.fr, scores.pt, scores.it);
    const enScore = scores.en;

    if (nonEnDiacritics >= 2) return false;
    if (nonEnDiacritics === 1 && (enScore === 0 || foreignScore >= 1)) return false;
    if (foreignScore >= 2 && foreignScore >= enScore) return false;
    if (foreignScore >= 1 && enScore === 0) return false;
    if (options?.requireStopwordMatch && enScore === 0 && words.length >= 2) return false;
    return true;
  }

  if (LATIN_LOCALES.has(target)) {
    const targetScore = scores[target] ?? 0;
    let bestOther = 0;
    for (const [loc, score] of Object.entries(scores)) {
      if (loc !== target && score > bestOther) bestOther = score;
    }

    if (bestOther >= 2 && bestOther > targetScore) return false;
    if (bestOther >= 1 && targetScore === 0) return false;
    if (target === "de" && deDiacritics === 0 && (esDiacritics > 1 || frDiacritics > 1)) {
      return false;
    }
    if (options?.requireStopwordMatch && targetScore === 0 && words.length >= 2) return false;
    return true;
  }

  // Non-Latin target locale: if the text is predominantly Latin script, translate it.
  if (latin >= 2 && (totalLetters === 0 || nonLatin / totalLetters < 0.5)) {
    return false;
  }
  return true;
}

/** Replaces em dashes and en dashes with ASCII equivalents without regex. */
export function sanitizeTranslatedText(text: string): string {
  return text
    .split(" \u2014 ")
    .join(", ")
    .split("\u2014")
    .join(", ")
    .split("\u2013")
    .join("-")
    .trim();
}

export function validateTranslationPayload(
  raw: Record<string, unknown> | null,
  originalText: string,
  targetLocale: string
): ValidatedTranslationPayload | null {
  if (!raw) return null;

  const detectedRaw =
    typeof raw.detectedLanguage === "string" ? raw.detectedLanguage.trim().toLowerCase() : "";
  const detectedNameRaw =
    typeof raw.detectedLanguageName === "string" ? raw.detectedLanguageName.trim() : "";
  const translatedRaw = typeof raw.translatedText === "string" ? raw.translatedText : "";

  if (!detectedRaw || detectedRaw.length > 16) return null;
  if (!detectedNameRaw || detectedNameRaw.length > 64) return null;

  const alreadyInTarget =
    typeof raw.alreadyInTarget === "boolean"
      ? raw.alreadyInTarget
      : baseLocaleCode(detectedRaw) === baseLocaleCode(targetLocale);

  const sanitizedTranslated = sanitizeTranslatedText(
    translatedRaw.trim().length > 0 ? translatedRaw : alreadyInTarget ? originalText : ""
  );
  if (!sanitizedTranslated || sanitizedTranslated.length > MAX_TRANSLATION_TEXT_LENGTH * 2) {
    return null;
  }

  return {
    detectedLanguage: detectedRaw,
    detectedLanguageName: sanitizeTranslatedText(detectedNameRaw),
    translatedText: alreadyInTarget ? sanitizeTranslatedText(originalText) : sanitizedTranslated,
    alreadyInTarget,
  };
}
