import { changeMediaWriter, listMediaBylines } from "@/lib/news/mediaBylines";
import { loadNewsPostPublic } from "@/lib/news/loadNewsPostPublic";
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { createNewsPost, editNewsPost } from "./newsCommands";
import { moneyHistoryKind, moneyHistoryWallet } from "@/lib/character/moneyHistory/rules";
import { deriveLedgerEntries } from "@/lib/ledger/deriveFromTx";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
let ownedDb: Db;
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ownedDb }));
vi.mock("@/lib/discordWebhooks", () => ({
  sendNewsEvent: vi.fn(),
  editNewsEvent: vi.fn(),
  DISCORD_COLORS: { newsPost: 1 },
}));
vi.mock("@/lib/achievements/triggers", () => ({ checkNewsPostAchievements: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/db/patreonBorders", () => ({ fetchBordersByUserIds: async () => new Map() }));
vi.mock("@/lib/siteMetadata", () => ({ getSiteUrl: () => "https://example.com" }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));
import { sendNewsEvent, editNewsEvent } from "@/lib/discordWebhooks";
import { checkNewsPostAchievements } from "@/lib/achievements/triggers";
const user = new ObjectId(),
  inactive = new ObjectId(),
  active = new ObjectId();
function fixture() {
  const f = createTransactionalMemoryDb();
  ownedDb = f.db;
  vi.mocked(sendNewsEvent).mockClear();
  vi.mocked(editNewsEvent).mockClear();
  vi.mocked(checkNewsPostAchievements).mockClear();
  f.memory.seed("gameState", [
    { _id: "current", currentTurn: 100, isProcessing: false, preset: "2027-default" },
  ]);
  f.memory.seed("exchangeRates", [
    { _id: "US", currencyCode: "USD", rate: 1, baseRate: 1 },
    { _id: "CA", currencyCode: "CAD", rate: 2, baseRate: 2 },
  ]);
  f.memory.seed("users", [{ _id: user, activeCharacterId: active }]);
  f.memory.seed("characters", [
    {
      _id: inactive,
      userId: user,
      name: "Inactive character",
      countryId: "US",
      party: "independent",
      actions: 20,
      currencyBalances: { personal: { USD: 500000 } },
    },
    {
      _id: active,
      userId: user,
      name: "Active character",
      countryId: "CA",
      party: "independent",
      actions: 20,
      currencyBalances: { personal: { CAD: 500000 } },
    },
  ]);
  return f;
}
const run = (db: Db, feedType: "advertisement" | "article" = "advertisement") => {
  ownedDb = db;
  return createNewsPost(db, { userId: String(user), content: "Synthetic post content", feedType });
};
describe("sponsored publication and active author", () => {
  it.each([
    { collection: "characters", op: "updateOne" as const, onCall: 2 },
    { collection: "newsPosts", op: "insertOne" as const, onCall: 1 },
    { collection: "financialTxLog", op: "insertOne" as const, onCall: 1 },
  ])(
    "a landed $collection interruption restores charge and post without external publication",
    async (point) => {
      const { db, memory } = fixture();
      const fault = withInjectedCrash(memory, { ...point, afterWrite: true });
      await expect(run(fault.db)).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      expect(sendNewsEvent).not.toHaveBeenCalled();
      expect(checkNewsPostAchievements).not.toHaveBeenCalled();
      expect(await db.collection("newsPosts").countDocuments({})).toBe(0);
      expect(await db.collection("financialTxLog").countDocuments({})).toBe(0);
      expect(
        (await db.collection("characters").findOne({ _id: active }))?.currencyBalances.personal.CAD
      ).toBe(500000);
      const reply = await run(db);
      expect(reply.post.authorId).toBe(String(active));
      expect((await db.collection("characters").findOne({ _id: active }))?.actions).toBe(15);
      expect(
        (await db.collection("characters").findOne({ _id: inactive }))?.currencyBalances.personal
          .USD
      ).toBe(500000);
      const receipt = await db
        .collection("financialTxLog")
        .findOne({ type: "sponsored_post_payment" });
      expect(receipt).toMatchObject({
        subjectId: active,
        amount: -100000,
        currencyCode: "CAD",
        meta: { wallet: "personal", newsPostId: reply.post._id },
      });
      expect(moneyHistoryKind("sponsored_post_payment")).toBe("sponsored_post");
      expect(moneyHistoryWallet("sponsored_post_payment", receipt!.meta)).toBe("personal");
      expect(
        deriveLedgerEntries([receipt as unknown as FinancialTxLogEntry])[0].legs.some((leg) =>
          leg.account.includes("sponsored_news_placement")
        )
      ).toBe(true);
      await expect(run(db)).rejects.toMatchObject({ status: 429 });
      expect(await db.collection("newsPosts").countDocuments({})).toBe(1);
    }
  );
  it.each(["article", "advertisement"] as const)(
    "overlapping %s requests publish one post",
    async (feedType) => {
      const { db } = fixture();
      const replies = await Promise.allSettled([run(db, feedType), run(db, feedType)]);
      expect(replies.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await db.collection("newsPosts").countDocuments({})).toBe(1);
      expect((await db.collection("characters").findOne({ _id: active }))?.actions).toBe(
        feedType === "article" ? 20 : 15
      );
    }
  );
  it("will not edit a sibling character's post or post during a turn", async () => {
    const { db } = fixture();
    const post = await db
      .collection("newsPosts")
      .insertOne({ authorId: inactive, content: "Old post" });
    await expect(
      editNewsPost(db, {
        userId: String(user),
        postId: String(post.insertedId),
        content: "Changed",
      })
    ).rejects.toMatchObject({ status: 403 });
    await db.collection("gameState").updateOne({}, { $set: { isProcessing: true } });
    await expect(run(db)).rejects.toMatchObject({ status: 409 });
    expect((await db.collection("characters").findOne({ _id: active }))?.actions).toBe(20);
  });
});

describe("discord embed sync on edit", () => {
  it("updates the linked Discord message in place with the edited text", async () => {
    const { db } = fixture();
    const inserted = await db.collection("newsPosts").insertOne({
      authorId: active,
      title: "Election results",
      content: "This vixtoru comes after a brutal divide",
      feedType: "article",
      createdAt: new Date("2026-12-17T22:44:35.946Z"),
      discordMessageId: "1583253610568089662",
    });
    vi.mocked(editNewsEvent).mockResolvedValue(true);
    await editNewsPost(db, {
      userId: String(user),
      postId: String(inserted.insertedId),
      title: "Election results",
      content: "This victory comes after a brutal divide",
    });
    await vi.waitFor(() => expect(editNewsEvent).toHaveBeenCalled());
    expect(editNewsEvent).toHaveBeenCalledWith(
      "1583253610568089662",
      expect.objectContaining({
        title: "Election results",
        description: "This victory comes after a brutal divide",
      })
    );
  });

  it("does nothing when the post has no linked Discord message", async () => {
    const { db } = fixture();
    const inserted = await db.collection("newsPosts").insertOne({
      authorId: active,
      content: "Old text",
      feedType: "article",
      createdAt: new Date("2026-12-17T22:44:35.946Z"),
    });
    await editNewsPost(db, {
      userId: String(user),
      postId: String(inserted.insertedId),
      content: "New text",
    });
    await Promise.resolve();
    expect(editNewsEvent).not.toHaveBeenCalled();
  });
});

describe("media company bylines", () => {
  const companyId = new ObjectId();
  const publisherId = String(companyId);
  const publisher = { id: publisherId, name: "Northern Gazette" };
  const article = {
    userId: String(user),
    content: "Election results",
    feedType: "article" as const,
    publisherId,
  };
  const seat = { _id: companyId, type: "media", name: publisher.name, ceoId: active, userId: user };
  const change = { publisherId, characterId: String(inactive), action: "appoint" as const };

  it("uses the current CEO and the ordinary author cooldown, including for personal posts", async () => {
    const { memory, db } = fixture();
    memory.seed("corporations", [seat]);
    expect(await listMediaBylines(db, article.userId)).toEqual([{ ...publisher, writers: [] }]);
    await expect(createNewsPost(db, { ...article, feedType: "advertisement" })).rejects.toThrow(
      "articles only"
    );
    const { post } = await createNewsPost(db, article);
    expect(post).toMatchObject({
      publisher,
      authorName: "Active character",
      authorId: String(active),
    });
    await expect(run(db, "article")).rejects.toThrow();
    expect(await db.collection("newsPosts").countDocuments({})).toBe(1);
    expect((await db.collection("characters").findOne({ _id: active }))?.actions).toBe(20);
  });

  it("lets a CEO appoint and remove a writer, preserving credit without further posting or editing rights", async () => {
    const { memory, db } = fixture();
    memory.seed("corporations", [seat]);
    const switchTo = (id: ObjectId) =>
      db.collection("users").updateOne({ _id: user }, { $set: { activeCharacterId: id } });
    await switchTo(inactive);
    await expect(createNewsPost(db, article)).rejects.toThrow("permission");
    await switchTo(active);
    await changeMediaWriter(db, article.userId, change);
    expect(await changeMediaWriter(db, article.userId, change)).toEqual([
      { ...publisher, writers: [{ id: String(inactive), name: "Inactive character" }] },
    ]);
    await switchTo(inactive);
    expect(await listMediaBylines(db, article.userId)).toEqual([{ ...publisher, writers: null }]);
    await expect(
      changeMediaWriter(db, article.userId, { ...change, action: "remove" })
    ).rejects.toThrow("CEO");
    const { post } = await createNewsPost(db, article);
    expect(post).toMatchObject({ publisher, authorId: String(inactive) });
    await switchTo(active);
    await changeMediaWriter(db, article.userId, { ...change, action: "remove" });
    await switchTo(inactive);
    expect(await listMediaBylines(db, article.userId)).toEqual([]);
    await expect(createNewsPost(db, article)).rejects.toThrow("permission");
    await expect(
      editNewsPost(db, { postId: post._id, userId: article.userId, content: "Updated" })
    ).rejects.toThrow("permission");
    expect(await loadNewsPostPublic(post._id)).toMatchObject({
      publisher,
      authorName: "Inactive character",
      content: article.content,
    });
  });

  it.each([
    { type: "manufacturing" },
    { ceoVacant: true },
    { ceoType: "npp" },
    { userId: new ObjectId() },
  ])("refuses an ineligible CEO %o", async (changes) => {
    const { memory, db } = fixture();
    memory.seed("corporations", [{ ...seat, ...changes }]);
    expect(await listMediaBylines(db, article.userId)).toEqual([]);
    await expect(createNewsPost(db, article)).rejects.toThrow("permission");
    await expect(changeMediaWriter(db, article.userId, change)).rejects.toThrow("CEO");
  });
});
