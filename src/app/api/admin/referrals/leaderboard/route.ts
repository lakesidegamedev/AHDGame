import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { ObjectId } from "mongodb";
import { ReferralAwardError } from "@/lib/contests/referralAward";
import { awardIterationReferralsNow } from "@/lib/contests/engine";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const TOP_N = 100;

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start-contest"),
  }),
  z.object({
    action: z.literal("reset-contest"),
  }),
  z.object({
    action: z.literal("award-and-restart"),
  }),
]);

export type ReferralLeaderRow = {
  userId: string;
  username: string;
  displayName: string;
  count: number;
};

type LeaderUserDoc = {
  _id: ObjectId;
  username: string;
  displayName: string;
  referralCount?: number;
  referralContestCount?: number;
};

function toLeaderRow(
  doc: LeaderUserDoc,
  field: "referralCount" | "referralContestCount"
): ReferralLeaderRow {
  return {
    userId: doc._id.toString(),
    username: doc.username,
    displayName: doc.displayName,
    count: doc[field] ?? 0,
  };
}

// GET /api/admin/referrals/leaderboard — All-time and rolling contest referral rankings
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { referralContestStartedAt: 1 } }
  );

  const contestStartedAt = config?.referralContestStartedAt ?? null;
  const contestMode = contestStartedAt instanceof Date && !Number.isNaN(contestStartedAt.getTime());

  const usersCol = usersCollection<LeaderUserDoc>(db);

  const [allTimeDocs, contestDocs] = (await Promise.all([
    usersCol
      .find({ referralCount: { $gt: 0 } })
      .project({ _id: 1, username: 1, displayName: 1, referralCount: 1 })
      .sort({ referralCount: -1, username: 1 })
      .limit(TOP_N)
      .toArray(),
    contestMode
      ? usersCol
          .find({ referralContestCount: { $gt: 0 } })
          .project({ _id: 1, username: 1, displayName: 1, referralContestCount: 1 })
          .sort({ referralContestCount: -1, username: 1 })
          .limit(TOP_N)
          .toArray()
      : Promise.resolve([] as LeaderUserDoc[]),
  ])) as [LeaderUserDoc[], LeaderUserDoc[]];

  const allTime: ReferralLeaderRow[] = allTimeDocs.map((u) => toLeaderRow(u, "referralCount"));
  const contest: ReferralLeaderRow[] = contestDocs.map((u) =>
    toLeaderRow(u, "referralContestCount")
  );

  return NextResponse.json({
    contestMode,
    contestStartedAt: contestStartedAt?.toISOString() ?? null,
    allTime,
    contest,
  });
});

// PATCH /api/admin/referrals/leaderboard — Start, reset, or award and restart the referral contest
// Auth: requireAdmin
// Errors: 400, 403
export const PATCH = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, patchSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const db = await getDb();
  const now = new Date();

  if (parsed.data.action === "award-and-restart") {
    let result;
    try {
      result = await awardIterationReferralsNow(db, auth.admin.username, now);
    } catch (err) {
      if (err instanceof ReferralAwardError) return errorResponse(400, err.message);
      throw err;
    }

    const names = result.winners
      .map(
        (w, i) =>
          `#${w.rank} ${result.usernames[i]} (${w.score})${w.alreadySupporter ? " already supporter" : ""}`
      )
      .join(", ");
    await createAdminLog({
      category: "system",
      action: "referral_contest_awarded",
      username: auth.admin.username,
      adminUsername: auth.admin.username,
      details: `Referral contest awarded: ${names || "no qualifying referrers"}. Supporter until the next award; ${result.revoked} earlier contest grant(s) ended. Contest restarted.`,
    });

    return NextResponse.json({
      success: true,
      contestMode: true,
      contestStartedAt: result.restartedAt.toISOString(),
      winners: result.winners.map((w, i) => ({
        rank: w.rank,
        name: result.usernames[i],
        count: w.score,
        alreadySupporter: w.alreadySupporter === true,
      })),
    });
  }

  if (parsed.data.action === "start-contest") {
    await Promise.all([
      gameConfigCollection(db).updateOne(
        { _id: "default" },
        { $set: { referralContestStartedAt: now } },
        { upsert: true }
      ),
      usersCollection<Document>(db).updateMany({}, { $set: { referralContestCount: 0 } }),
    ]);

    await createAdminLog({
      category: "system",
      action: "referral_contest_started",
      username: auth.admin.username,
      adminUsername: auth.admin.username,
      details: `Referral contest window started at ${now.toISOString()}. Rolling counts reset to zero.`,
    });

    return NextResponse.json({
      success: true,
      contestMode: true,
      contestStartedAt: now.toISOString(),
    });
  }

  await Promise.all([
    gameConfigCollection(db).updateOne(
      { _id: "default" },
      { $unset: { referralContestStartedAt: "" } },
      { upsert: true }
    ),
    usersCollection<Document>(db).updateMany({}, { $set: { referralContestCount: 0 } }),
  ]);

  await createAdminLog({
    category: "system",
    action: "referral_contest_reset",
    username: auth.admin.username,
    adminUsername: auth.admin.username,
    details: "Referral contest ended — contest window cleared and rolling counts reset to zero.",
  });

  return NextResponse.json({
    success: true,
    contestMode: false,
    contestStartedAt: null,
  });
});
