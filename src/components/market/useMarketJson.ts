"use client";

import { useCallback, useEffect, useState } from "react";

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; data: unknown }>();

interface Settled<T> {
  url: string;
  data: T | null;
  error: string;
  signInRequired?: boolean;
}

/**
 * GET a JSON endpoint once per url. Pass null to stay idle (inactive tabs), so
 * nothing loads until its tab is shown. Results are kept for a minute so
 * moving between tabs does not refetch.
 */
export function useMarketJson<T>(url: string | null, options?: { keepPreviousData?: boolean }) {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => {
    if (url) cache.delete(url);
    setSettled((previous) =>
      previous && previous.url === url && previous.error ? null : previous
    );
    setRevision((n) => n + 1);
  }, [url]);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < TTL_MS) {
      void Promise.resolve().then(() => {
        if (!controller.signal.aborted) {
          setSettled({ url, data: hit.data as T, error: "" });
        }
      });
      return () => controller.abort();
    }
    void fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setSettled({
            url,
            data: null,
            error: "Could not load this section.",
            signInRequired: res.status === 401,
          });
          return;
        }
        const body: T | null = await res.json();
        if (controller.signal.aborted) return;
        if (body === null) throw new Error("Missing market response data");
        cache.set(url, { at: Date.now(), data: body });
        setSettled({ url, data: body, error: "" });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSettled({ url, data: null, error: "Could not load this section." });
        }
      });
    return () => controller.abort();
  }, [url, revision]);

  const current = settled && settled.url === url ? settled : null;
  const previous =
    options?.keepPreviousData && url !== null && settled && !settled.error ? settled : null;
  const active = current ?? previous;
  return {
    data: active?.data ?? null,
    error: current?.error ?? "",
    signInRequired: current?.signInRequired ?? false,
    loading: url !== null && current === null,
    reload,
  };
}

/** Test hook: drop cached responses between cases. */
export function clearMarketJsonCache() {
  cache.clear();
}
