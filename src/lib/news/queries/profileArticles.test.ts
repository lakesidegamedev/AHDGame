import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getProfileArticles } from "./profileArticles";

describe("profile articles", () => {
  it("returns only the latest public authored articles, including untitled and legacy posts", async () => {
    const db = createInMemoryDb();
    const author = new ObjectId();
    const base = { authorId: author, content: "Post text", createdAt: new Date("2026-01-01") };
    const post = (day: number, extra: Record<string, unknown> = {}) => ({
      ...base,
      _id: new ObjectId(),
      createdAt: new Date(`2026-01-${String(day).padStart(2, "0")}`),
      ...extra,
    });
    const old = post(1);
    const legacy = post(2);
    const untitled = post(3, { feedType: "article" });
    const titled = post(4, {
      feedType: "article",
      title: "A headline",
      publisher: { id: "company", name: "Northern Gazette" },
      moderation: { status: "visible" },
    });
    db.seed("newsPosts", [
      old,
      legacy,
      untitled,
      titled,
      post(5, { moderation: { status: "hidden" } }),
      post(6, { moderation: { status: "removed" } }),
      post(7, { feedType: "advertisement" }),
      post(8, { parentId: new ObjectId() }),
      post(9, { isSystem: true }),
      post(10, { authorId: new ObjectId() }),
    ]);
    const result = await getProfileArticles(db as unknown as Db, author);
    expect(result.map((row) => row.id)).toEqual(
      [titled, untitled, legacy].map((row) => row._id.toHexString())
    );
    expect(result[0].publisher?.name).toBe("Northern Gazette");
    expect(result[1].publisher).toBeUndefined();
    expect(result[0].title).toBe("A headline");
    expect(result[1].title).toBeNull();
  });
});
