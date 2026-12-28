import type { Db } from "mongodb";
import type { Referendum } from "@/lib/db/types/referendum";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import {
  DEFAULT_EXIT_TERMS,
  automatedExitReply,
  type ExitSide,
} from "@/lib/referendum/rules/exitNegotiation";
import { automatedCrisisChoice } from "@/lib/referendum/rules/sovereigntyCrisis";
import { sovereigntyMemberRegionIds } from "@/lib/referendum/rules/sovereigntyRegions";
import { negotiateExit, respondSovereigntyCrisis } from "@/lib/referendum/negotiateExit";

/** Sides with no player in office, which the game has to speak for. */
export async function automatedExitSides(
  db: Db,
  ref: Pick<Referendum, "countryId" | "regionId">
): Promise<ExitSide[]> {
  const [headOfGovernment, regionalPlayer] = await Promise.all([
    getHeadOfGovernmentCharacterId(db, ref.countryId),
    governorOfficeStateCollection(db).findOne(
      {
        countryId: ref.countryId,
        stateId: { $in: sovereigntyMemberRegionIds(ref.regionId) },
        characterId: { $type: "objectId" },
      },
      { projection: { _id: 1 } }
    ),
  ]);
  return [
    ...(headOfGovernment ? [] : (["national"] as const)),
    ...(regionalPlayer ? [] : (["regional"] as const)),
  ];
}

/** One side's reply to the latest offer or crisis. Returns the referendum's status afterwards. */
async function replyForSide(
  db: Db,
  ref: Referendum,
  side: ExitSide,
  currentTurn: number
): Promise<Referendum["status"] | null> {
  const referendumId = String(ref._id);
  const live = await getReferendumCollection(db).findOne({ _id: ref._id });
  if (!live) return null;
  if (live.status === "negotiating") {
    const talks = live.exitNegotiation;
    const answered =
      side === "national" ? talks?.acceptedBy.nationalRevision : talks?.acceptedBy.regionalRevision;
    if (talks && answered === talks.revision) return live.status;
    const reply = automatedExitReply(
      side,
      talks?.terms ?? DEFAULT_EXIT_TERMS,
      talks?.revision ?? 0
    );
    const out = await negotiateExit(db, { referendumId, side, currentTurn, ...reply });
    return out.body.status === "actuating" ? "actuating" : live.status;
  }
  const crisis = live.sovereigntyCrisis;
  if (live.status !== "crisis" || !crisis) return live.status;
  if (side === "national" ? crisis.nationalChoice : crisis.regionalChoice) return live.status;
  const out = await respondSovereigntyCrisis(db, {
    referendumId,
    side,
    choice: automatedCrisisChoice(side, crisis, live.exitNegotiation?.revision ?? 0),
    actorCharacterId: null,
    currentTurn,
  });
  return out.status === 200 ? (out.body.status as Referendum["status"]) : live.status;
}

/**
 * One turn of replies from sides without a player. Each side answers at most once
 * a turn, and only when the other side has moved since its last answer. The
 * regional side answers second because it responds to what the capital just did.
 */
export async function answerForAutomatedSides(
  db: Db,
  ref: Referendum,
  currentTurn: number
): Promise<Referendum["status"]> {
  const sides = await automatedExitSides(db, ref);
  let status = ref.status;
  if (sides.includes("national"))
    status = (await replyForSide(db, ref, "national", currentTurn)) ?? status;
  if (sides.includes("regional"))
    status = (await replyForSide(db, ref, "regional", currentTurn)) ?? status;
  return status;
}
