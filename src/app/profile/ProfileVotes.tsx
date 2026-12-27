import type { ObjectId } from "mongodb";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { INBOX_ACTIONS_PATH } from "@/lib/inbox/limits";
import { getDb } from "@/lib/mongodb";
import { profileVoteCount } from "@/lib/notifications/loadPageAlerts";

export async function ProfileVotes({
  userId,
  characterId,
}: {
  userId: ObjectId;
  characterId: ObjectId;
}) {
  const count = await profileVoteCount(await getDb(), userId, characterId).catch(() => 0);
  if (!count) return null;
  const t = await getTranslations("nav.pageAlerts");
  return (
    <Link
      href={INBOX_ACTIONS_PATH}
      prefetch={false}
      className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-card-border bg-card px-4 py-3 text-body font-semibold text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary"
    >
      <span className="tabular-nums">{t("pendingVotes", { count })}</span>
      <span aria-hidden="true">→</span>
    </Link>
  );
}
