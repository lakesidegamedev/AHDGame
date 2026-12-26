"use client";

/**
 * Site-wide poll strip, shown under the navbar while an admin enables it.
 * Skips chrome-hidden paths. Self-fetches and polls `/api/poll-banner`, renders
 * nothing until the server says otherwise. Not auth-gated so signed-out
 * visitors see surveys; not dismissible because only admins can switch it off.
 * The strip is `PollBannerStrip` so the admin editor can preview the real thing.
 */
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isChromeHiddenPath } from "@/lib/constants/layoutPaths";
import type { PollBannerSnapshot } from "@/lib/pollBanner";

const POLL_INTERVAL_MS = 60_000; // 1 minute

/** Two tones, matching the palettes the country-level PeaceBanner already uses. */
const TONE_CLASSES: Record<PollBannerSnapshot["tone"], string> = {
  info: "border-info/30 bg-info/10 text-info",
  warning: "border-warning/30 bg-warning/10 text-warning",
};

export function PollBannerStrip({ snapshot }: { snapshot: PollBannerSnapshot }) {
  if (!snapshot.enabled) return null;

  return (
    <div
      // Carries the notice role for anyone not looking at the top of the
      // screen. Note this region is inserted rather than pre-existing and
      // later filled, so announcement on arrival is not guaranteed across
      // every screen reader; the role is still correct and costs nothing.
      role="status"
      className={`border-b px-4 py-2 text-center text-body break-words ${TONE_CLASSES[snapshot.tone]}`}
    >
      <span>{snapshot.message} </span>
      <a
        href={snapshot.url}
        target="_blank"
        // The destination is admin-supplied and off-site; never hand it a
        // live window.opener back into the game.
        rel="noopener noreferrer"
        className="font-semibold underline underline-offset-2 hover:opacity-80"
      >
        {snapshot.linkLabel}
      </a>
    </div>
  );
}

export function PollBannerNotice({
  initialSnapshot,
}: {
  initialSnapshot?: PollBannerSnapshot | null;
} = {}) {
  const pathname = usePathname();
  // The effect keys off the BOOLEAN, not the pathname: every client-side
  // navigation changes the pathname, and re-polling on each one would turn a
  // once-a-minute request into one per page view. Only crossing the
  // chrome boundary actually changes what this component should do.
  const chromeHidden = isChromeHiddenPath(pathname);
  const [snapshot, setSnapshot] = useState<PollBannerSnapshot | null>(initialSnapshot ?? null);
  const hasSeed = initialSnapshot !== undefined && initialSnapshot !== null;
  const lastLoadedAtRef = useRef<number>(0);

  useEffect(() => {
    // Nothing to draw on a chromeless page, so do not poll for it either.
    // Crossing back out flips `chromeHidden` and re-runs this, which is what
    // resumes polling.
    if (chromeHidden) return;

    let cancelled = false;
    async function load() {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/poll-banner");
        if (!res.ok) return;
        const body = (await res.json()) as PollBannerSnapshot;
        lastLoadedAtRef.current = Date.now();
        if (!cancelled) setSnapshot(body);
      } catch {
        // ignore - the banner is best-effort and must never break a page
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadedAtRef.current < POLL_INTERVAL_MS) return;
      void load();
    };
    if (hasSeed && lastLoadedAtRef.current === 0) {
      lastLoadedAtRef.current = Date.now();
    }
    if (lastLoadedAtRef.current === 0 || Date.now() - lastLoadedAtRef.current >= POLL_INTERVAL_MS) {
      void load();
    }
    const handle = setInterval(load, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(handle);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [chromeHidden, hasSeed]);

  // Login, register, banned and maintenance draw no navbar, so a strip here
  // would sit alone at the top of the page against no chrome at all.
  if (chromeHidden) return null;
  if (!snapshot?.enabled) return null;
  return <PollBannerStrip snapshot={snapshot} />;
}
