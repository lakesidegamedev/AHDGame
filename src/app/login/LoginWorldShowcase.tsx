"use client";

import Image from "next/image";
import { ChevronLeft, ChevronRight, Globe, Pause, Play } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type TouchEvent,
} from "react";
import { CountryFlag } from "@/components/CountryFlag";
import {
  SLIDE_DWELL_MS,
  SLIDE_TRANSITION_MS,
  WORLD_SHOWCASE_SLIDES,
  type AtlasPanPreset,
  type WorldShowcaseSlide,
} from "./worldShowcaseSlides";

const PAN_CLASS: Record<AtlasPanPreset, string> = {
  "push-left": "ahd-atlas-pan-push-left",
  "pull-right": "ahd-atlas-pan-pull-right",
  "lift-up": "ahd-atlas-pan-lift-up",
  "settle-in": "ahd-atlas-pan-settle-in",
};

interface LoginWorldShowcaseProps {
  variant: "hero" | "banner";
  brand: ReactNode;
  eraLabel?: string;
  eraTagline?: string;
  description?: string;
  slides?: readonly WorldShowcaseSlide[];
}

function formatSlideNumber(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function AtlasMeridianOverlay({ accent }: { accent: string }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute -right-24 -top-24 h-[460px] w-[460px] rounded-full opacity-25 transition-colors duration-1000 xl:h-[580px] xl:w-[580px]"
        style={{
          background: `radial-gradient(circle, ${accent} 0%, transparent 68%)`,
        }}
      />
      <svg
        viewBox="0 0 600 600"
        className="ahd-atlas-orbit absolute -right-44 -top-44 h-[560px] w-[560px] text-white/15 xl:h-[680px] xl:w-[680px]"
        fill="none"
      >
        <circle cx="300" cy="300" r="210" stroke="currentColor" strokeWidth="1" />
        <circle
          cx="300"
          cy="300"
          r="268"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeDasharray="4 10"
        />
        <ellipse cx="300" cy="300" rx="210" ry="86" stroke="currentColor" strokeWidth="0.8" />
        <ellipse
          cx="300"
          cy="300"
          rx="210"
          ry="86"
          stroke="currentColor"
          strokeWidth="0.8"
          transform="rotate(60 300 300)"
        />
        <ellipse
          cx="300"
          cy="300"
          rx="210"
          ry="86"
          stroke="currentColor"
          strokeWidth="0.8"
          transform="rotate(-60 300 300)"
        />
        <circle cx="300" cy="90" r="3" fill={accent} />
        <circle cx="482" cy="405" r="2.5" fill="currentColor" />
      </svg>
      <div className="absolute inset-x-7 top-7 hidden h-px bg-white/10 lg:block">
        <span className="absolute left-0 top-0 h-3 w-px bg-white/30" />
        <span className="absolute right-0 top-0 h-3 w-px bg-white/30" />
      </div>
    </div>
  );
}

/**
 * Animated World Iteration landmark stage for /login.
 * Uses directional diagonal iris-wipe transitions, gentle Ken Burns camera
 * drift, rotating meridian geometry, and an interactive progress scrubber.
 */
