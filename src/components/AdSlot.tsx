"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { isAdBannerPath } from "@/lib/adTrialPaths";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { fetchJson } from "@/lib/observability/fetchJson";

interface PlayerAdData {
  _id: string;
  imageUrl: string;
  linkUrl: string | null;
  altText: string | null;
  characterName: string;
}

// ── Player ad banner ──────────────────────────────────────────────────────────

interface PlayerAdBannerProps {
  onNoAd: () => void;
  canHide: boolean;
}

function PlayerAdBanner({ onNoAd, canHide }: PlayerAdBannerProps) {
  const t = useTranslations("layout.playerAd");
  const [ad, setAd] = useState<PlayerAdData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [hiding, setHiding] = useState(false);
  const [hideError, setHideError] = useState(false);
  const onNoAdRef = useRef(onNoAd);

  // Keep ref current so the async fetch callback never holds a stale closure.
  useEffect(() => {
    onNoAdRef.current = onNoAd;
  });

  useEffect(() => {
    let cancelled = false;
    fetch("/api/player-ads/next", { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error("Could not load advertisement");
        return r.json();
      })
      .then((data: { ad: PlayerAdData | null }) => {
        if (cancelled) return;
        if (data.ad) {
          setAd(data.ad);
          fetchJson(`/api/player-ads/${data.ad._id}/view`, {
            method: "POST",
            feature: "player-ad-view",
          }).catch(() => {});
        } else {
          onNoAdRef.current();
        }
      })
      .catch(() => {
        if (!cancelled) onNoAdRef.current();
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [generation]);

  async function hideAd() {
    if (!ad || hiding) return;
    setHiding(true);
    setHideError(false);
    try {
      const response = await fetch(`/api/player-ads/${ad._id}/hide`, { method: "POST" });
      if (!response.ok) throw new Error("Could not hide advertisement");
      setAd(null);
      setLoaded(false);
      setGeneration((value) => value + 1);
    } catch {
      setHideError(true);
    } finally {
      setHiding(false);
    }
  }

  if (!loaded) return <div style={{ minHeight: 66 }} />;
  if (!ad) return null;

  const img = (
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary user-supplied ad URL, not whitelisted for Next/Image
    <img
      src={ad.imageUrl}
      alt={ad.altText ?? `Player advertisement by ${ad.characterName}`}
      loading="lazy"
      decoding="async"
      width={728}
      height={80}
      className="h-auto w-full rounded object-contain"
      style={{ maxHeight: 80 }}
    />
  );

  return (
    <div className="w-full">
      <div className="relative">
        {ad.linkUrl ? (
          <a href={ad.linkUrl} target="_blank" rel="noopener noreferrer nofollow" className="block">
            {img}
          </a>
        ) : (
          img
        )}
        {/* text-muted at full opacity: the 50% variant measured 2.3:1 on the
            card surface, an axe contrast failure at 10px. */}
        <div className="mt-0.5 flex items-center justify-end gap-3 text-body-sm text-muted">
          <span>Player ad · {ad.characterName}</span>
          {canHide && (
            <button
              type="button"
              onClick={hideAd}
              disabled={hiding}
              className="underline hover:text-foreground disabled:opacity-50"
            >
              {hiding ? t("hiding") : t("hide")}
            </button>
          )}
        </div>
        {hideError && (
          <p role="alert" className="text-right text-body-sm text-error">
            {t("hideFailed")}
          </p>
        )}
      </div>
    </div>
  );
}

// ── AdSlot ────────────────────────────────────────────────────────────────────
// Placed once in the root layout, renders as a compact footer card.
// Shows player-run banner ads on listed paths. Ad-free Patreon subscribers
// see nothing.

export function AdSlot() {
  const pathname = usePathname();
  const { user, loading } = useAuthMe();
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (loading) return;
    const pref: string = user?.patreonAdPreference ?? "all-ads";
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShow(pref !== "ad-free");
  }, [pathname, loading, user?.patreonAdPreference, user?.id]);

  if (!isAdBannerPath(pathname)) return null;
  if (loading || !show) return null;

  return (
    <div className="w-full border-t border-card-border bg-card px-4 py-2 sm:px-6 mb-14">
      <div className="mx-auto max-w-7xl">
        <PlayerAdBanner
          key={user?.id ?? "guest"}
          canHide={typeof user?.id === "string"}
          onNoAd={() => setShow(false)}
        />
      </div>
    </div>
  );
}
