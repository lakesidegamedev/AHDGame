import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { logger } from "@/lib/observability/logger";
import type { Db } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { CountryId } from "@/lib/constants/countries";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { standDownCountry } from "./leaveConflict";
import { hostEntitiesOf } from "./hostEntities";
import { recordTruce } from "./truce";
import { captureServerGameEvent } from "@/lib/analytics/serverPosthog";

/** Every country that fought here, both rosters, deduped. */
function belligerents(c: ConflictDoc): CountryId[] {
  return Array.from(new Set([...c.sideA.countries, ...c.sideB.countries]));
}

/**
 * Stand a conflict down. Records the outcome, then walks every belligerent out
 * through `standDownCountry`, the same exit a separate peace uses, so the two
 * cannot drift.
 */
export async function resolveConflict(
  db: Db,
  conflict: ConflictDoc,
  winner: "A" | "B" | "stalemate",
  currentTurn: number,
  analytics?: {
    endingType?: "peace" | "victory" | "expiry";
    attackerNation?: string;
    defenderNation?: string;
  }
): Promise<void> {
  const hosts = hostEntitiesOf(conflict).join(" and ");
  // Every host, not just the map anchor: a proxy war can be fought over two
  // countries and both change hands, so naming one of them reads as a partial
  // victory the record does not mean.
  const term = conflict.settlement?.term;
  const note =
    term?.kind === "region_cession"
      ? `${term.regionName} passed to ${term.receivingCountry} in the peace agreement.`
      : winner === "stalemate"
        ? `Neither side prevailed. ${hosts} stands as it did before the war.`
        : `${winner === "A" ? conflict.sideA.label : conflict.sideB.label} took full control of ${hosts}.`;
  await getConflictsCollection(db).updateOne(
    { _id: conflict._id },
    {
      $set: {
        status: "resolved" as const,
        endTurn: currentTurn,
        outcome: { winner, note },
      },
    }
  );

  const attackerNation = analytics?.attackerNation ?? conflict.sideA.countries[0];
  const defenderNation = analytics?.defenderNation ?? conflict.sideB.countries[0];
  await afterCommit(db, async () => {
    try {
      await captureServerGameEvent({
        db: unboundDb(db),
        event: "war_ended",
        distinctId: "system:conflict-lifecycle",
        insertId: `war-ended:${conflict._id.toString()}`,
        nationId: attackerNation,
        turn: currentTurn,
        properties: {
          attacker_nation: attackerNation ?? "unknown",
          defender_nation: defenderNation ?? "unknown",
          outcome:
            analytics?.endingType ??
            (conflict.settlement || winner === "stalemate" ? "peace" : "victory"),
        },
      });
    } catch (error) {
      logger.error("conflict", "War outcome analytics failed", error);
    }
  });

  for (const countryId of belligerents(conflict)) {
    await standDownCountry(db, conflict, countryId);
  }

  // ANY war ending starts a truce, not only one ended by a deal. Without this, a
  // country conquered on turn 100 could be re-declared on the moment the attacker's
  // 120-turn cooldown lapsed — at the point it is least able to resist.
  //
  // Every CROSS-side pair, not just the principals: an ally who did the fighting
  // would otherwise be free to re-declare immediately while the principal could not.
  // Same-side pairs are never truced — they were not at war with each other.
  for (const a of conflict.sideA.countries) {
    for (const b of conflict.sideB.countries) {
      await recordTruce(db, a, b, currentTurn);
    }
  }
}
