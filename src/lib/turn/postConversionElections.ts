import type { Db } from "mongodb";
import { updateCountryState } from "@/lib/countryState";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { triggerSnapElection } from "@/lib/elections/resolution/snapElection";
import { logger } from "@/lib/observability/logger";

/**
 * Fire the election a system conversion promised.
 *
 * `bootstrapNewSystem` sets `countryState.pendingPostConversionElection`,
 * which the election engine must read and clear on the first
 * post-conversion election. This is that consumer.
 *
 * A turn step, not a hook inside the conversion: a conversion can run from
 * a request path, and an election spawned there would double-fire on retry.
 * Reading it as a document stamp means it fires once, on a tick.
 *
 * Must run after election resolution and the perpetual ensurers, so it
 * reads settled seat state as `processByElectionWatcher` requires.
 */
export async function processPostConversionElections(
  db: Db,
  currentTurn: number,
  now: Date
): Promise<{ fired: number }> {
  // Filtered in the QUERY rather than in a loop guard: once a world has a
  // history of conversions, every country carries a spent marker field, and
  // reading them all back every tick to discard most of them is work the index
  // can do instead.
  const rows = await getCountryStateCollection(db)
    .find({ "pendingPostConversionElection.atTurn": { $lte: currentTurn } })
    .toArray();

  let fired = 0;
  for (const row of rows) {
    const countryId = row._id;
    // The terms the conversion promised the former ruling party travel on
    // the races themselves, so resolution applies them to this election only.
    const marker = row.pendingPostConversionElection;
    const conversionTerms =
      marker && marker.formerRulingPartyId != null
        ? {
            formerRulingPartyId: String(marker.formerRulingPartyId),
            legacyReservationPct: marker.legacyReservation ?? 0,
            ...(typeof marker.forcedVoteSharePenalty === "number" &&
              marker.forcedVoteSharePenalty !== 0 && {
                voteSharePenalty: marker.forcedVoteSharePenalty,
              }),
          }
        : undefined;
    try {
      await triggerSnapElection(db, countryId, now, {
        reason: "regime-change",
        bypassLimits: true,
        ...(conversionTerms && { conversionTerms }),
      });
      fired++;
    } catch (err) {
      // Logged and swallowed, per country. A country with no governmentFormation
      // row cannot snap at all, and one country's missing document must neither
      // stop the others nor fail the turn.
      logger.warn("postConversion", `${countryId} snap failed`, { error: err });
    }
    // Cleared whether or not the snap succeeded, and OUTSIDE the try for that
    // reason. A marker left in place would retry every turn forever, and a
    // country that cannot snap today will not start being able to tomorrow.
    await updateCountryState(db, countryId, { pendingPostConversionElection: undefined });
  }

  return { fired };
}
