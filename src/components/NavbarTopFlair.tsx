"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { usePathname, useSearchParams } from "next/navigation";

type FlairMode = "indeterminate" | "fill" | "fill-fadeout" | "idle";

function isModifiedClick(e: PointerEvent) {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}

function shouldStartSpaBar(anchor: HTMLAnchorElement): boolean {
  if (anchor.target === "_blank" || anchor.hasAttribute("download")) return false;
  if (anchor.getAttribute("data-skip-nav-flair") != null) return false;
  try {
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return false;
    const next = `${url.pathname}${url.search}`;
    const cur = `${window.location.pathname}${window.location.search}`;
    return next !== cur;
  } catch {
    return false;
  }
}

/**
 * Page-load indicator: a thin solid bar along the top edge. Nothing shows at rest. It
 * sweeps while the client boots or a navigation is in flight, then fills and fades out.
 */
export function NavbarTopFlair({
  bootLoading,
  showLabel = true,
}: {
  bootLoading: boolean;
  showLabel?: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname}?${searchParams.toString()}`;

  const [mode, setMode] = useState<FlairMode>(() => (bootLoading ? "indeterminate" : "idle"));
  const [fillId, setFillId] = useState(0);

  const routeKeyPrev = useRef<string | null>(null);
  const spaAwaitingRoute = useRef(false);
  const prevBootLoading = useRef(bootLoading);

  const startFill = useCallback(() => {
    setFillId((n) => n + 1);
    setMode("fill");
  }, []);

  useEffect(() => {
    if (bootLoading) {
      requestAnimationFrame(() => setMode("indeterminate"));
    } else if (prevBootLoading.current) {
      requestAnimationFrame(() => startFill());
    }
    prevBootLoading.current = bootLoading;
  }, [bootLoading, startFill]);

  useEffect(() => {
    if (routeKeyPrev.current === null) {
      routeKeyPrev.current = routeKey;
      return;
    }
    if (routeKeyPrev.current === routeKey) return;
    routeKeyPrev.current = routeKey;

    if (spaAwaitingRoute.current) {
      spaAwaitingRoute.current = false;
      requestAnimationFrame(() => startFill());
    }
  }, [routeKey, startFill]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (isModifiedClick(e)) return;
      const el = (e.target as HTMLElement | null)?.closest?.("a[href]");
      if (!el) return;
      const a = el as HTMLAnchorElement;
      if (!shouldStartSpaBar(a)) return;
      spaAwaitingRoute.current = true;
      setMode("indeterminate");
    };

    const onPopState = () => {
      spaAwaitingRoute.current = true;
      setMode("indeterminate");
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  useEffect(() => {
    if (mode !== "indeterminate" || !spaAwaitingRoute.current) return;
    const t = window.setTimeout(() => {
      if (!spaAwaitingRoute.current) return;
      spaAwaitingRoute.current = false;
      setMode("idle");
    }, 14_000);
    return () => window.clearTimeout(t);
  }, [mode, routeKey]);

  return (
    <>
      {/* The word is only for the initial boot; in-app page changes keep the bar alone. */}
      {bootLoading && showLabel && mode === "indeterminate" && (
        <div
          role="status"
          className="pointer-events-none fixed left-1/2 top-2 z-[100] -translate-x-1/2 rounded-full border border-card-border bg-card/95 px-2.5 py-0.5 font-mono text-body-sm uppercase tracking-[0.12em] text-muted shadow-card"
        >
          Loading
        </div>
      )}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-[2px] overflow-hidden"
        aria-hidden
      >
        {mode === "indeterminate" && (
          <div className="ahd-nav-flair-track absolute inset-0 overflow-hidden">
            <div className="ahd-nav-flair-shimmer ahd-nav-flair-sweep" />
          </div>
        )}

        {(mode === "fill" || mode === "fill-fadeout") && (
          <div
            key={fillId}
            className={`absolute inset-0 ahd-nav-flair-fill-layer ${
              mode === "fill" ? "ahd-nav-flair-fill-once" : "ahd-nav-flair-fill-fadeout"
            }`}
            style={{ transformOrigin: "0 50%" }}
            onAnimationEnd={() => {
              if (mode === "fill") setMode("fill-fadeout");
              else setMode("idle");
            }}
          />
        )}
      </div>
    </>
  );
}
