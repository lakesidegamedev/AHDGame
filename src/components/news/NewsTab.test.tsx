/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
