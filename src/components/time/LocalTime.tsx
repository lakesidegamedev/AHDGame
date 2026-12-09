"use client";

import { useEffect, useState } from "react";
import { useHydrated } from "@/hooks/useHydrated";
import { formatRelative, formatStableUtc, type TimeValue } from "@/lib/time/localTime";

function toIso(value: TimeValue): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

interface LocalTimeProps {
  value: TimeValue;
  /** Intl options for the displayed string. Defaults to a medium date + short time. */
  options?: Intl.DateTimeFormatOptions;
  className?: string;
}

/**
 * Render a timestamp in the user's local timezone without a hydration mismatch.
 *
 * SSR and the first client render both emit the deterministic UTC string (`formatStableUtc`),
 * so the server output and the first client render are identical (no #418). After mount, the
 * component swaps to the user's local representation.
 */
export function LocalTime({ value, options, className }: LocalTimeProps) {
  const hydrated = useHydrated();
  const text = hydrated
    ? (value instanceof Date ? value : new Date(value)).toLocaleString("en-US", options)
    : formatStableUtc(value, options);

  return (
    <time dateTime={toIso(value)} className={className} suppressHydrationWarning>
      {text}
    </time>
  );
}

interface RelativeTimeProps {
  value: TimeValue;
  className?: string;
}

/**
 * Render a relative timestamp ("5m ago") that updates over time, without a hydration mismatch.
 *
 * SSR and the first client render emit the deterministic absolute UTC string; after mount the
 * component shows the relative phrase and refreshes it once a minute.
 */
export function RelativeTime({ value, className }: RelativeTimeProps) {
  const hydrated = useHydrated();

  return (
    <time dateTime={toIso(value)} className={className} suppressHydrationWarning>
      {hydrated ? <RelativeLabel value={value} /> : formatStableUtc(value)}
    </time>
  );
}

function RelativeLabel({ value }: { value: TimeValue }) {
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  return formatRelative(value, nowMs);
}
