"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Run a memoized fetch on mount and whenever its callback changes.
 * Reloads and unmounts abort the in-flight request.
 */
export function useAbortableEffectFetch(run: (signal: AbortSignal) => Promise<void>): () => void {
  const inFlightRef = useRef<AbortController | null>(null);

  const start = useCallback(() => {
    inFlightRef.current?.abort();
    const controller = new AbortController();
    inFlightRef.current = controller;
    void run(controller.signal).catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      throw error;
    });
  }, [run]);

  useEffect(() => {
    start();
    return () => inFlightRef.current?.abort();
  }, [start]);

  return start;
}
