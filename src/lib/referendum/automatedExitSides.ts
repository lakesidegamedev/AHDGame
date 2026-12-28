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

/**
 * One turn of replies from sides without a player. Each side answers at most once
 * a turn, and only when the other side has moved since its last answer.
 * Returns the status the referendum holds afterwards.
 */
export async function answerForAutomatedSides(
  db: Db,
  ref: Referendum,
  currentTurn: number
): Promise<Referendum["status"]> {
  const referendumId = String(ref._id);
  let status = ref.status;
  for (const side of await automatedExitSides(db, ref)) {
    const live = await getReferendumCollection(db).findOne({ _id: ref._id });
    if (!live) return status;
    status = live.status;
    if (status === "negotiating") {
      const talks = live.exitNegotiation;
      const answered =
        side === "national"
          ? talks?.acceptedBy.nationalRevision
          : talks?.acceptedBy.regionalRevision;
      if (talks && answered === talks.revision) continue;
      const reply = automatedExitReply(
        side,
        talks?.terms ?? DEFAULT_EXIT_TERMS,
        talks?.revision ?? 0
      );
      const out = await negotiateExit(db, { referendumId, side, currentTurn, ...reply });
      if (out.body.status === "actuating") status = "actuating";
    } else if (status === "crisis" && live.sovereigntyCrisis) {
      const crisis = live.sovereigntyCrisis;
      if (side === "national" ? crisis.nationalChoice : crisis.regionalChoice) continue;
      const out = await respondSovereigntyCrisis(db, {
        referendumId,
        side,
        choice: automatedCrisisChoice(side, crisis, live.exitNegotiation?.revision ?? 0),
        actorCharacterId: null,
        currentTurn,
      });
      if (out.status === 200) status = out.body.status as Referendum["status"];
    }
  }
  return status;
}
