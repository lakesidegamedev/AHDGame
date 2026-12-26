"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { NewsPost, type SerializedPost } from "./NewsPost";
import type { NewsCategory } from "@/lib/db/types/newsPost";
import type { NewsSort } from "@/lib/news/queries/newsQueries";
import type { NewsTabFeed } from "@/lib/news/types";

interface NewsFeedProps {
  feed: NewsTabFeed;
  initialFeed?: NewsTabFeed;
  sort?: NewsSort;
  category?: NewsCategory | null;
  currentUser: {
    name: string;
    avatarUrl?: string | null;
  } | null;
  /** Character _id of the signed-in viewer, used to surface the author-only Edit affordance. */
  currentCharacterId?: string | null;
  authorId?: string | null;
  initialPosts?: SerializedPost[];
  registerOnPost?: (fn: (post: SerializedPost) => void) => void;
  moderationApiBase?: "/api/admin" | "/api/moderator" | null;
}

export function NewsFeed({
  feed,
  initialFeed = "article",
  sort = "newest",
  category = null,
  currentUser,
  currentCharacterId = null,
  authorId,
  initialPosts,
  registerOnPost,
  moderationApiBase = null,
}: NewsFeedProps) {
  const [posts, setPosts] = useState<SerializedPost[]>(initialPosts ?? []);
  const [loading, setLoading] = useState(!initialPosts);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(initialPosts ? initialPosts.length === 20 : true);
  const [error, setError] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState<string | null>(null);
  const [authorSequentialId, setAuthorSequentialId] = useState<number | null>(null);
  const nextOffset = useRef(initialPosts?.length ?? 0);
  const activeRequest = useRef<AbortController | null>(null);

  const fetchPosts = useCallback(
    async (offset = 0, append = false) => {
      activeRequest.current?.abort();
      const request = new AbortController();
      activeRequest.current = request;
      try {
        const url = new URL("/api/news", window.location.origin);
        url.searchParams.set("limit", "20");
        url.searchParams.set("offset", String(offset));
        url.searchParams.set("feed", feed);
        if (feed === "article" && sort === "popular") url.searchParams.set("sort", sort);
        if (feed === "wire" && category) url.searchParams.set("category", category);
        if (authorId && feed !== "wire") url.searchParams.set("authorId", authorId);

        const res = await fetch(url.toString(), { signal: request.signal });
        if (!res.ok) throw new Error("Failed to load posts");
        const data = await res.json();
        if (request.signal.aborted) return;
        const fetched: SerializedPost[] = data.posts;
        nextOffset.current = offset + fetched.length;
        if (append) {
          setPosts((prev) => {
            const existing = new Set(prev.map((post) => post._id));
            return [...prev, ...fetched.filter((post) => !existing.has(post._id))];
          });
        } else {
          setPosts(fetched);
          if (authorId && fetched.length > 0) {
            setAuthorName(fetched[0].authorName);
            setAuthorSequentialId(fetched[0].authorSequentialId ?? null);
          }
        }
        setHasMore(fetched.length === 20);
      } catch {
        if (!request.signal.aborted) setError("Failed to load posts. Please try again.");
      }
    },
    [authorId, category, feed, sort]
  );

  useEffect(() => {
    if (initialPosts && feed === initialFeed && sort === "newest" && !category) {
      // initialPosts were server-rendered; restore them when returning from another feed.
      setPosts(initialPosts);
      nextOffset.current = initialPosts.length;
      setHasMore(initialPosts.length === 20);
      setError(null);
      setAuthorName(authorId ? (initialPosts[0]?.authorName ?? null) : null);
      setAuthorSequentialId(authorId ? (initialPosts[0]?.authorSequentialId ?? null) : null);
      setLoading(false);
      return () => activeRequest.current?.abort();
    }
    setLoading(true);
    setPosts([]);
    setAuthorName(null);
    setAuthorSequentialId(null);
    fetchPosts(0, false).finally(() => setLoading(false));
    return () => activeRequest.current?.abort();
  }, [authorId, category, fetchPosts, initialFeed, initialPosts, feed, sort]);

  async function handleLoadMore() {
    setLoadingMore(true);
    await fetchPosts(nextOffset.current, true);
    setLoadingMore(false);
  }

  const handleNewPost = useCallback(
    (post: SerializedPost) => {
      const kind = post.feedType ?? "article";
      if (kind !== feed) return;
      if (sort === "popular") {
        void fetchPosts();
        return;
      }
      nextOffset.current += 1;
      setPosts((prev) => [post, ...prev]);
    },
    [feed, fetchPosts, sort]
  );

  const handleModerationRemove = useCallback((postId: string) => {
    setPosts((prev) => prev.filter((p) => p._id !== postId));
  }, []);

  // Register the new-post handler so the page-level modal composer can inject posts
  useEffect(() => {
    registerOnPost?.(handleNewPost);
  }, [registerOnPost, handleNewPost]);

  function handleReactionChange(
    postId: string,
    reactions: { agree: number; disagree: number },
    userReaction: "agree" | "disagree" | null
  ) {
    setPosts((prev) => prev.map((p) => (p._id === postId ? { ...p, reactions, userReaction } : p)));
  }

  function handlePostEdited(
    postId: string,
    patch: {
      title: string | null;
      content: string;
      imageUrl: string | null;
      editedAt: string | null;
    }
  ) {
    setPosts((prev) => prev.map((p) => (p._id === postId ? { ...p, ...patch } : p)));
  }

  return (
    <div className="space-y-4">
      {/* Author filter banner */}
      {authorId && feed !== "wire" && (
        <div className="flex items-center justify-between rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
          <div className="flex items-center gap-2 text-body">
            <svg
              className="h-4 w-4 text-primary shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
              />
            </svg>
            <span className="text-muted">
              Showing posts by{" "}
              {authorName ? (
                <Link
                  href={`/character/${authorSequentialId ?? authorId}`}
                  className="font-medium text-foreground hover:text-primary transition-colors"
                >
                  {authorName}
                </Link>
              ) : (
                <span className="font-medium text-foreground">this politician</span>
              )}
            </span>
          </div>
          <Link
            href="/news"
            className="text-body-sm text-muted hover:text-foreground transition-colors"
          >
            Clear filter ×
          </Link>
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border border-card-border bg-card p-4 animate-pulse">
              <div className="flex gap-3 mb-3">
                <div className="h-9 w-9 rounded-full bg-card-border shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-32 rounded bg-card-border" />
                  <div className="h-2.5 w-20 rounded bg-card-border" />
                </div>
              </div>
              <div className="space-y-2">
                <div className="h-3 w-full rounded bg-card-border" />
                <div className="h-3 w-4/5 rounded bg-card-border" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-card-border bg-card p-8 text-center">
          <p className="text-body text-error">{error}</p>
          <button
            onClick={() => {
              setError(null);
              setLoading(true);
              fetchPosts(0, false).finally(() => setLoading(false));
            }}
            className="mt-3 text-body-sm text-primary hover:underline"
          >
            Try again
          </button>
        </div>
      ) : posts.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-12 text-center">
          <p className="font-medium text-foreground">
            {feed === "wire" ? "No wire dispatches yet" : "No posts yet"}
          </p>
          <p className="mt-1 text-body text-muted">
            {feed === "wire"
              ? category
                ? "No National Wire Service dispatches in this category yet."
                : "National Wire Service dispatches will appear here as world events unfold."
              : authorId
                ? feed === "advertisement"
                  ? "This politician has no sponsored posts yet."
                  : "This politician hasn't posted anything yet."
                : currentUser
                  ? feed === "advertisement"
                    ? 'No sponsored posts yet. Use "Place ad" in the banner.'
                    : 'Be the first to post. Use "Post news" in the banner.'
                  : feed === "advertisement"
                    ? "Sign in to place a sponsored post."
                    : "Sign in with a character to post updates."}
          </p>
        </div>
      ) : (
        <>
          {posts.map((post) => (
            <div key={post._id} className="ahd-cv-auto">
              <NewsPost
                post={post}
                canInteract={!!currentUser}
                currentCharacterId={currentCharacterId}
                moderationApiBase={moderationApiBase}
                onReactionChange={handleReactionChange}
                onModerationRemove={handleModerationRemove}
                onPostEdited={handlePostEdited}
              />
            </div>
          ))}

          {hasMore && (
            <button
              onClick={handleLoadMore}
              disabled={loadingMore}
              className="w-full rounded-xl border border-card-border bg-card py-3 text-body text-muted transition-colors hover:border-primary/30 hover:text-foreground disabled:opacity-50"
            >
              {loadingMore ? "Loading..." : "Load more"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
