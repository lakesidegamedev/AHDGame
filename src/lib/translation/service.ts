import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { callOllamaChat, parseJsonObjectFromText } from "@/lib/ai/ollamaClient";
import { servicesConfig } from "@/lib/config/services";
import { durableRateLimit } from "@/lib/api/rateLimit.mongo";
import { textTranslationsCollection } from "@/lib/db/collections/textTranslations";
import { TEXT_TRANSLATIONS_TTL_INDEX_NAME } from "@/lib/admin/seed/indexes/textTranslations";
import {
  baseLocaleCode,
  likelyMatchesTargetLocale,
  MAX_TRANSLATION_BATCH_SIZE,
  MAX_TRANSLATION_TEXT_LENGTH,
  normalizeTranslationInput,
  TRANSLATION_CACHE_TTL_MS,
  validateTranslationPayload,
} from "./rules";
import type { TextTranslationDoc, TranslationResult } from "./types";

const MAX_CACHE_MISS_TRANSLATIONS = 5;
const TRANSLATION_TIMEOUT_MS = 12_000;
const TRANSLATION_REQUEST_DEADLINE_MS = 18_000;
const TRANSLATION_CONCURRENCY = 4;
const GLOBAL_MAX_CONCURRENT_CALLS = 8;
const GLOBAL_MAX_QUEUED_CALLS = 16;
const USER_MISS_LIMIT_PER_HOUR = 60;
const USER_MISS_WINDOW_MS = 60 * 60 * 1000;

let activeProviderCalls = 0;
const providerWaitQueue: Array<() => void> = [];

async function withGlobalTranslationSlot<T>(
  deadlineMs: number,
  fn: () => Promise<T>
): Promise<T | null> {
  if (Date.now() >= deadlineMs) return null;
  if (activeProviderCalls >= GLOBAL_MAX_CONCURRENT_CALLS) {
    if (providerWaitQueue.length >= GLOBAL_MAX_QUEUED_CALLS) return null;
    const granted = await new Promise<boolean>((resolve) => {
      const remaining = Math.max(0, deadlineMs - Date.now());
      const timer = setTimeout(() => {
        const idx = providerWaitQueue.indexOf(wake);
        if (idx !== -1) providerWaitQueue.splice(idx, 1);
        resolve(false);
      }, remaining);
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      providerWaitQueue.push(wake);
    });
    if (!granted || Date.now() >= deadlineMs) return null;
  }
  activeProviderCalls += 1;
  try {
    return await fn();
  } finally {
    activeProviderCalls -= 1;
    const next = providerWaitQueue.shift();
    if (next) next();
  }
}

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  en: "English",
  de: "German",
  es: "Spanish",
  fr: "French",
  pt: "Portuguese",
  it: "Italian",
  ja: "Japanese",
  zh: "Chinese",
  ko: "Korean",
  ru: "Russian",
  ar: "Arabic",
  he: "Hebrew",
  el: "Greek",
  hi: "Hindi",
  th: "Thai",
};

let ttlIndexEnsured = false;

export function resetTranslationIndexStateForTests(): void {
  ttlIndexEnsured = false;
}

export function buildTranslationCacheKey(normalizedText: string, targetLocale: string): string {
  const hash = createHash("sha256").update(normalizedText, "utf8").digest("hex");
  return `${hash}:${baseLocaleCode(targetLocale) || "en"}`;
}

function unchangedResult(
  originalText: string,
  targetLocale: string,
  alreadyInTarget: boolean
): TranslationResult {
  const code = baseLocaleCode(targetLocale) || "en";
  return {
    originalText,
    translatedText: originalText,
    detectedLanguage: code,
    detectedLanguageName: LANGUAGE_LABELS[code] ?? code,
    alreadyInTarget,
    translated: false,
  };
}

function resultFromDoc(originalText: string, doc: TextTranslationDoc): TranslationResult {
  return {
    originalText,
    translatedText: doc.alreadyInTarget ? originalText : doc.translatedText,
    detectedLanguage: doc.detectedLanguage,
    detectedLanguageName: doc.detectedLanguageName,
    alreadyInTarget: doc.alreadyInTarget,
    translated: !doc.alreadyInTarget && doc.translatedText !== originalText,
  };
}

function isOllamaEndpoint(baseUrl: string): boolean {
  return baseUrl.toLowerCase().includes("ollama.com");
}

async function ensureTtlIndexOnce(db: Db): Promise<void> {
  if (ttlIndexEnsured) return;
  ttlIndexEnsured = true;
  try {
    await textTranslationsCollection(db).createIndex(
      { expiresAt: 1 },
      { name: TEXT_TRANSLATIONS_TTL_INDEX_NAME, expireAfterSeconds: 0 }
    );
  } catch {
    ttlIndexEnsured = false;
  }
}

