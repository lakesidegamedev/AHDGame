import { resolvePartyByline } from "@/lib/news/partyBylines";
import { activeNewsCharacter } from "@/lib/news/activeNewsCharacter";
import { resolveMediaByline } from "@/lib/news/mediaBylines";
import { emitTxStrict } from "@/lib/financialTxLog/emit";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { ApiError, badRequest, forbidden, notFound } from "@/lib/api/errors";
import { createNotification } from "@/lib/notifications";
import {
  sendNewsEvent,
  editNewsEvent,
  DISCORD_COLORS,
  type DiscordEmbed,
} from "@/lib/discordWebhooks";
import { getSiteUrl } from "@/lib/siteMetadata";
import { containsSlurInTextOrTranslation } from "@/lib/translation/moderateNonEnglish";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getHomeCurrency, getPersonalBalance } from "@/lib/currency/characterFunds";
import { isTrustedNewsImageUrl } from "@/lib/news/trustedImageUrl";
import { ObjectId, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { NewsFeedType, NewsPost, NewsReaction } from "@/lib/db/types/newsPost";
import type { NewsPostView, NewsReplyView } from "@/lib/news/dto/newsView";
import { serializeNewsPost, serializeNewsReply } from "@/lib/news/dto/newsView";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { usersCollection } from "@/lib/db/repositories/users";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import type { Document } from "mongodb";
import { newsReactionsCollection } from "@/lib/db/repositories/newsReactions";
import { userSubscriptionsCollection } from "@/lib/db/repositories/userSubscriptions";
import { invalidateNewsFeedCache } from "@/lib/news/queries/newsQueries";
import { logger } from "@/lib/observability/logger";

interface CreateNewsPostInput {
  userId: string;
  title?: string;
  content: string;
  feedType: NewsFeedType;
  publisherId?: string;
  partyPublisherId?: string;
  imageUrl?: string;
}

interface EditNewsPostInput {
  userId: string;
  postId: string;
  title?: string;
  content: string;
  imageUrl?: string;
}

interface CreateNewsReplyInput {
  userId: string;
  postId: string;
  content: string;
}

interface ReactToNewsPostInput {
  userId: string;
  postId: string;
  reaction: "agree" | "disagree";
}

export async function createNewsPost(
  db: Db,
  input: CreateNewsPostInput
): Promise<{ post: NewsPostView }> {
  const submittedAt = new Date();
  return withSessionDb(db, async (db) => {
    const refused = await fenceEconomicTurn(db);
    if (refused) throw new ApiError(refused.status, refused.error);
    return createNewsPostInTransaction(db, input, submittedAt);
  });
}

async function createNewsPostInTransaction(
  db: Db,
  {
    userId,
    title,
    content,
    feedType,
    publisherId,
    partyPublisherId,
    imageUrl: imageUrlRaw,
  }: CreateNewsPostInput,
  submittedAt: Date
): Promise<{ post: NewsPostView }> {
  const character = await activeNewsCharacter(db, userId);
  if (!character) {
    throw forbidden("Character required to post");
  }

  if (publisherId && partyPublisherId) throw badRequest("Choose a single publisher.");
  if (publisherId && feedType !== "article")
    throw badRequest("Company bylines are for articles only.");
  if (partyPublisherId && feedType !== "article")
    throw badRequest("Party bylines are for articles only.");
  const publisher = partyPublisherId
    ? await resolvePartyByline(db, character, partyPublisherId)
    : publisherId
      ? await resolveMediaByline(db, character, publisherId)
      : undefined;

  const forexEnabled = await isForexEnabled();
  const homeCurrency = getHomeCurrency(character, await getGameStatePresetOrDefault(db));

  if (imageUrlRaw !== undefined && imageUrlRaw !== "" && !isTrustedNewsImageUrl(imageUrlRaw)) {
    throw badRequest("Invalid or untrusted image URL. Upload an image using the post composer.");
  }
  const imageUrl = imageUrlRaw && imageUrlRaw.length > 0 ? imageUrlRaw : undefined;

  const textToCheck = [title, content].filter(Boolean).join(" ");
  if (await containsSlurInTextOrTranslation(db, textToCheck)) {
    throw badRequest("Your post contains prohibited language and cannot be submitted.");
  }

  const actionCostAd = 5;
  const personalCashAd = 100_000;
  const cooldownMs = feedType === "advertisement" ? 30 * 60 * 1000 : 6 * 60 * 60 * 1000;

  if (feedType === "advertisement") {
    if (character.actions < actionCostAd) {
      throw badRequest(`You need at least ${actionCostAd} actions to place a sponsored post.`);
    }
    const personal = getPersonalBalance(character, homeCurrency, forexEnabled);
    if (personal < personalCashAd) {
      throw badRequest(
        `You need at least ${personalCashAd.toLocaleString()} ${homeCurrency} personal cash to place a sponsored post. Available: ${personal.toLocaleString()} ${homeCurrency}.`
      );
    }
  }

  const locked = await charactersCollection(db).updateOne(
    { _id: character._id },
    { $inc: { newsPublicationRevision: 1 } }
  );
  if (locked.matchedCount !== 1) throw forbidden("Character required to post");

  const lastSameKind = await newsPostsCollection(db).findOne(
    {
      authorId: character._id,
      parentId: { $exists: false },
      isSystem: { $ne: true },
      ...(feedType === "advertisement"
        ? { feedType: "advertisement" }
        : { $or: [{ feedType: "article" }, { feedType: { $exists: false } }] }),
    },
    { sort: { createdAt: -1 } }
  );
  if (lastSameKind) {
    const elapsed = submittedAt.getTime() - lastSameKind.createdAt.getTime();
    if (elapsed < cooldownMs) {
      const remainingMs = cooldownMs - elapsed;
      const remainingMinutes = Math.ceil(remainingMs / 60000);
      const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
      if (feedType === "article" && remainingHours >= 2) {
        throw new ApiError(
          429,
          `You can post free news again in about ${remainingHours} hour${remainingHours !== 1 ? "s" : ""}.`
        );
      }
      throw new ApiError(
        429,
        `You can post again in ${remainingMinutes} minute${remainingMinutes !== 1 ? "s" : ""}.`
      );
    }
  }

  const now = submittedAt;
  const post: Omit<NewsPost, "_id"> = {
    authorId: character._id,
    authorName: character.name,
    ...(publisher ? { publisher } : {}),
    authorAvatarUrl: character.avatarUrl,
    authorParty: character.party,
    feedType,
    ...(title ? { title } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    content,
    reactions: { agree: 0, disagree: 0 },
    replyCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  if (feedType === "advertisement") {
    const balanceField = forexEnabled ? `currencyBalances.personal.${homeCurrency}` : "cashOnHand";
    const spendResult = await charactersCollection(db).updateOne(
      {
        _id: character._id,
        actions: { $gte: actionCostAd },
        [balanceField]: { $gte: personalCashAd },
      },
      {
        $inc: {
          actions: -actionCostAd,
          [balanceField]: -personalCashAd,
        },
        $set: { updatedAt: now },
      }
    );
    if (spendResult.modifiedCount === 0) {
      throw new ApiError(
        409,
        "Your available actions or personal funds changed. Please try again."
      );
    }
  }

  const result = await newsPostsCollection<Document>(db).insertOne(post);
  if (feedType === "advertisement") {
    const turn =
      (
        await gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { currentTurn: 1 } }
        )
      )?.currentTurn ?? 0;
    await emitTxStrict(db, {
      type: "sponsored_post_payment",
      subjectType: "character",
      subjectId: character._id,
      subjectName: character.name,
      amount: -personalCashAd,
      currencyCode: homeCurrency,
      turn,
      createdAt: now,
      counterpartyType: "system",
      counterpartyName: "Sponsored news placement",
      meta: {
        wallet: "personal",
        newsPostId: result.insertedId.toHexString(),
        actionsSpent: actionCostAd,
      },
    });
  }
  return finishNewsPost(db, userId, character, post, result.insertedId, now);
}

export async function editNewsPost(
  db: Db,
  { userId, postId, title, content, imageUrl: imageUrlRaw }: EditNewsPostInput
): Promise<{ post: NewsPostView }> {
  if (!ObjectId.isValid(postId)) {
    throw badRequest("Invalid post ID");
  }

  const character = await activeNewsCharacter(db, userId);
  if (!character) {
    throw forbidden("Character required to edit a post");
  }

  const postOid = new ObjectId(postId);
  const post = await newsPostsCollection(db).findOne({ _id: postOid });
  if (!post) {
    throw notFound("Post not found");
  }
  if (post.isSystem) {
    throw forbidden("System posts cannot be edited.");
  }
  if (post.parentId) {
    throw forbidden("Replies cannot be edited.");
  }
  if (!post.authorId.equals(character._id)) {
    throw forbidden("You can only edit your own posts.");
  }

  if (imageUrlRaw !== undefined && imageUrlRaw !== "" && !isTrustedNewsImageUrl(imageUrlRaw)) {
    throw badRequest("Invalid or untrusted image URL. Upload an image using the post composer.");
  }
  const imageUrl = imageUrlRaw && imageUrlRaw.length > 0 ? imageUrlRaw : undefined;

  const textToCheck = [title, content].filter(Boolean).join(" ");
  if (await containsSlurInTextOrTranslation(db, textToCheck)) {
    throw badRequest("Your post contains prohibited language and cannot be submitted.");
  }

  const nextTitle = title && title.length > 0 ? title : undefined;
  const now = new Date();

  const set: Record<string, unknown> = { content, updatedAt: now, editedAt: now };
  const unset: Record<string, ""> = {};
  if (nextTitle) {
    set.title = nextTitle;
  } else {
    unset.title = "";
  }
  if (imageUrl) {
    set.imageUrl = imageUrl;
  } else {
    unset.imageUrl = "";
  }

  const update: Record<string, unknown> = { $set: set };
  if (Object.keys(unset).length > 0) {
    update.$unset = unset;
  }
  const publisher = post.publisher;
  if (publisher?.kind === "party") {
    await withSessionDb(db, async (db) => {
      await resolvePartyByline(db, character, publisher.id);
      await newsPostsCollection(db).updateOne({ _id: postOid }, update);
    });
  } else {
    if (publisher) await resolveMediaByline(db, character, publisher.id);
    await newsPostsCollection(db).updateOne({ _id: postOid }, update);
  }

  // Rebuild the view the same way finishNewsPost does — reuse the border fetch.
  const updatedPost: NewsPost = { ...post, content, editedAt: now, updatedAt: now };
  if (nextTitle) {
    updatedPost.title = nextTitle;
  } else {
    delete updatedPost.title;
  }
  if (imageUrl) {
    updatedPost.imageUrl = imageUrl;
  } else {
    delete updatedPost.imageUrl;
  }

  const postBorderMap = await fetchBordersByUserIds(db, [new ObjectId(userId)]);
  const postBorder = postBorderMap.get(userId);
  invalidateNewsFeedCache(unboundDb(db));

  if (post.discordMessageId) {
    void updateNewsDiscordWebhook(
      unboundDb(db),
      character,
      updatedPost,
      postOid,
      post.discordMessageId,
      post.createdAt
    );
  }

  return {
    post: serializeNewsPost(
      updatedPost,
      {
        authorSequentialId: character.sequentialId ?? null,
        authorBorderKey: postBorder?.borderKey ?? null,
        authorTintColor: postBorder?.tintColor ?? null,
      },
      null,
      nextTitle ?? null,
      content
    ),
  };
}

export async function createNewsReply(
  db: Db,
  { userId, postId, content }: CreateNewsReplyInput
): Promise<{ reply: NewsReplyView }> {
  if (!ObjectId.isValid(postId)) {
    throw badRequest("Invalid post ID");
  }
  if (await containsSlurInTextOrTranslation(db, content)) {
    throw badRequest("Your reply contains prohibited language and cannot be submitted.");
  }

  const postOid = new ObjectId(postId);
  const parentPost = await newsPostsCollection(db).findOne({ _id: postOid });
  if (!parentPost) {
    throw notFound("Post not found");
  }

  const character = await activeNewsCharacter(db, userId);
  if (!character) {
    throw forbidden("Character required to reply");
  }

  const now = new Date();
  const reply: Omit<NewsPost, "_id"> = {
    stateId: parentPost.stateId,
    parentId: postOid,
    authorId: character._id,
    authorName: character.name,
    authorAvatarUrl: character.avatarUrl,
    authorParty: character.party,
    content,
    reactions: { agree: 0, disagree: 0 },
    replyCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  const result = await newsPostsCollection<Document>(db).insertOne(reply);
  await newsPostsCollection<Document>(db).updateOne({ _id: postOid }, { $inc: { replyCount: 1 } });

  try {
    const { checkNewsReplyAchievements } = await import("@/lib/achievements/triggers");
    await checkNewsReplyAchievements(new ObjectId(userId), character._id);
  } catch (error) {
    logger.error("news", "Achievement check failed", error);
  }

  const replyBorders = await fetchBordersByUserIds(db, [new ObjectId(userId)]);
  const replyBorder = replyBorders.get(userId);

  return {
    reply: serializeNewsReply(
      { ...reply, _id: result.insertedId },
      replyBorder?.borderKey ?? null,
      replyBorder?.tintColor ?? null
    ),
  };
}

export async function reactToNewsPost(
  db: Db,
  { userId, postId, reaction }: ReactToNewsPostInput
): Promise<{ reactions: NewsPost["reactions"]; userReaction: "agree" | "disagree" | null }> {
  if (!ObjectId.isValid(postId)) {
    throw badRequest("Invalid post ID");
  }

  const postOid = new ObjectId(postId);
  const userOid = new ObjectId(userId);
  const post = await newsPostsCollection(db).findOne({ _id: postOid });
  if (!post) {
    throw notFound("Post not found");
  }

  const existing = await newsReactionsCollection(db).findOne({ postId: postOid, userId: userOid });

  let agreeChange = 0;
  let disagreeChange = 0;
  let userReaction: "agree" | "disagree" | null = null;

  if (existing) {
    if (existing.reaction === reaction) {
      await newsReactionsCollection<Document>(db).deleteOne({ _id: existing._id });
      if (reaction === "agree") {
        agreeChange = -1;
      } else {
        disagreeChange = -1;
      }
      userReaction = null;
    } else {
      await newsReactionsCollection<Document>(db).updateOne(
        { _id: existing._id },
        { $set: { reaction } }
      );
      if (reaction === "agree") {
        agreeChange = 1;
        disagreeChange = -1;
      } else {
        agreeChange = -1;
        disagreeChange = 1;
      }
      userReaction = reaction;
    }
  } else {
    const newReaction: Omit<NewsReaction, "_id"> = {
      postId: postOid,
      userId: userOid,
      reaction,
      createdAt: new Date(),
    };
    await newsReactionsCollection<Document>(db).insertOne(newReaction);
    if (reaction === "agree") {
      agreeChange = 1;
    } else {
      disagreeChange = 1;
    }
    userReaction = reaction;
  }

  const update: Record<string, number> = {};
  if (agreeChange !== 0) {
    update["reactions.agree"] = agreeChange;
  }
  if (disagreeChange !== 0) {
    update["reactions.disagree"] = disagreeChange;
  }
  await newsPostsCollection<Document>(db).updateOne({ _id: postOid }, { $inc: update });

  const updatedPost = await newsPostsCollection(db).findOne({ _id: postOid });
  invalidateNewsFeedCache(unboundDb(db));
  return {
    reactions: updatedPost?.reactions ?? { agree: 0, disagree: 0 },
    userReaction,
  };
}

async function finishNewsPost(
  db: Db,
  userId: string,
  character: Character,
  post: Omit<NewsPost, "_id">,
  resultId: ObjectId,
  now: Date
): Promise<{ post: NewsPostView }> {
  await afterCommit(db, async () => {
    const externalDb = unboundDb(db);
    try {
      const { checkNewsPostAchievements } = await import("@/lib/achievements/triggers");
      await checkNewsPostAchievements(new ObjectId(userId), character._id);
    } catch (error) {
      logger.error("news", "Achievement check failed", error);
    }
    void autoReactFromDiscordLinkedUser(externalDb, userId, resultId, now);
    void sendNewsDiscordWebhook(externalDb, character, post, resultId, now);
    void notifySubscribers(externalDb, character, post.content, resultId);
  });

  const postBorderMap = await fetchBordersByUserIds(db, [new ObjectId(userId)]);
  const postBorder = postBorderMap.get(userId);
  invalidateNewsFeedCache(unboundDb(db));

  return {
    post: serializeNewsPost(
      { ...post, _id: resultId },
      {
        authorSequentialId: character.sequentialId ?? null,
        authorBorderKey: postBorder?.borderKey ?? null,
        authorTintColor: postBorder?.tintColor ?? null,
      },
      null,
      post.title ?? null,
      post.content
    ),
  };
}

async function autoReactFromDiscordLinkedUser(
  db: Db,
  userId: string,
  postId: ObjectId,
  now: Date
): Promise<void> {
  try {
    const userDoc = await usersCollection(db).findOne(
      { _id: new ObjectId(userId) },
      { projection: { discordId: 1 } }
    );
    if (!userDoc?.discordId) {
      return;
    }

    const reactingUserId = new ObjectId(userId);
    const alreadyReacted = await newsReactionsCollection(db).findOne({
      postId,
      userId: reactingUserId,
    });
    if (alreadyReacted) {
      return;
    }

    await newsReactionsCollection(db).insertOne({
      postId,
      userId: reactingUserId,
      reaction: "agree",
      createdAt: now,
    } as NewsReaction);
    await newsPostsCollection(db).updateOne({ _id: postId }, { $inc: { "reactions.agree": 1 } });
  } catch {
    // non-fatal
  }
}

async function buildNewsPostDiscordEmbed(
  db: Db,
  character: Character,
  post: Omit<NewsPost, "_id">,
  resultId: ObjectId,
  timestamp: Date
): Promise<DiscordEmbed> {
  let partyName: string | undefined;
  const partyId = character.party ? parseInt(String(character.party), 10) : Number.NaN;
  if (!Number.isNaN(partyId)) {
    const partyDoc = await politicalPartiesCollection(db).findOne(
      { sequentialId: partyId, countryId: character.countryId } as Record<string, unknown>,
      { projection: { name: 1 } }
    );
    partyName = partyDoc?.name ?? String(character.party);
  }

  const publicBase = getSiteUrl().replace(/\/$/, "");
  const avatarUrl = toAbsoluteUrl(
    publicBase,
    character.avatarUrl
      ? character.avatarUrl.startsWith("http")
        ? character.avatarUrl
        : character.avatarUrl.startsWith("/")
          ? character.avatarUrl
          : `/${character.avatarUrl}`
      : undefined
  );
  const hero = toAbsoluteUrl(
    publicBase,
    post.imageUrl != null
      ? post.imageUrl.startsWith("http")
        ? post.imageUrl
        : post.imageUrl.startsWith("/")
          ? post.imageUrl
          : `/${post.imageUrl}`
      : undefined
  );
  const permalink = `${publicBase}/news/post/${resultId.toString()}`;
  const isAd = post.feedType === "advertisement";

  const embed: DiscordEmbed = {
    author: {
      name: `${post.publisher ? post.publisher.name + " by " : ""}${character.name}${partyName ? ` (${partyName})` : ""}`,
      ...(avatarUrl ? { icon_url: avatarUrl } : {}),
    },
    title: isAd ? (post.title ?? "Sponsored Post") : (post.title ?? "New News Post!"),
    url: permalink,
    description: post.content.length > 300 ? `${post.content.slice(0, 300)}…` : post.content,
    color: isAd ? DISCORD_COLORS.electionOpen : DISCORD_COLORS.newsPost,
    footer: { text: isAd ? "A House Divided — Sponsored" : "A House Divided — News Feed" },
    timestamp: timestamp.toISOString(),
  };

  if (hero && discordCanFetch(hero)) {
    embed.image = { url: hero };
  } else if (avatarUrl && discordCanFetch(avatarUrl)) {
    embed.thumbnail = { url: avatarUrl };
  }

  return embed;
}

async function sendNewsDiscordWebhook(
  db: Db,
  character: Character,
  post: Omit<NewsPost, "_id">,
  resultId: ObjectId,
  now: Date
): Promise<void> {
  try {
    const embed = await buildNewsPostDiscordEmbed(db, character, post, resultId, now);
    const discordMsgId = await sendNewsEvent(embed);
    if (discordMsgId) {
      await newsPostsCollection<Document>(db).updateOne(
        { _id: resultId },
        { $set: { discordMessageId: discordMsgId } }
      );
    }
  } catch {
    // non-fatal
  }
}

async function updateNewsDiscordWebhook(
  db: Db,
  character: Character,
  post: Omit<NewsPost, "_id">,
  postId: ObjectId,
  messageId: string,
  createdAt: Date
): Promise<void> {
  try {
    const embed = await buildNewsPostDiscordEmbed(db, character, post, postId, createdAt);
    await editNewsEvent(messageId, embed);
  } catch {
    // non-fatal
  }
}

async function notifySubscribers(
  db: Db,
  character: Character,
  content: string,
  postId: ObjectId
): Promise<void> {
  try {
    const subscriptions = await userSubscriptionsCollection(db)
      .find({ subscribedToCharacterId: character._id })
      .toArray();
    if (subscriptions.length === 0) {
      return;
    }

    const preview = content.length > 80 ? `${content.slice(0, 80)}…` : content;
    await Promise.all(
      subscriptions.map((subscription) =>
        createNotification({
          userId: subscription.subscriberUserId,
          type: "new_post",
          title: `${character.name} posted an update`,
          message: preview,
          metadata: {
            authorCharacterId: character._id.toString(),
            authorName: character.name,
            postId: postId.toString(),
          },
        })
      )
    );
  } catch (error) {
    logger.error("news POST", "Failed to notify subscribers", error);
  }
}

function toAbsoluteUrl(publicBase: string, href: string | undefined): string | undefined {
  if (!href) {
    return undefined;
  }
  if (href.startsWith("http://") || href.startsWith("https://")) {
    return href;
  }
  return `${publicBase}${href.startsWith("/") ? "" : "/"}${href}`;
}

function discordCanFetch(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      return false;
    }
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
