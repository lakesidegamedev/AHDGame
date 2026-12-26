"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocale } from "next-intl";
import {
  baseLocaleCode,
  likelyMatchesTargetLocale,
  MAX_TRANSLATION_BATCH_SIZE,
  MAX_TRANSLATION_TEXT_LENGTH,
} from "@/lib/translation/rules";
import { AUTO_TRANSLATE_EVENT, readAutoTranslateEnabled } from "@/lib/translation/preferences";
import type { TranslationResult } from "@/lib/translation/types";

interface PendingRequest {
  text: string;
  targetLocale: string;
  resolve: (result: TranslationResult | null) => void;
}

const BATCH_WINDOW_MS = 50;
const sessionCache = new Map<string, TranslationResult>();
let pendingQueue: PendingRequest[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function cacheKey(text: string, targetLocale: string): string {
  return `${targetLocale}\u0000${text}`;
}

export function clearTranslationSessionCacheForTests(): void {
  sessionCache.clear();
  pendingQueue = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function subscribeAutoTranslate(callback: () => void): () => void {
  window.addEventListener(AUTO_TRANSLATE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(AUTO_TRANSLATE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

function getServerAutoTranslateSnapshot(): boolean {
  return true;
}

async function flushLocaleBatch(targetLocale: string, items: PendingRequest[]): Promise<void> {
  const uniqueTexts: string[] = [];
  const byText = new Map<string, PendingRequest[]>();

  for (const item of items) {
    const existing = byText.get(item.text);
    if (existing) {
      existing.push(item);
    } else {
      byText.set(item.text, [item]);
      uniqueTexts.push(item.text);
    }
  }

  for (let i = 0; i < uniqueTexts.length; i += MAX_TRANSLATION_BATCH_SIZE) {
    const chunk = uniqueTexts.slice(i, i + MAX_TRANSLATION_BATCH_SIZE);
    try {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          texts: chunk.map((text) => text.slice(0, MAX_TRANSLATION_TEXT_LENGTH)),
          targetLocale,
        }),
      });

      if (!response.ok) {
        for (const text of chunk) {
          for (const req of byText.get(text) ?? []) req.resolve(null);
        }
        continue;
      }

      const data = (await response.json()) as { results?: TranslationResult[] };
      const results = Array.isArray(data.results) ? data.results : [];

      for (let j = 0; j < chunk.length; j += 1) {
        const text = chunk[j];
        const result = results[j] ?? null;
        if (result) {
          sessionCache.set(cacheKey(text, targetLocale), result);
        }
        for (const req of byText.get(text) ?? []) req.resolve(result);
      }
    } catch {
      for (const text of chunk) {
        for (const req of byText.get(text) ?? []) req.resolve(null);
      }
    }
  }
}

function flushQueue(): void {
  flushTimer = null;
  const batch = pendingQueue;
  pendingQueue = [];
  if (batch.length === 0) return;

  const byLocale = new Map<string, PendingRequest[]>();
  for (const item of batch) {
    const existing = byLocale.get(item.targetLocale);
    if (existing) existing.push(item);
    else byLocale.set(item.targetLocale, [item]);
  }

  for (const [locale, items] of byLocale.entries()) {
    void flushLocaleBatch(locale, items);
  }
}

function requestTranslation(text: string, targetLocale: string): Promise<TranslationResult | null> {
  const cached = sessionCache.get(cacheKey(text, targetLocale));
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    pendingQueue.push({ text, targetLocale, resolve });
    if (!flushTimer) {
      flushTimer = setTimeout(flushQueue, BATCH_WINDOW_MS);
    }
  });
}

interface AutoTranslatedTextProps {
  text: string;
  render?: (displayText: string) => ReactNode;
  className?: string;
}

export function AutoTranslatedText({ text, render, className }: AutoTranslatedTextProps) {
  const locale = baseLocaleCode(useLocale()) || "en";
  const enabled = useSyncExternalStore(
    subscribeAutoTranslate,
    readAutoTranslateEnabled,
    getServerAutoTranslateSnapshot
  );
  const currentKey = cacheKey(text, locale);
  const [originalToggledFor, setOriginalToggledFor] = useState<string | null>(null);
  const [fetched, setFetched] = useState<{ key: string; result: TranslationResult } | null>(null);

  const shouldTranslate = enabled && !!text && !likelyMatchesTargetLocale(text, locale);
  const cached = shouldTranslate ? (sessionCache.get(currentKey) ?? null) : null;
  const translation = cached ?? (fetched?.key === currentKey ? fetched.result : null);

  useEffect(() => {
    if (!shouldTranslate || cached) {
      return;
    }

    let cancelled = false;
    void requestTranslation(text, locale).then((result) => {
      if (!cancelled && result) {
        setFetched({ key: currentKey, result });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [cached, currentKey, locale, shouldTranslate, text]);

  const showOriginal = originalToggledFor === currentKey;
  const isTranslated =
    enabled &&
    translation !== null &&
    translation.translated &&
    !translation.alreadyInTarget &&
    translation.translatedText !== text;

  const displayText = isTranslated && !showOriginal ? translation.translatedText : text;

  return (
    <>
      {render ? render(displayText) : <p className={className}>{displayText}</p>}
      {isTranslated && (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-body-sm text-muted">
          <span>Translated from {translation.detectedLanguageName}</span>
          <button
            type="button"
            onClick={() => setOriginalToggledFor(showOriginal ? null : currentKey)}
            className="text-primary hover:underline"
          >
            {showOriginal ? "Show translation" : "Show original"}
          </button>
        </span>
      )}
    </>
  );
}
