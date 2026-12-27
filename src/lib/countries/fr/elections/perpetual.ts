import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { countryElectionsLive } from "@/lib/elections/scheduling/shared";
import { electionsCollection } from "@/lib/db/repositories/elections";

/**
 * Direct French presidential election (2027 start, 5-year quinquennat).
 * Gated on `countryElectionsLive(db, "FR")` and an active `president`
 * head-of-state office; `frPresident` is null outside 2027-default so older
 * presets stay untouched.
 */
export async function frPresidentialElectionsLive(db: Db): Promise<boolean> {
  if (!(await countryElectionsLive(db, "FR"))) return false;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { headOfStateOfficeType } = await loadRuntimeCountryOffices(db, "FR");
  return headOfStateOfficeType === "president";
}

export async function ensureFRPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  const { buildCanonicalSpawn, getCurrentTurnAndCtx, justResolvedInSameTurn } =
    await import("@/lib/elections/scheduling/engine");
  const { withCampaignRules } = await import("@/lib/campaignTargeting/rules");
  const db = await getDb();
  if (!(await frPresidentialElectionsLive(db))) return;
  const { currentTurn: persistedTurn, ctx } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;
  const races = electionsCollection<import("@/lib/db/types").Election>(db);
  if (
    await races.findOne({
      countryId: "FR",
      electionType: "president",
      status: { $in: ["active", "upcoming", "completed"] },
    })
  ) {
    return;
  }
  const prev = await races.findOne(
    { countryId: "FR", electionType: "president", status: "resolved" },
    { sort: { endTurn: -1 } }
  );
  if (justResolvedInSameTurn(prev ?? undefined, now, currentTurn)) return;
  const doc = buildCanonicalSpawn({
    electionType: "president",
    countryId: "FR",
    state: "FR",
    prev: prev ?? undefined,
    currentTurn,
    now,
    fallbackTotalSeats: 1,
    ctx,
    openPrimaryImmediately: true,
  });
  if (!doc) return;
  await races.updateOne(
    {
      countryId: "FR",
      electionType: "president",
      cycle: doc.cycle,
    },
    {
      $setOnInsert: withCampaignRules(doc),
    },
    { upsert: true }
  );
}
