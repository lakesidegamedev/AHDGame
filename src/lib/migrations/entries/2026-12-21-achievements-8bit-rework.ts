import { ObjectId, type Db, type Document } from "mongodb";
import type { Migration } from "../types";
import { ACHIEVEMENT_SEED } from "@/lib/seeds/achievements";
import { invalidateDefinitionsCache, invalidateRarityCache } from "@/lib/achievements/cache";
import { isHeadOfGovernmentOfficeType } from "@/lib/character/headOfGovernmentKeys";
import { isPlusOrBetter, type PatreonTier } from "@/lib/db/types/patreon";
import { achievementsCollection } from "@/lib/db/repositories/achievements";
import { characterAchievementsCollection } from "@/lib/db/repositories/characterAchievements";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { retiredCharactersCollection } from "@/lib/db/repositories/retiredCharacters";
import { usersCollection } from "@/lib/db/repositories/users";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";
import { noConfidenceVotesCollection } from "@/lib/db/repositories/noConfidenceVotes";
import { officeHistoryArchiveCollection } from "@/lib/db/repositories/officeHistoryArchive";
import { billsCollection } from "@/lib/db/repositories/bills";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";
import { getCharacterGeneralsCollection } from "@/lib/db/collections/characterGenerals";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { normalizeEarnedAsName } from "@/lib/achievements/earnedAs";
import type { GameIteration } from "@/lib/db/types/gameState";

interface CandidateGrant {
  userId: ObjectId;
  slug: string;
  characterId?: ObjectId;
  characterName?: string;
}

const MARKET_TRADE_KINDS = ["market_buy", "market_sell", "limit_fill", "peer_fill"];

function iterationKey(iter?: GameIteration | null): string | null {
  if (!iter?.type || typeof iter.number !== "number") return null;
  return `${iter.type}:${iter.number}`;
}

async function ensurePartialUniqueIndex(db: Db): Promise<void> {
  const col = characterAchievementsCollection<Document>(db);
  const indexes = await col.indexes().catch(() => []);
  const legacyCharIdx = indexes.find(
    (idx) =>
      idx.name !== "_id_" &&
      idx.unique === true &&
      idx.key &&
      idx.key.characterId === 1 &&
      idx.key.achievementId === 1 &&
      !idx.partialFilterExpression
  );
  if (legacyCharIdx?.name) {
    await col.dropIndex(legacyCharIdx.name).catch(() => {});
  }
  await col
    .createIndex(
      { characterId: 1, achievementId: 1 },
      { unique: true, partialFilterExpression: { characterId: { $type: "objectId" } } }
    )
    .catch(() => {});
  await col.createIndex({ userId: 1, achievementId: 1 }).catch(() => {});
}

async function syncSeedDefinitions(db: Db): Promise<Map<string, ObjectId>> {
  const now = new Date();
  const col = achievementsCollection<Document>(db);
  for (const seed of ACHIEVEMENT_SEED) {
    const updateDoc: Record<string, unknown> = {
      $set: {
        name: seed.name,
        description: seed.description,
        icon: seed.icon,
        category: seed.category,
        triggerType: seed.triggerType,
        isHidden: seed.isHidden,
        order: seed.order,
        ...(seed.triggerConfig !== undefined ? { triggerConfig: seed.triggerConfig } : {}),
        updatedAt: now,
      },
      $setOnInsert: {
        _id: new ObjectId(),
        slug: seed.slug,
        createdAt: now,
      },
    };
    if (seed.triggerConfig === undefined) {
      updateDoc.$unset = { triggerConfig: "" };
    }
    await col.updateOne({ slug: seed.slug }, updateDoc, { upsert: true });
  }
  invalidateDefinitionsCache();
  const allDefs = await col.find({}, { projection: { _id: 1, slug: 1 } }).toArray();
  return new Map(
    allDefs
      .filter((d) => typeof d.slug === "string")
      .map((d) => [d.slug as string, d._id as ObjectId])
  );
}

