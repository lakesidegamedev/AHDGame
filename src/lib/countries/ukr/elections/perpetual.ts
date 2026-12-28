import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import {
  easternBlocElectionsLive,
  ensureRegionalDelegateElections,
  seatsFromRegionField,
} from "@/lib/elections/scheduling/shared";

const UKR_RADA_ELECTION_TYPE = "radaDeputy";

async function ukrElectionsLive(db: Db): Promise<boolean> {
  return easternBlocElectionsLive(db, "UKR");
}

export async function ukrRadaElectionsLive(db: Db): Promise<boolean> {
  if (!(await ukrElectionsLive(db))) return false;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, "UKR");
  return lowerOfficeType === UKR_RADA_ELECTION_TYPE;
}

/**
 * Modern Verkhovna Rada elections (2027-default only). Anchored via `ukrRada`
 * (null in Cold-War presets, keeping Soviet Supreme Soviet paths untouched).
 */
export async function ensureUKRRadaElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "UKR",
      electionType: UKR_RADA_ELECTION_TYPE,
      seatsForRegions: (regions) => seatsFromRegionField(regions, "houseDistricts"),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ukrRadaElectionsLive,
      label: "Verkhovna Rada",
    },
    now,
    inFlightTurn
  );
}

export async function ukrPresidentialElectionsLive(db: Db): Promise<boolean> {
  if (!(await ukrElectionsLive(db))) return false;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { headOfStateOfficeType } = await loadRuntimeCountryOffices(db, "UKR");
  return headOfStateOfficeType === "president";
}

/**
 * Direct Ukrainian presidential election (2027-default only). Anchored via
 * `ukrPresident` (null in Cold-War presets).
 */
export async function ensureUKRPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  const { buildCanonicalSpawn, getCurrentTurnAndCtx, justResolvedInSameTurn } =
    await import("@/lib/elections/scheduling/engine");
  const { withCampaignRules } = await import("@/lib/campaignTargeting/rules");
  const { electionsCollection } = await import("@/lib/db/repositories/elections");
  const db = await getDb();
  if (!(await ukrPresidentialElectionsLive(db))) return;
  const { currentTurn: persistedTurn, ctx } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;
  const races = electionsCollection<import("@/lib/db/types").Election>(db);
  if (
    await races.findOne({
      countryId: "UKR",
      electionType: "president",
      status: { $in: ["active", "upcoming", "completed"] },
    })
  ) {
    return;
  }
  const prev = await races.findOne(
    { countryId: "UKR", electionType: "president", status: "resolved" },
    { sort: { endTurn: -1 } }
  );
  if (justResolvedInSameTurn(prev ?? undefined, now, currentTurn)) return;
  const doc = buildCanonicalSpawn({
    electionType: "president",
    countryId: "UKR",
    state: "UKR",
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
      countryId: "UKR",
      electionType: "president",
      cycle: doc.cycle,
    },
    {
      $setOnInsert: withCampaignRules(doc),
    },
    { upsert: true }
  );
}
