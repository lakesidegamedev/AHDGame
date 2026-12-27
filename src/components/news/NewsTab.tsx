"use client";

import { useState, useEffect } from "react";
import type { SerializedPost } from "./NewsPost";
import { NewsFeed } from "./NewsFeed";
import { NewsWhoToWatch } from "./NewsWhoToWatch";
import { useHasSession } from "@/contexts/AuthDataContext";
import type { NewsCategory } from "@/lib/db/types/newsPost";
import type { NewsSort } from "@/lib/news/queries/newsQueries";
import { WIRE_NEWS_CATEGORIES, type NewsTabFeed } from "@/lib/news/types";

const WIRE_CATEGORY_LABELS: Record<NewsCategory, string> = {
  executive: "Executive",
  legislation: "Legislation",
  election: "Election",
  judicial: "Judicial",
  sovereign: "Sovereign",
  general: "General",
};

interface CurrentUser {
  name: string;
  avatarUrl?: string | null;
}

interface NewsTabProps {
  authorId?: string | null;
  initialFeed?: NewsTabFeed;
  initialPosts?: SerializedPost[];
  registerOnPost?: (fn: (post: SerializedPost) => void) => void;
  activeFeed: NewsTabFeed;
  onActiveFeedChange: (feed: NewsTabFeed) => void;
}