export const migration: Migration = {
  id: "2026-12-21-achievements-8bit-rework",
  description:
    "Sync expanded 8-bit achievement definitions, switch unique index to partial, repair missing userId/names, and backfill retained history.",
  idempotent: true,
  async execute(db, ctx) {
    const [
      users,
      characters,
      retired,
      gameState,
      officeArchives,
      ratifiedCharters,
      corporations,
      coalitions,
      impeachments,
      voncVotes,
      generals,
      enactedBills,
      tradeRows,
      fundPositions,
      existingRows,
    ] = await Promise.all([
      usersCollection(db)
        .find({}, { projection: { _id: 1, patreonTier: 1 } })
        .toArray(),
      charactersCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              userId: 1,
              name: 1,
              currentOffice: 1,
              careerHistory: 1,
              funds: 1,
              createdAt: 1,
              statsAllocated: 1,
              onboarding: 1,
            },
          }
        )
        .toArray(),
      retiredCharactersCollection<Document>(db)
        .find(
          {},
          {
            projection: {
              userId: 1,
              characterId: 1,
              iteration: 1,
              snapshot: 1,
              recap: 1,
              retiredAt: 1,
            },
          }
        )
        .toArray(),
      gameStateCollection<{ _id: string; iteration?: GameIteration }>(db).findOne(
        { _id: "current" },
        { projection: { iteration: 1 } }
      ),
      officeHistoryArchiveCollection<Document>(db)
        .find({}, { projection: { userId: 1, characterId: 1, characterName: 1, officeType: 1 } })
        .toArray(),
      partyChartersCollection<Document>(db)
        .find({ status: "ratified" }, { projection: { foundersCharacterIds: 1 } })
        .toArray(),
      corporationsCollection<Document>(db)
        .find({}, { projection: { ceoId: 1, isPrivate: 1, createdBy: 1 } })
        .toArray(),
      coalitionsCollection<Document>(db)
        .find({}, { projection: { chairCharacterId: 1, createdBy: 1, members: 1 } })
        .toArray(),
      impeachmentsCollection<Document>(db)
        .find({}, { projection: { filedByCharacterId: 1, requestedByCharacterId: 1 } })
        .toArray(),
      noConfidenceVotesCollection<Document>(db)
        .find({}, { projection: { proposedByCharacterId: 1 } })
        .toArray(),
      getCharacterGeneralsCollection(db)
        .find({}, { projection: { characterId: 1, commissioned: 1 } })
        .toArray(),
      billsCollection<Document>(db)
        .find(
          { status: "signed", enactedAt: { $exists: true }, adminProposed: { $ne: true } },
          { projection: { sponsorId: 1 } }
        )
        .toArray(),
      shareTradeHistoryCollection<Document>(db)
        .find({ kind: { $in: MARKET_TRADE_KINDS } }, { projection: { from: 1, to: 1 } })
        .toArray(),
      indexFundPositionsCollection<Document>(db)
        .find({ units: { $gt: 0 } }, { projection: { holderId: 1, characterId: 1 } })
        .toArray(),
      characterAchievementsCollection<Document>(db)
        .find(
          {},
          { projection: { _id: 1, userId: 1, characterId: 1, characterName: 1, achievementId: 1 } }
        )
        .toArray(),
    ]);

    const charOwner = new Map<string, { userId: ObjectId; name?: string }>();
    const iterationsByUser = new Map<string, Set<string>>();

    const addIteration = (uid: ObjectId, iter?: GameIteration | null) => {
      const key = iterationKey(iter);
      if (!key) return;
      const set = iterationsByUser.get(uid.toString()) ?? new Set<string>();
      set.add(key);
      iterationsByUser.set(uid.toString(), set);
    };

    for (const c of characters) {
      if (!c.userId) continue;
      const name = normalizeEarnedAsName(c.name) ?? undefined;
      charOwner.set(c._id.toString(), { userId: c.userId, ...(name ? { name } : {}) });
      if (gameState?.iteration) addIteration(c.userId, gameState.iteration);
    }
    for (const r of retired) {
      const cid = r.characterId as ObjectId | undefined;
      const uid = r.userId as ObjectId | undefined;
      const name = normalizeEarnedAsName(r.snapshot?.name) ?? undefined;
      if (cid && uid && !charOwner.has(cid.toString())) {
        charOwner.set(cid.toString(), { userId: uid, ...(name ? { name } : {}) });
      }
      if (uid && r.iteration) addIteration(uid, r.iteration as GameIteration);
    }

    const rowRepairs: Array<{ id: ObjectId; userId?: ObjectId; characterName?: string }> = [];
    for (const row of existingRows) {
      const cid = row.characterId as ObjectId | undefined;
      if (!cid) continue;
      const resolved = charOwner.get(cid.toString());
      if (!resolved) continue;
      const needsUser = !row.userId;
      const needsName = !normalizeEarnedAsName(row.characterName) && resolved.name;
      if (needsUser || needsName) {
        rowRepairs.push({
          id: row._id as ObjectId,
          ...(needsUser ? { userId: resolved.userId } : {}),
          ...(needsName ? { characterName: resolved.name } : {}),
        });
      }
    }

    const grants: CandidateGrant[] = [];
    const seenGrant = new Set<string>();
    const addGrant = (
      userId: ObjectId | undefined | null,
      slug: string,
      characterId?: ObjectId,
      characterName?: string
    ) => {
      if (!userId) return;
      const key = `${userId.toString()}:${slug}`;
      if (seenGrant.has(key)) return;
      seenGrant.add(key);
      grants.push({
        userId,
        slug,
        ...(characterId ? { characterId } : {}),
        ...(characterName ? { characterName } : {}),
      });
    };

    const addForCharacterId = (cidRaw: unknown, slug: string) => {
      if (!cidRaw) return;
      const cidStr = cidRaw.toString();
      if (!ObjectId.isValid(cidStr)) return;
      const info = charOwner.get(cidStr);
      if (info) addGrant(info.userId, slug, new ObjectId(cidStr), info.name);
    };

    for (const u of users) {
      const tier = (u.patreonTier ?? null) as PatreonTier;
      if (isPlusOrBetter(tier)) addGrant(u._id, "patreon_supporter_plus");
      const userIters = iterationsByUser.get(u._id.toString());
      if (userIters) {
        if (userIters.has("Beta:2")) addGrant(u._id, "beta2_veteran");
        if (userIters.has("Iteration:1")) addGrant(u._id, "iteration4_founder");
        if (userIters.has("Iteration:2")) addGrant(u._id, "iteration2_veteran");
        if (userIters.has("Iteration:3")) addGrant(u._id, "iteration3_pioneer");
        if (userIters.size >= 2) addGrant(u._id, "multi_iteration_veteran");
      }
    }

    for (const c of characters) {
      if (!c.userId) continue;
      const name = normalizeEarnedAsName(c.name) ?? undefined;
      addGrant(c.userId, "taking_the_oath", c._id, name);
      if (c.statsAllocated) addGrant(c.userId, "built_different", c._id, name);
      if (c.onboarding?.rewardGrantedAt !== undefined) addGrant(c.userId, "onboarded", c._id, name);
      if (c.currentOffice?.type) {
        if (isHeadOfGovernmentOfficeType(c.currentOffice.type)) {
          addGrant(c.userId, "head_of_government", c._id, name);
        }
        if (c.currentOffice.type === "president") addGrant(c.userId, "president", c._id, name);
        if (c.currentOffice.type === "vicePresident")
          addGrant(c.userId, "vice_president", c._id, name);
      }
      const events = c.careerHistory ?? [];
      const wins = events.filter((e) => e.type === "elected").length;
      const losses = events.filter((e) => e.type === "lost_election").length;
      if (wins >= 3) addGrant(c.userId, "three_terms", c._id, name);
      if (wins >= 10) addGrant(c.userId, "ten_elections", c._id, name);
      if (losses >= 3) addGrant(c.userId, "perennial_candidate", c._id, name);
      for (const e of events) {
        if (e.office?.type && isHeadOfGovernmentOfficeType(e.office.type)) {
          addGrant(c.userId, "head_of_government", c._id, name);
        }
      }
    }

    for (const r of retired) {
      const uid = r.userId as ObjectId | undefined;
      const cid = r.characterId as ObjectId | undefined;
      const name = normalizeEarnedAsName(r.snapshot?.name) ?? undefined;
      if (!uid) continue;
      addGrant(uid, "taking_the_oath", cid, name);

      const events = (r.snapshot?.careerHistory ?? []) as Array<{
        type?: string;
        office?: { type?: string };
      }>;
      const wins = Math.max(
        events.filter((e) => e.type === "elected").length,
        Number(r.recap?.elections?.won ?? 0)
      );
      const losses = Math.max(
        events.filter((e) => e.type === "lost_election").length,
        Number(r.recap?.elections?.lost ?? 0)
      );
      if (wins >= 1 || Number(r.recap?.elections?.entered ?? 0) >= 1) {
        addGrant(uid, "first_candidate", cid, name);
      }
      if (wins >= 3) addGrant(uid, "three_terms", cid, name);
      if (wins >= 10) addGrant(uid, "ten_elections", cid, name);
      if (losses >= 3) addGrant(uid, "perennial_candidate", cid, name);
      if (
        r.snapshot?.currentOffice?.type &&
        isHeadOfGovernmentOfficeType(r.snapshot.currentOffice.type)
      ) {
        addGrant(uid, "head_of_government", cid, name);
      }
      for (const e of events) {
        if (e.office?.type && isHeadOfGovernmentOfficeType(e.office.type)) {
          addGrant(uid, "head_of_government", cid, name);
        }
        if (e.office?.type === "president") addGrant(uid, "president", cid, name);
        if (e.office?.type === "vicePresident") addGrant(uid, "vice_president", cid, name);
      }

      const byType = (r.recap?.actions?.byType ?? {}) as Record<string, number>;
      const totalActions = Number(r.recap?.actions?.total ?? 0);
      if ((byType.fundraise ?? 0) >= 1) addGrant(uid, "first_fundraise", cid, name);
      if ((byType.fundraise ?? 0) >= 10) addGrant(uid, "fundraiser", cid, name);
      if ((byType.fundraise ?? 0) >= 50) addGrant(uid, "big_fundraiser", cid, name);
      if ((byType.campaign ?? 0) >= 10) addGrant(uid, "campaigner", cid, name);
      if ((byType.campaign ?? 0) >= 50) addGrant(uid, "campaign_veteran", cid, name);
      if ((byType.buildDonorBase ?? 0) >= 5) addGrant(uid, "grassroots", cid, name);
      const polls = (byType.poll ?? 0) + (byType.pollLarge ?? 0);
      if (polls >= 5) addGrant(uid, "pollster", cid, name);
      if (polls >= 25) addGrant(uid, "poll_addict", cid, name);
      if ((byType.advertise ?? 0) >= 3) addGrant(uid, "advertiser", cid, name);
      if ((byType.advertise ?? 0) >= 15) addGrant(uid, "ad_blitz", cid, name);
      if ((byType.rest ?? 0) >= 1) addGrant(uid, "rested", cid, name);
      if (totalActions >= 100) addGrant(uid, "century_club", cid, name);
      if (totalActions >= 500) addGrant(uid, "action_legend", cid, name);

      const infCount =
        (byType.supportPlayer ?? 0) + (byType.attackPlayer ?? 0) + (byType.barnstorm ?? 0);
      if (infCount >= 5) addGrant(uid, "influencer", cid, name);
      if (infCount >= 25) addGrant(uid, "power_broker", cid, name);
      if ((byType.barnstorm ?? 0) >= 1) addGrant(uid, "barnstormer", cid, name);

      const sponsored = Number(r.recap?.bills?.sponsored ?? 0);
      const passed = Math.max(
        Number(r.recap?.bills?.passed ?? 0),
        Number(r.snapshot?.stats?.enactedBills ?? 0)
      );
      if (sponsored >= 1) addGrant(uid, "first_bill", cid, name);
      if (sponsored >= 10) addGrant(uid, "prolific_lawmaker", cid, name);
      if (passed >= 1) addGrant(uid, "lawmaker", cid, name);
      if (passed >= 5) addGrant(uid, "veteran_legislator", cid, name);
      if ((r.recap?.social?.posts ?? 0) >= 1) addGrant(uid, "first_post", cid, name);
      if ((r.recap?.social?.posts ?? 0) >= 10) addGrant(uid, "wire_regular", cid, name);
      if ((r.recap?.social?.subscribers ?? 0) >= 5) addGrant(uid, "popular", cid, name);
      if ((r.recap?.social?.subscribers ?? 0) >= 20) addGrant(uid, "celebrity", cid, name);
      if (r.recap?.corporation) addGrant(uid, "corner_office", cid, name);
    }

    for (const arch of officeArchives) {
      const uid = arch.userId as ObjectId | undefined;
      const cid = arch.characterId as ObjectId | undefined;
      const name =
        normalizeEarnedAsName(arch.characterName) ??
        (cid ? charOwner.get(cid.toString())?.name : undefined);
      const resolvedUid = uid ?? (cid ? charOwner.get(cid.toString())?.userId : undefined);
      if (!resolvedUid) continue;
      const ot = arch.officeType as string | undefined;
      if (ot && isHeadOfGovernmentOfficeType(ot))
        addGrant(resolvedUid, "head_of_government", cid, name);
      if (ot === "president") addGrant(resolvedUid, "president", cid, name);
      if (ot === "vicePresident") addGrant(resolvedUid, "vice_president", cid, name);
    }

    for (const charter of ratifiedCharters) {
      const founders = (charter.foundersCharacterIds ?? []) as ObjectId[];
      for (const fid of founders) addForCharacterId(fid, "party_founder");
    }
    for (const corp of corporations) {
      addForCharacterId(corp.ceoId, "corner_office");
      addForCharacterId(corp.createdBy ?? corp.ceoId, "corporate_founder");
      if (corp.isPrivate === false && corp.ceoId) addForCharacterId(corp.ceoId, "ipo_bell");
    }
    for (const co of coalitions) {
      if ((co.members?.length ?? 0) >= 2)
        addForCharacterId(co.chairCharacterId, "coalition_builder");
    }
    for (const imp of impeachments) {
      addForCharacterId(imp.requestedByCharacterId ?? imp.filedByCharacterId, "impeachment_filer");
    }
    for (const v of voncVotes) {
      addForCharacterId(v.proposedByCharacterId, "impeachment_filer");
    }
    for (const g of generals) {
      if (g.commissioned) addForCharacterId(g.characterId, "war_commander");
    }
    const enactedCounts = new Map<string, number>();
    for (const b of enactedBills) {
      const sid = b.sponsorId?.toString();
      if (sid) enactedCounts.set(sid, (enactedCounts.get(sid) ?? 0) + 1);
    }
    for (const [sid, count] of enactedCounts) {
      if (count >= 1) addForCharacterId(sid, "lawmaker");
      if (count >= 5) addForCharacterId(sid, "veteran_legislator");
    }
    for (const tr of tradeRows) {
      addForCharacterId(tr.from?.characterId, "market_debut");
      addForCharacterId(tr.to?.characterId, "market_debut");
    }
    for (const pos of fundPositions) {
      addForCharacterId(pos.holderId ?? pos.characterId, "fund_investor");
    }

    let insertedCount = 0;
    if (!ctx.dryRun) {
      await ensurePartialUniqueIndex(db);
      const slugToId = await syncSeedDefinitions(db);

      if (rowRepairs.length > 0) {
        await characterAchievementsCollection<Document>(db).bulkWrite(
          rowRepairs.map((r) => ({
            updateOne: {
              filter: { _id: r.id },
              update: {
                $set: {
                  ...(r.userId ? { userId: r.userId } : {}),
                  ...(r.characterName ? { characterName: r.characterName } : {}),
                },
              },
            },
          })),
          { ordered: false }
        );
      }

      const existingKeys = new Set(
        existingRows.map(
          (r) => `${r.userId?.toString() ?? ""}:${r.achievementId?.toString() ?? ""}`
        )
      );
      const now = new Date();
      const bulkOps = [];
      for (const g of grants) {
        const achievementId = slugToId.get(g.slug);
        if (!achievementId) continue;
        const pairKey = `${g.userId.toString()}:${achievementId.toString()}`;
        if (existingKeys.has(pairKey)) continue;
        existingKeys.add(pairKey);
        bulkOps.push({
          updateOne: {
            filter: { userId: g.userId, achievementId },
            update: {
              $setOnInsert: {
                _id: new ObjectId(),
                userId: g.userId,
                ...(g.characterId ? { characterId: g.characterId } : {}),
                achievementId,
                earnedAt: now,
                ...(g.characterName ? { characterName: g.characterName } : {}),
              },
            },
            upsert: true,
          },
        });
      }
      if (bulkOps.length > 0) {
        try {
          const res = await characterAchievementsCollection<Document>(db).bulkWrite(bulkOps, {
            ordered: false,
          });
          insertedCount = res.upsertedCount;
        } catch {
          // Ignore duplicate races on partial character index.
        }
      }
      invalidateRarityCache();
    }

    return {
      documentsScanned: characters.length + retired.length + existingRows.length,
      documentsUpdated: ctx.dryRun ? 0 : rowRepairs.length + insertedCount,
      notes: [
        `Repaired ${rowRepairs.length} existing award row(s); evaluated ${grants.length} historical grants (${ctx.dryRun ? "dry-run" : `${insertedCount} inserted`}).`,
      ],
    };
  },
};
