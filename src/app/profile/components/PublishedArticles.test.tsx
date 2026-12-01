import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PublishedArticles } from "./PublishedArticles";

vi.mock("@/components/time/GameMonthTime", () => ({ GameMonthTime: () => null }));

describe("PublishedArticles", () => {
  it("links article details and the character-filtered news archive", () => {
    const html = renderToStaticMarkup(
      <PublishedArticles
        authorId="abc123"
        articles={[
          {
            id: "post1",
            title: "A headline",
            content: "Body",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "post2",
            title: null,
            content: "Untitled article text",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ]}
      />
    );
    expect(html).toContain('href="/news/post/post1"');
    expect(html).toContain('href="/news/post/post2"');
    expect(html).toContain('href="/news?author=abc123"');
    expect(html).toContain("Untitled article text");
  });
  it("shows an empty state and keeps the archive link", () => {
    const html = renderToStaticMarkup(<PublishedArticles authorId="abc123" articles={[]} />);
    expect(html).toContain("No published articles yet.");
    expect(html).toContain('href="/news?author=abc123"');
  });
});