export function NewsTab({
  authorId,
  initialFeed = "article",
  initialPosts,
  registerOnPost,
  activeFeed,
  onActiveFeedChange,
}: NewsTabProps) {
  // A signed-out visitor has no character, so the per-user state starts
  // settled at null and never needs a state write from the effect below.
  const hasSession = useHasSession();
  const [sort, setSort] = useState<NewsSort>("newest");
  const [wireCategory, setWireCategory] = useState<NewsCategory | null>(null);
  const feedSort = activeFeed === "article" ? sort : "newest";
  const feedCategory = activeFeed === "wire" ? wireCategory : null;
  const feedInitialPosts =
    activeFeed === initialFeed && feedSort === "newest" && !feedCategory ? initialPosts : undefined;
  const [currentUser, setCurrentUser] = useState<CurrentUser | null | undefined>(
    hasSession ? undefined : null
  );
  const [currentCharacterId, setCurrentCharacterId] = useState<string | null>(null);
  const [moderationApiBase, setModerationApiBase] = useState<
    "/api/admin" | "/api/moderator" | null
  >(null);

  // Both endpoints are per-user and answer 401 for a signed-out visitor. The
  // news feed itself is public, so an anonymous read must not create two failed
  // requests (Lighthouse counts them as console errors).
  useEffect(() => {
    if (!hasSession) return;
    Promise.all([
      fetch("/api/character/me").then((res) => (res.ok ? res.json() : null)),
      fetch("/api/auth/me").then((res) => (res.ok ? res.json() : null)),
    ])
      .then(([charData, authData]) => {
        if (charData?.character) {
          setCurrentUser({ name: charData.character.name, avatarUrl: null });
          setCurrentCharacterId(charData.character._id ?? null);
        } else {
          setCurrentUser(null);
          setCurrentCharacterId(null);
        }
        if (authData?.user?.isAdmin) setModerationApiBase("/api/admin");
        else if (authData?.user?.isModerator) setModerationApiBase("/api/moderator");
        else setModerationApiBase(null);
      })
      .catch(() => {
        setCurrentUser(null);
        setCurrentCharacterId(null);
        setModerationApiBase(null);
      });
  }, [hasSession]);

  return (
    <div className="space-y-8">
      <div className="grid gap-6 lg:grid-cols-3 max-w-full">
        {/* Feed — 2/3 width */}
        <div className="lg:col-span-2 min-w-0 space-y-3">
          <div
            className="flex flex-wrap gap-1 border-b border-card-border"
            role="tablist"
            aria-label="News feeds"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeFeed === "article"}
              onClick={() => onActiveFeedChange("article")}
              className={`-mb-px border-b-2 px-4 py-2 text-body font-semibold whitespace-nowrap transition-colors ${
                activeFeed === "article"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              News
            </button>
            {!authorId && (
              <button
                type="button"
                role="tab"
                aria-selected={activeFeed === "wire"}
                onClick={() => onActiveFeedChange("wire")}
                className={`-mb-px border-b-2 px-4 py-2 text-body font-semibold whitespace-nowrap transition-colors ${
                  activeFeed === "wire"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                Wire Service
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={activeFeed === "advertisement"}
              onClick={() => onActiveFeedChange("advertisement")}
              className={`-mb-px border-b-2 px-4 py-2 text-body font-semibold whitespace-nowrap transition-colors ${
                activeFeed === "advertisement"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Sponsored
            </button>
          </div>
          {activeFeed === "article" && (
            <label className="flex items-center justify-end gap-2 text-body-sm text-muted">
              Sort news
              <select
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm text-foreground"
                value={sort}
                onChange={(event) =>
                  setSort(event.target.value === "popular" ? "popular" : "newest")
                }
              >
                <option value="newest">Newest</option>
                <option value="popular">Most popular</option>
              </select>
            </label>
          )}
          {activeFeed === "wire" && (
            <div
              className="flex items-center gap-0.5 overflow-x-auto border-b border-card-border"
              role="group"
              aria-label="Filter wire dispatches by category"
            >
              <button
                type="button"
                aria-pressed={wireCategory === null}
                onClick={() => setWireCategory(null)}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  wireCategory === null
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                All
              </button>
              {WIRE_NEWS_CATEGORIES.map((category) => (
                <button
                  key={category}
                  type="button"
                  aria-pressed={wireCategory === category}
                  onClick={() => setWireCategory(category)}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                    wireCategory === category
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                >
                  {WIRE_CATEGORY_LABELS[category]}
                </button>
              ))}
            </div>
          )}
          {/* With server-fetched posts, render the feed immediately (SSR-visible for
              crawlers); auth-dependent affordances fill in once /api/auth/me resolves. */}
          {currentUser === undefined && !feedInitialPosts ? (
            <div className="space-y-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  className="rounded-xl border border-card-border bg-card p-4 animate-pulse"
                >
                  <div className="flex gap-3 mb-3">
                    <div className="h-9 w-9 rounded-full bg-card-border shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-32 rounded bg-card-border" />
                      <div className="h-2.5 w-20 rounded bg-card-border" />
                    </div>
                    <div className="h-2.5 w-12 rounded bg-card-border shrink-0" />
                  </div>
                  <div className="space-y-2">
                    <div className="h-3 w-full rounded bg-card-border" />
                    <div className="h-3 w-4/5 rounded bg-card-border" />
                    <div className="h-3 w-3/5 rounded bg-card-border" />
                  </div>
                  <div className="flex items-center gap-3 mt-3 pt-3 border-t border-card-border">
                    <div className="h-2.5 w-12 rounded bg-card-border" />
                    <div className="h-2.5 w-16 rounded bg-card-border" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <NewsFeed
              key={`${activeFeed}:${feedSort}:${feedCategory ?? "all"}`}
              feed={activeFeed}
              initialFeed={initialFeed}
              sort={feedSort}
              category={feedCategory}
              currentUser={currentUser ?? null}
              currentCharacterId={currentCharacterId}
              authorId={activeFeed === "wire" ? null : authorId}
              initialPosts={feedInitialPosts}
              registerOnPost={registerOnPost}
              moderationApiBase={moderationApiBase}
            />
          )}
        </div>

        {/* Sidebar — 1/3 width */}
        <div className="space-y-6 min-w-0">
          <NewsWhoToWatch />

          {currentUser === null && (
            <div className="rounded-xl border border-card-border bg-card p-5">
              <h3 className="mb-2 text-body-lg font-semibold">Join the conversation</h3>
              <p className="text-body-sm text-muted">
                Create a character and log in to post free news (6h cooldown), place sponsored posts
                (5 AP plus 100,000 in your character&apos;s home currency), and react to the feed.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