export function LoginWorldShowcase({
  variant,
  brand,
  eraLabel,
  eraTagline,
  description,
  slides = WORLD_SHOWCASE_SLIDES,
}: LoginWorldShowcaseProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [previousIndex, setPreviousIndex] = useState<number | null>(null);
  const [transitionCount, setTransitionCount] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isDocumentHidden, setIsDocumentHidden] = useState(false);
  const [isViewportActive, setIsViewportActive] = useState(true);
  const [failedSrcs, setFailedSrcs] = useState<Record<string, true>>({});
  const touchStartX = useRef<number | null>(null);
  const elapsedMsRef = useRef(0);
  const lastTickRef = useRef<number | null>(null);
  const activeIndexRef = useRef(0);
  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  const count = slides.length;
  const activeSlide = slides[activeIndex] ?? slides[0];
  const previousSlide = previousIndex !== null ? slides[previousIndex] : null;
  const playbackStopped =
    isPaused || isHovered || isDocumentHidden || !isViewportActive || count <= 1;

  const goTo = useCallback(
    (nextIndex: number) => {
      if (count <= 1) return;
      const current = activeIndexRef.current;
      const wrapped = ((nextIndex % count) + count) % count;
      if (current === wrapped) return;
      activeIndexRef.current = wrapped;
      elapsedMsRef.current = 0;
      lastTickRef.current = Date.now();
      setPreviousIndex(current);
      setTransitionCount((n) => n + 1);
      setActiveIndex(wrapped);
    },
    [count]
  );

  const goNext = useCallback(() => goTo(activeIndex + 1), [activeIndex, goTo]);
  const goPrev = useCallback(() => goTo(activeIndex - 1), [activeIndex, goTo]);

  useEffect(() => {
    const handleVisibility = () => {
      setIsDocumentHidden(document.visibilityState === "hidden");
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsViewportActive(variant === "hero" ? mq.matches : !mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, [variant]);

  useEffect(() => {
    if (previousIndex === null) return;
    const timer = window.setTimeout(() => setPreviousIndex(null), SLIDE_TRANSITION_MS + 80);
    return () => window.clearTimeout(timer);
  }, [previousIndex, transitionCount]);

  useEffect(() => {
    if (playbackStopped) {
      if (lastTickRef.current !== null) {
        elapsedMsRef.current += Date.now() - lastTickRef.current;
        lastTickRef.current = null;
      }
      return;
    }
    const remaining = Math.max(250, SLIDE_DWELL_MS - elapsedMsRef.current);
    lastTickRef.current = Date.now();
    const timer = window.setTimeout(() => {
      elapsedMsRef.current = 0;
      lastTickRef.current = null;
      const current = activeIndexRef.current;
      const next = (current + 1) % count;
      activeIndexRef.current = next;
      setPreviousIndex(current);
      setTransitionCount((n) => n + 1);
      setActiveIndex(next);
    }, remaining);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeIndex, count, playbackStopped]);

  useEffect(() => {
    if (typeof window === "undefined" || !isViewportActive || count <= 1) return;
    const nextSlide = slides[(activeIndex + 1) % count];
    const preload = new window.Image();
    preload.src = nextSlide.imageSrc;
  }, [activeIndex, count, isViewportActive, slides]);

  const markImageFailed = useCallback((src: string) => {
    setFailedSrcs((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      goNext();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      goPrev();
    }
  };

  const handleTouchStart = (e: TouchEvent<HTMLElement>) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: TouchEvent<HTMLElement>) => {
    if (touchStartX.current === null) return;
    const deltaX = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(deltaX) < 44) return;
    if (deltaX < 0) goNext();
    else goPrev();
  };

  if (!activeSlide) return null;

  const isBanner = variant === "banner";
  const stageStyle = {
    "--atlas-accent": activeSlide.accent,
    "--atlas-dwell": `${SLIDE_DWELL_MS}ms`,
    "--atlas-transition": `${SLIDE_TRANSITION_MS}ms`,
  } as CSSProperties;

  const progressPlayState = playbackStopped ? "paused" : "running";

  const imageStack = (
    <div className="absolute inset-0 overflow-hidden bg-[#0c0c14]">
      {previousSlide && !failedSrcs[previousSlide.imageSrc] && (
        <div
          key={`prev-${previousSlide.id}-${transitionCount}`}
          className="ahd-atlas-exit absolute inset-0"
        >
          <Image
            src={previousSlide.imageSrc}
            alt=""
            aria-hidden="true"
            fill
            unoptimized
            sizes={isBanner ? "100vw" : "(min-width: 1024px) 58vw, 100vw"}
            className="object-cover"
            style={{ objectPosition: previousSlide.objectPosition ?? "center 42%" }}
          />
        </div>
      )}

      {!failedSrcs[activeSlide.imageSrc] && (
        <div
          key={`active-${activeSlide.id}-${transitionCount}`}
          className={`${transitionCount > 0 ? "ahd-atlas-wipe-in" : ""} absolute inset-0`}
        >
          <Image
            src={activeSlide.imageSrc}
            alt={`${activeSlide.title} — ${activeSlide.landmark}`}
            fill
            unoptimized
            priority={transitionCount === 0 && isViewportActive}
            sizes={isBanner ? "100vw" : "(min-width: 1024px) 58vw, 100vw"}
            className={`object-cover ${PAN_CLASS[activeSlide.pan]}`}
            style={{
              objectPosition: activeSlide.objectPosition ?? "center 42%",
              animationPlayState: progressPlayState,
            }}
            onError={() => markImageFailed(activeSlide.imageSrc)}
          />
        </div>
      )}

      {transitionCount > 0 && (
        <div
          key={`seam-${transitionCount}`}
          aria-hidden="true"
          className="ahd-atlas-seam pointer-events-none absolute inset-0"
        />
      )}

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-1000"
        style={{
          background: isBanner
            ? `linear-gradient(180deg, rgb(10 10 18 / 0.56) 0%, rgb(10 10 18 / 0.14) 36%, rgb(10 10 18 / 0.72) 74%, var(--background) 100%)`
            : `linear-gradient(180deg, rgb(10 10 18 / 0.62) 0%, rgb(10 10 18 / 0.10) 26%, rgb(10 10 18 / 0.16) 46%, rgb(10 10 18 / 0.86) 78%, rgb(10 10 18 / 0.96) 100%)`,
        }}
      />

      {!isBanner && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,rgb(10_10_18/0.68)_0%,transparent_58%)]"
        />
      )}

      {!isBanner && <AtlasMeridianOverlay accent={activeSlide.accent} />}
    </div>
  );

  if (isBanner) {
    return (
      <section
        aria-label="World Iteration nation showcase"
        style={stageStyle}
        onKeyDown={handleKeyDown}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className="relative mb-5 h-60 w-full overflow-hidden sm:h-72 lg:hidden"
      >
        {imageStack}

        <div className="relative z-10 flex h-full flex-col justify-between p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 shrink-0">{brand}</div>
            {eraLabel && (
              <span className="truncate rounded-full border border-white/20 bg-black/35 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/90">
                {eraLabel}
              </span>
            )}
          </div>

          <div className="min-w-0">
            <div
              key={`banner-copy-${activeSlide.id}-${transitionCount}`}
              className={transitionCount > 0 ? "ahd-atlas-reveal" : ""}
            >
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/80">
                {activeSlide.flagCode ? (
                  <CountryFlag
                    country={activeSlide.flagCode}
                    size="sm"
                    className="shadow-sm ring-1 ring-white/20"
                  />
                ) : (
                  <Globe className="h-3.5 w-3.5 text-white/80" aria-hidden="true" />
                )}
                <span>{activeSlide.region}</span>
                <span className="text-white/40">·</span>
                <span className="font-mono tabular-nums text-white/65">
                  {formatSlideNumber(activeIndex)}/{String(count).padStart(2, "0")}
                </span>
              </div>
              <p
                className="mt-1 truncate text-heading font-semibold tracking-tight text-white sm:text-display"
                style={{ fontFamily: "var(--font-fraunces), Georgia, serif" }}
              >
                {activeSlide.title}
              </p>
              <p className="truncate text-body-sm text-white/80">
                {activeSlide.landmark} · {activeSlide.location}
              </p>
            </div>

            <div className="mt-3 flex items-center gap-2.5">
              <div className="relative h-[2px] flex-1 overflow-hidden rounded-full bg-white/20">
                <div
                  key={`banner-bar-${activeIndex}-${transitionCount}`}
                  className="ahd-atlas-progress h-full origin-left rounded-full"
                  style={{
                    backgroundColor: activeSlide.accent,
                    animationPlayState: progressPlayState,
                  }}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label="Previous nation"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white/90 transition-colors hover:bg-white/15"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  aria-label="Next nation"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-black/35 text-white/90 transition-colors hover:bg-white/15"
                >
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <aside
      aria-label="World Iteration nation showcase"
      style={stageStyle}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onKeyDown={handleKeyDown}
      className="relative order-first hidden min-w-0 flex-col justify-between overflow-hidden bg-[#0c0c14] p-10 lg:flex lg:w-[54%] xl:w-[58%] xl:px-14 xl:py-12"
    >
      {imageStack}

      {/* Top editorial bar */}
      <div className="relative z-10 flex items-center justify-between gap-4">
        <div className="min-w-0">{brand}</div>
        {eraLabel && (
          <span className="inline-flex shrink-0 items-center gap-2 rounded-full border border-white/15 bg-black/35 px-3.5 py-1.5 text-[12px] font-semibold uppercase tracking-[0.14em] text-white/90 backdrop-blur-md">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full transition-colors duration-700"
              style={{ backgroundColor: activeSlide.accent }}
            />
            {eraLabel}
          </span>
        )}
      </div>

      {/* Bottom editorial nation lower-third + interactive atlas dock */}
      <div className="relative z-10 min-w-0">
        <div
          key={`hero-copy-${activeSlide.id}-${transitionCount}`}
          className={transitionCount > 0 ? "ahd-atlas-reveal" : ""}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/35 px-3 py-1 text-[12px] font-semibold uppercase tracking-[0.14em] text-white/90 backdrop-blur-md">
              {activeSlide.flagCode ? (
                <CountryFlag
                  country={activeSlide.flagCode}
                  size="sm"
                  className="ring-1 ring-white/25"
                />
              ) : (
                <Globe className="h-3.5 w-3.5 text-white/85" aria-hidden="true" />
              )}
              {activeSlide.region}
            </span>
            <span className="font-mono text-[12px] tracking-[0.12em] text-white/65 tabular-nums">
              {activeSlide.coordinates}
            </span>
          </div>

          <h2
            className="mt-4 text-[clamp(2.5rem,4vw,4rem)] font-semibold leading-[1.03] tracking-tight text-white drop-shadow-sm"
            style={{ fontFamily: "var(--font-fraunces), Georgia, serif" }}
          >
            {activeSlide.title}
          </h2>

          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-body-lg font-medium text-white/90">
            <span>{activeSlide.landmark}</span>
            <span aria-hidden="true" className="text-white/35">
              ·
            </span>
            <span className="text-white/70">{activeSlide.location}</span>
          </div>

          {(eraTagline || description) && (
            <p className="mt-4 max-w-lg text-body leading-relaxed text-white/70">
              {eraTagline ? `${eraTagline} ` : ""}
              {description ?? ""}
            </p>
          )}
        </div>

        {/* Interactive orbital segment scrubber */}
        <div className="mt-7 rounded-2xl border border-white/15 bg-black/35 p-3.5 backdrop-blur-md">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={goPrev}
                aria-label="Previous nation"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/85 transition-colors hover:border-white/35 hover:bg-white/15 hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setIsPaused((p) => !p)}
                aria-label={isPaused ? "Resume slideshow" : "Pause slideshow"}
                aria-pressed={isPaused}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/85 transition-colors hover:border-white/35 hover:bg-white/15 hover:text-white"
              >
                {isPaused ? (
                  <Play className="h-3.5 w-3.5 translate-x-px" aria-hidden="true" />
                ) : (
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Next nation"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/85 transition-colors hover:border-white/35 hover:bg-white/15 hover:text-white"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center gap-2.5 text-[12px] text-white/70">
              <span className="hidden uppercase tracking-[0.14em] text-white/50 xl:inline">
                {activeSlide.kind === "nation" ? "Playable nation" : "World institution"}
              </span>
              <span className="font-mono font-medium text-white tabular-nums">
                {formatSlideNumber(activeIndex)}
                <span className="text-white/40"> / {String(count).padStart(2, "0")}</span>
              </span>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Select a nation or landmark"
            className="mt-3 flex items-center gap-1"
          >
            {slides.map((slide, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={slide.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`Show ${slide.title}: ${slide.landmark}`}
                  title={`${slide.title} · ${slide.landmark}`}
                  onClick={() => goTo(idx)}
                  className={`group relative h-4 flex-1 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60 ${
                    isActive ? "flex-[3.4]" : ""
                  }`}
                >
                  <span
                    className={`block h-[3px] w-full overflow-hidden rounded-full transition-colors ${
                      isActive
                        ? "bg-white/25"
                        : slide.kind === "institution"
                          ? "bg-amber-200/30 group-hover:bg-amber-200/70"
                          : "bg-white/20 group-hover:bg-white/55"
                    }`}
                  >
                    {isActive && (
                      <span
                        key={`seg-bar-${activeIndex}-${transitionCount}`}
                        className="ahd-atlas-progress block h-full w-full origin-left rounded-full"
                        style={{
                          backgroundColor: activeSlide.accent,
                          animationPlayState: progressPlayState,
                        }}
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}