async function translateSingleViaProvider(
  text: string,
  targetLocale: string,
  apiKey: string,
  baseUrl: string,
  model: string,
  timeoutMs: number
): Promise<{
  doc: Omit<TextTranslationDoc, "_id" | "createdAt" | "expiresAt">;
} | null> {
  const targetLabel = LANGUAGE_LABELS[targetLocale] ?? targetLocale;
  const maxTokens = Math.min(2000, Math.max(220, Math.ceil(text.length * 0.9) + 120));

  const completion = await callOllamaChat({
    apiKey,
    baseUrl,
    model,
    includeReasoningEffort: isOllamaEndpoint(baseUrl),
    maxTokens,
    temperature: 0.1,
    timeoutMs,
    messages: [
      {
        role: "system",
        content:
          `You detect the language of player-written political game text and translate it into ${targetLabel} (${targetLocale}). ` +
          'Reply ONLY with valid JSON: {"detectedLanguage":"iso-639-1","detectedLanguageName":"English name","translatedText":"...","alreadyInTarget":false}. ' +
          "Rules: preserve proper nouns, character names, party names, numbers, Markdown formatting, and URLs verbatim. " +
          `If the text is already in ${targetLabel}, set alreadyInTarget to true and return the original text unchanged. ` +
          "Never use em dashes or en dashes; use commas, parentheses, or hyphens instead. " +
          "Keep meaning and tone faithful, including insults or hostile language, for safety review.",
      },
      {
        role: "user",
        content: text,
      },
    ],
  });

  if (!completion) return null;
  const parsed = parseJsonObjectFromText(completion.content);
  const validated = validateTranslationPayload(parsed, text, targetLocale);
  if (!validated) return null;

  return {
    doc: {
      targetLocale,
      detectedLanguage: validated.detectedLanguage,
      detectedLanguageName: validated.detectedLanguageName,
      translatedText: validated.translatedText,
      alreadyInTarget: validated.alreadyInTarget,
      model: completion.model,
    },
  };
}

export interface TranslateTextsOptions {
  userId?: string;
}

/**
 * Translates a bounded batch of texts into targetLocale with MongoDB caching.
 * Always falls back to the original text when unconfigured or on error.
 */
export async function translateTexts(
  db: Db,
  items: readonly string[],
  targetLocale: string,
  options?: TranslateTextsOptions
): Promise<TranslationResult[]> {
  const locale = baseLocaleCode(targetLocale) || "en";
  const sliced = items.slice(0, MAX_TRANSLATION_BATCH_SIZE);
  if (sliced.length === 0) return [];

  const results: TranslationResult[] = sliced.map((text) => unchangedResult(text, locale, true));
  const pendingByKey = new Map<string, { normalized: string; indexes: number[] }>();

  for (let i = 0; i < sliced.length; i += 1) {
    const raw = sliced[i];
    if (typeof raw !== "string") continue;
    const bounded = raw.slice(0, MAX_TRANSLATION_TEXT_LENGTH);
    const normalized = normalizeTranslationInput(bounded);
    if (!normalized || likelyMatchesTargetLocale(normalized, locale)) {
      results[i] = unchangedResult(raw, locale, true);
      continue;
    }

    const key = buildTranslationCacheKey(normalized, locale);
    const existing = pendingByKey.get(key);
    if (existing) {
      existing.indexes.push(i);
    } else {
      pendingByKey.set(key, { normalized, indexes: [i] });
    }
    results[i] = unchangedResult(raw, locale, false);
  }

  if (pendingByKey.size === 0) return results;

  const keys = [...pendingByKey.keys()];
  const cachedByKey = new Map<string, TextTranslationDoc>();
  const now = new Date();

  try {
    const collection = textTranslationsCollection(db);
    const docs = await collection.find({ _id: { $in: keys }, expiresAt: { $gt: now } }).toArray();
    for (const doc of docs) {
      cachedByKey.set(doc._id, doc);
    }
  } catch {
    // Cache read failure falls through to provider or unchanged text.
  }

  const misses: Array<{ key: string; normalized: string }> = [];
  for (const [key, entry] of pendingByKey.entries()) {
    const cached = cachedByKey.get(key);
    if (cached) {
      for (const idx of entry.indexes) {
        results[idx] = resultFromDoc(sliced[idx], cached);
      }
    } else if (misses.length < MAX_CACHE_MISS_TRANSLATIONS) {
      misses.push({ key, normalized: entry.normalized });
    }
  }

  if (misses.length === 0) return results;

  const apiKey = servicesConfig.translationApiKey();
  if (!apiKey) return results;

  if (options?.userId) {
    const budget = await durableRateLimit(
      `translate:miss:${options.userId}`,
      USER_MISS_LIMIT_PER_HOUR,
      USER_MISS_WINDOW_MS
    );
    if (!budget.ok) return results;
  }

  const baseUrl = servicesConfig.translationBaseUrl();
  const model = servicesConfig.translationModel();
  const expiresAt = new Date(now.getTime() + TRANSLATION_CACHE_TTL_MS);
  const deadlineMs = Date.now() + TRANSLATION_REQUEST_DEADLINE_MS;
  const toPersist: TextTranslationDoc[] = [];

  for (let i = 0; i < misses.length; i += TRANSLATION_CONCURRENCY) {
    if (Date.now() >= deadlineMs) break;
    const chunk = misses.slice(i, i + TRANSLATION_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map(async (miss) => {
        const translated = await withGlobalTranslationSlot(deadlineMs, () => {
          const remainingMs = Math.min(TRANSLATION_TIMEOUT_MS, deadlineMs - Date.now());
          if (remainingMs <= 0) return Promise.resolve(null);
          return translateSingleViaProvider(
            miss.normalized,
            locale,
            apiKey,
            baseUrl,
            model,
            remainingMs
          );
        });
        return { miss, translated };
      })
    );

    for (const outcome of settled) {
      if (outcome.status !== "fulfilled" || !outcome.value.translated) continue;
      const { miss, translated } = outcome.value;
      const doc: TextTranslationDoc = {
        _id: miss.key,
        ...translated.doc,
        createdAt: now,
        expiresAt,
      };
      toPersist.push(doc);
      const entry = pendingByKey.get(miss.key);
      if (entry) {
        for (const idx of entry.indexes) {
          results[idx] = resultFromDoc(sliced[idx], doc);
        }
      }
    }
  }

  if (toPersist.length > 0) {
    try {
      await ensureTtlIndexOnce(db);
      await textTranslationsCollection(db).bulkWrite(
        toPersist.map((doc) => ({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: doc },
            upsert: true,
          },
        }))
      );
    } catch {
      // Cache persistence is best-effort; callers still receive translated results.
    }
  }

  return results;
}
