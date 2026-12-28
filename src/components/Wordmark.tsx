"use client";

/**
 * The site name beside the logo, typed in once per page load on a 1991 world
 * as a dot-com era nod. One run is shared by every mounted copy: the loading
 * navbar starts it and the real navbar picks up from keys already typed.
 * Client-side navigation keeps the navbar mounted, so it does not retype.
 * Advances at most one key per animation frame and commits it in that frame,
 * so a busy main thread stalls the typist rather than skipping keys. Reduced
 * motion shows the name at once; screen readers always get the whole name.
 */
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

export const WORDMARK = "A House Divided";

/** The empty field shows a blinking cursor this long before the first key. */
const CURSOR_IDLE_MS = 900;
/** Shortest time between keys. */
const KEY_MS = 70;
/** The cursor stays after the last key for a couple of blinks. */
const CURSOR_LINGER_MS = 1500;

export type WordmarkRun = {
  startedAt: number;
  keys: number;
  lastKeyAt: number;
  /** When the last key landed, once it has. */
  typedAt: number | null;
};

export type WordmarkFrame = {
  keys: number;
  cursor: "blinking" | "typing" | "gone";
};

const START_FRAME: WordmarkFrame = { keys: 0, cursor: "blinking" };

/** This page load's run, and the frame it last showed. */
let run: WordmarkRun | null = null;
let lastFrame = START_FRAME;

/** The run one animation frame on, at `now`: one more key at most. */
export function advanceWordmarkRun(current: WordmarkRun | null, now: number): WordmarkRun {
  if (!current) return { startedAt: now, keys: 0, lastKeyAt: now, typedAt: null };
  if (
    current.keys >= WORDMARK.length ||
    now - current.startedAt < CURSOR_IDLE_MS ||
    now - current.lastKeyAt < KEY_MS
  ) {
    return current;
  }
  const keys = current.keys + 1;
  return { ...current, keys, lastKeyAt: now, typedAt: keys === WORDMARK.length ? now : null };
}

/** Characters shown and cursor state for a run at `now`. */
export function wordmarkFrame(current: WordmarkRun | null, now: number): WordmarkFrame {
  if (!current || current.typedAt === null) {
    // A terminal cursor holds steady while keys arrive and blinks when idle.
    return { keys: current?.keys ?? 0, cursor: current?.keys ? "typing" : "blinking" };
  }
  return {
    keys: WORDMARK.length,
    cursor: now - current.typedAt < CURSOR_LINGER_MS ? "blinking" : "gone",
  };
}

export function Wordmark({
  typed = false,
  className,
  brand = WORDMARK,
}: {
  typed?: boolean;
  className?: string;
  brand?: string;
}) {
  // Before hydration finishes no run exists, so this matches the server's
  // empty field; a copy mounted later starts where the run is.
  const [frame, setFrame] = useState(() => lastFrame);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (!typed) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const timer = window.setTimeout(() => setReduced(true), 0);
      return () => window.clearTimeout(timer);
    }
    let handle = 0;
    let shown: WordmarkFrame | null = null;
    const tick = (now: number) => {
      run = advanceWordmarkRun(run, now);
      const next = wordmarkFrame(run, now);
      lastFrame = next;
      if (!shown || shown.keys !== next.keys || shown.cursor !== next.cursor) {
        shown = next;
        // Commit inside this frame. A scheduled render can land after the next
        // frame's tick and fold two keys into one paint.
        flushSync(() => setFrame(next));
      }
      if (next.cursor !== "gone") handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [typed]);

  if (!typed || reduced) return <span className={className}>{brand}</span>;

  const { keys, cursor } = frame;
  return (
    <span className={className}>
      <span className="sr-only">{brand}</span>
      <span aria-hidden="true">{brand.slice(0, keys)}</span>
      {cursor !== "gone" && (
        <span
          aria-hidden="true"
          className={`ahd-wordmark-cursor ${cursor === "typing" ? "ahd-wordmark-cursor-steady" : ""}`}
        />
      )}
      {/* The untyped rest holds the name's full width, so nothing beside it moves. */}
      <span aria-hidden="true" className="invisible">
        {brand.slice(keys)}
      </span>
    </span>
  );
}
