import { ObjectId, type Db, type Document } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { afterCommit } from "@/lib/db/sessionDb";
import { computeNationalMetrics } from "@/lib/nationalMetrics";
import type { ExitTerms } from "@/lib/referendum/rules/exitNegotiation";
import { applySeparationTreaty } from "@/lib/referendum/secede/separationTreaty";
import { logger } from "@/lib/observability/logger";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";

/**
 * The steps every secession ends with: UN membership for the new country, a
 * national metrics recompute after commit, and history events on both sides.
 */
export async function finishSecession(
  db: Db,
  originalDb: Db,
  args: {
    label: string;
    title: string;
    details: Record<string, unknown>;
    fromCountryId: CountryId;
    toCountryId: CountryId;
    currentTurn: number;
    exitTerms?: ExitTerms;
  }
): Promise<void> {
  const { label, title, details, fromCountryId, toCountryId, currentTurn } = args;
  await organizationMembershipsCollection<Document>(db).updateOne(
    { organizationId: "UN", countryId: toCountryId },
    {
      $setOnInsert: {
        _id: new ObjectId(),
        organizationId: "UN",
        countryId: toCountryId,
        status: "active",
        joinedAt: new Date(),
        joinedTurn: currentTurn,
      },
    },
    { upsert: true }
  );
  await applySeparationTreaty(db, {
    fromCountryId,
    toCountryId,
    currentTurn,
    terms: args.exitTerms,
  });
  await afterCommit(db, async () => {
    await computeNationalMetrics(originalDb).catch((err) =>
      logger.error("secedeRegion", "Secession national-metrics recompute failed", err, { label })
    );
  });
  await recordCountryEvent(db, {
    countryId: fromCountryId,
    turn: currentTurn,
    eventType: "region_seceded",
    title: `${title} secedes from ${fromCountryId}`,
    details,
  }).catch((err) =>
    logger.error("secedeRegion", "Source country secession history failed", err, { label })
  );
  await recordCountryEvent(db, {
    countryId: toCountryId,
    turn: currentTurn,
    eventType: "region_seceded",
    title: `${title} becomes an independent country`,
    details,
  }).catch((err) =>
    logger.error("secedeRegion", "New country secession history failed", err, { label })
  );
}
