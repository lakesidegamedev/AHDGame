/** @vitest-environment happy-dom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NewsTabFeed } from "@/lib/news/types";
import type { SerializedPost } from "./NewsPost";
import { NewsTab } from "./NewsTab";

vi.mock("@/contexts/AuthDataContext", () => ({ useHasSession: () => false }));
vi.mock("./NewsWhoToWatch", () => ({ NewsWhoToWatch: () => null }));
vi.mock("./NewsPost", () => ({
  NewsPost: ({ post }: { post: SerializedPost }) => <p>{post.title}</p>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function article(id: string): SerializedPost {
  return {
    _id: id,
    authorId: "author",
    authorSequentialId: 1,
    authorName: "Reporter",
    authorAvatarUrl: null,
    authorParty: null,
    title: id,
    content: "Article body",
    reactions: { agree: 0, disagree: 0 },
    replyCount: 0,
    userReaction: null,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

it("keeps newest first by default and loads more articles in the chosen order", async () => {
  const fetchPosts = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ posts: Array.from({ length: 20 }, (_, i) => article(`Rank ${i}`)) })
    )
    .mockResolvedValueOnce(Response.json({ posts: [article("Next page")] }));
  vi.stubGlobal("fetch", fetchPosts);
  render(
    <NewsTab
      authorId="author"
      initialPosts={[article("Newest post")]}
      activeFeed="article"
      onActiveFeedChange={vi.fn()}
    />
  );

  const sort = screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort news" });
  expect(sort.value).toBe("newest");
  expect(screen.queryByRole("tab", { name: "Wire Service" })).toBeNull();
  expect(screen.getByText("Newest post")).toBeTruthy();
  expect(fetchPosts).not.toHaveBeenCalled();

  fireEvent.change(sort, { target: { value: "popular" } });
  await screen.findByText("Rank 0");
  expect(new URL(fetchPosts.mock.calls[0][0]).searchParams.get("authorId")).toBe("author");
  expect(new URL(fetchPosts.mock.calls[0][0]).searchParams.get("sort")).toBe("popular");
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await screen.findByText("Next page");
  const next = new URL(fetchPosts.mock.calls[1][0]).searchParams;
  expect(next.get("offset")).toBe("20");
  expect(next.get("sort")).toBe("popular");

  fireEvent.change(sort, { target: { value: "newest" } });
  await waitFor(() => expect(screen.getByText("Newest post")).toBeTruthy());
  expect(fetchPosts).toHaveBeenCalledTimes(2);
});

function wirePost(id: string, category: SerializedPost["category"]): SerializedPost {
  return {
    ...article(id),
    authorName: "National Wire Service",
    isSystem: true,
    category,
  };
}

function StatefulNewsTab({
  initialFeed = "article",
  initialPosts,
}: {
  initialFeed?: NewsTabFeed;
  initialPosts?: SerializedPost[];
}) {
  const [activeFeed, setActiveFeed] = useState<NewsTabFeed>(initialFeed);
  return (
    <NewsTab
      initialFeed={initialFeed}
      initialPosts={activeFeed === initialFeed ? initialPosts : undefined}
      activeFeed={activeFeed}
      onActiveFeedChange={setActiveFeed}
    />
  );
}

it("switches to the Wire Service tab and filters dispatches by category", async () => {
  const fetchPosts = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ posts: [wirePost("Wire overview", "general")] }))
    .mockResolvedValueOnce(Response.json({ posts: [wirePost("Executive order", "executive")] }))
    .mockResolvedValueOnce(Response.json({ posts: [] }))
    .mockResolvedValueOnce(Response.json({ posts: [wirePost("Wire overview", "general")] }));
  vi.stubGlobal("fetch", fetchPosts);

  render(<StatefulNewsTab initialPosts={[article("Player Story")]} />);

  expect(screen.getByText("Player Story")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Wire Service" })).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Wire Service" }));
  await screen.findByText("Wire overview");
  expect(screen.queryByRole("combobox", { name: "Sort news" })).toBeNull();
  const wireUrl = new URL(fetchPosts.mock.calls[0][0]).searchParams;
  expect(wireUrl.get("feed")).toBe("wire");
  expect(wireUrl.get("category")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Executive" }));
  await screen.findByText("Executive order");
  const execUrl = new URL(fetchPosts.mock.calls[1][0]).searchParams;
  expect(execUrl.get("feed")).toBe("wire");
  expect(execUrl.get("category")).toBe("executive");

  fireEvent.click(screen.getByRole("button", { name: "Judicial" }));
  await screen.findByText("No wire dispatches yet");
  expect(
    screen.getByText("No National Wire Service dispatches in this category yet.")
  ).toBeTruthy();
  const judicialUrl = new URL(fetchPosts.mock.calls[2][0]).searchParams;
  expect(judicialUrl.get("feed")).toBe("wire");
  expect(judicialUrl.get("category")).toBe("judicial");

  fireEvent.click(screen.getByRole("button", { name: "All" }));
  await screen.findByText("Wire overview");
  const allUrl = new URL(fetchPosts.mock.calls[3][0]).searchParams;
  expect(allUrl.get("feed")).toBe("wire");
  expect(allUrl.get("category")).toBeNull();
});

it("uses server-rendered wire posts when opened directly on the Wire Service tab", async () => {
  const fetchPosts = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ posts: [wirePost("Executive order", "executive")] }));
  vi.stubGlobal("fetch", fetchPosts);

  render(
    <StatefulNewsTab
      initialFeed="wire"
      initialPosts={[wirePost("Initial wire headline", "general")]}
    />
  );

  expect(screen.getByText("Initial wire headline")).toBeTruthy();
  expect(fetchPosts).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Executive" }));
  await screen.findByText("Executive order");
  expect(fetchPosts).toHaveBeenCalledTimes(1);
});
