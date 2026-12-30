import { ObjectId, type Db } from "mongodb";
import type { User } from "@/lib/db/types/user";
import {
  cleanupShareMarketActivityForCharacters,
  cleanupShareMarketActivityForCorporations,
} from "@/lib/corporations/cleanupShareMarketActivity";
import { releaseCharacterHeldSharesToFloat } from "@/lib/corporations/releaseCharacterHeldSharesToFloat";
import { releaseCorporationHeldSharesToFloat } from "@/lib/corporations/releaseHeldSharesToFloat";
import { closeCeoTenure } from "@/lib/corporations/ceoHistory";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";

const BANNED_SHARE_RELEASE_GRACE_MS = 48 * 60 * 60 * 1000;

export interface ProcessExpiredBannedShareholdersOptions {
  now: Date;
  currentTurn: number;
  forexEnabled: boolean;
}

export interface ProcessExpiredBannedShareholdersResult {
  usersProcessed: number;
  charactersProcessed: number;
  sharesReleasedToFloat: number;
  characterSharePositionsReleased: number;
  corporationSharePositionsReleased: number;
  ceoCorpsVacated: number;
  pendingCeoOffersCleared: number;
  ordersCancelled: number;
  listingsCancelled: number;
  offersCancelled: number;
}

export async function processExpiredBannedShareholders(
  db: Db,
  options: ProcessExpiredBannedShareholdersOptions
): Promise<ProcessExpiredBannedShareholdersResult> {
  const { now, currentTurn, forexEnabled } = options;
  const cutoff = new Date(now.getTime() - BANNED_SHARE_RELEASE_GRACE_MS);

  const expiredBannedUsers = await usersCollection(db)
    .find(
      {
        isBanned: true,
        bannedAt: { $type: "date", $lte: cutoff },
        bannedShareReleaseProcessedAt: { $exists: false },
      },
      { projection: { _id: 1, bannedShareReleaseCorporationIds: 1 } }
    )
    .toArray();

  if (expiredBannedUsers.length === 0) {
    return {
      usersProcessed: 0,
      charactersProcessed: 0,
      sharesReleasedToFloat: 0,
      characterSharePositionsReleased: 0,
      corporationSharePositionsReleased: 0,
      ceoCorpsVacated: 0,
      pendingCeoOffersCleared: 0,
      ordersCancelled: 0,
      listingsCancelled: 0,
      offersCancelled: 0,
    };
  }

  const userIds = expiredBannedUsers.map((user) => user._id);
  const characters = await charactersCollection(db)
    .find({ userId: { $in: userIds } }, { projection: { _id: 1, userId: 1 } })
    .toArray();

  const charIdsByUser = new Map<string, ObjectId[]>();
  for (const userId of userIds) {
    charIdsByUser.set(userId.toString(), []);
  }
  for (const character of characters) {
    const key = character.userId.toString();
    const existing = charIdsByUser.get(key) ?? [];
    existing.push(character._id);
    charIdsByUser.set(key, existing);
  }

  let charactersProcessed = 0;
  let sharesReleasedToFloat = 0;
  let characterSharePositionsReleased = 0;
  let corporationSharePositionsReleased = 0;
  let ceoCorpsVacated = 0;
  let pendingCeoOffersCleared = 0;
  let ordersCancelled = 0;
  let listingsCancelled = 0;
  let offersCancelled = 0;

  const allCharIds = characters.map((c) => c._id);
  const allCeoCorps = allCharIds.length
    ? await corporationsCollection(db)
        .find({ ceoId: { $in: allCharIds } }, { projection: { _id: 1, ceoId: 1 } })
        .toArray()
    : [];
  const ceoCorpsByCharId = new Map<string, typeof allCeoCorps>();
  for (const corp of allCeoCorps) {
    if (!corp.ceoId) continue;
    const key = corp.ceoId.toString();
    const list = ceoCorpsByCharId.get(key) ?? [];
    list.push(corp);
    ceoCorpsByCharId.set(key, list);
  }
  const processedUserIds: ObjectId[] = [];
  const vacateAllCharIds: ObjectId[] = [];
  const vacatedCeoCorps: typeof allCeoCorps = [];

  for (const user of expiredBannedUsers) {
    const characterIds = charIdsByUser.get(user._id.toString()) ?? [];
    charactersProcessed += characterIds.length;

    const seenCorpIds = new Set<string>();
    const ceoCorps: typeof allCeoCorps = [];
    for (const cid of characterIds) {
      for (const corp of ceoCorpsByCharId.get(cid.toString()) ?? []) {
        const corpKey = corp._id.toString();
        if (!seenCorpIds.has(corpKey)) {
          seenCorpIds.add(corpKey);
          ceoCorps.push(corp);
        }
      }
    }
    const ceoCorpIds = [
      ...new Set(
        [
          ...ceoCorps.map((corp) => corp._id.toString()),
          ...((user.bannedShareReleaseCorporationIds ?? []).map((id) => id.toString()) ?? []),
        ].filter(Boolean)
      ),
    ].map((id) => new ObjectId(id));

    const characterMarketCleanup = await cleanupShareMarketActivityForCharacters(
      db,
      characterIds,
      now,
      forexEnabled
    );
    ordersCancelled += characterMarketCleanup.ordersCancelled;
    listingsCancelled += characterMarketCleanup.listingsCancelled;
    offersCancelled += characterMarketCleanup.offersCancelled;

    const corporationMarketCleanup = await cleanupShareMarketActivityForCorporations(
      db,
      ceoCorpIds,
      now,
      forexEnabled
    );
    ordersCancelled += corporationMarketCleanup.ordersCancelled;
    listingsCancelled += corporationMarketCleanup.listingsCancelled;
    offersCancelled += corporationMarketCleanup.offersCancelled;

    const releasedCharacterHoldings = await releaseCharacterHeldSharesToFloat(
      db,
      characterIds,
      now
    );
    sharesReleasedToFloat += releasedCharacterHoldings.sharesReleased;
    characterSharePositionsReleased += releasedCharacterHoldings.positionsReleased;

    for (const corporationId of ceoCorpIds) {
      const releasedCorpHoldings = await releaseCorporationHeldSharesToFloat(
        db,
        corporationId,
        now
      );
      sharesReleasedToFloat += releasedCorpHoldings.sharesReleased;
      corporationSharePositionsReleased += releasedCorpHoldings.corpsShareholderCleared;
    }

    if (characterIds.length > 0) {
      vacateAllCharIds.push(...characterIds);
      vacatedCeoCorps.push(...ceoCorps);
    }

    processedUserIds.push(user._id);
  }

  if (vacateAllCharIds.length > 0) {
    const ceoVacateRes = await corporationsCollection(db).updateMany(
      { ceoId: { $in: vacateAllCharIds }, ceoVacant: { $ne: true } },
      {
        $set: {
          ceoVacant: true,
          ceoVacantSinceTurn: currentTurn,
          updatedAt: now,
        },
        $unset: { ceoId: "", userId: "" },
      }
    );
    ceoCorpsVacated += ceoVacateRes.modifiedCount ?? 0;

    for (const corp of vacatedCeoCorps) {
      if (corp.ceoId) {
        await closeCeoTenure(db, corp._id, { holderId: corp.ceoId, turn: currentTurn });
      }
    }

    const pendingRes = await corporationsCollection(db).updateMany(
      { pendingCeoCharacterId: { $in: vacateAllCharIds } },
      { $unset: { pendingCeoCharacterId: "" }, $set: { updatedAt: now } }
    );
    pendingCeoOffersCleared += pendingRes.modifiedCount ?? 0;
  }

  if (processedUserIds.length > 0) {
    await usersCollection(db).updateMany(
      { _id: { $in: processedUserIds }, isBanned: true },
      {
        $set: { bannedShareReleaseProcessedAt: now, updatedAt: now },
        $unset: { bannedShareReleaseCorporationIds: "" },
      }
    );
  }

  return {
    usersProcessed: expiredBannedUsers.length,
    charactersProcessed,
    sharesReleasedToFloat,
    characterSharePositionsReleased,
    corporationSharePositionsReleased,
    ceoCorpsVacated,
    pendingCeoOffersCleared,
    ordersCancelled,
    listingsCancelled,
    offersCancelled,
  };
}
