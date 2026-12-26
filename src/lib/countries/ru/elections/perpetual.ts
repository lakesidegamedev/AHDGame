import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { nationalitiesSeatsForRegions } from "@/lib/countries/ru/data/ruSeats";
import {
  ensureRegionalDelegateElections,
  ensureRegionalGovernorElections,
  ruElectionsLive,
  seatsFromRegionField,
} from "@/lib/elections/scheduling/shared";

/** Soviet of the Union — seats per region = the live region doc's houseDistricts. */
export async function ensureRUSupremeSovietElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "RU",
      electionType: "supremeSovietDeputy",
      seatsForRegions: (regions) => seatsFromRegionField(regions, "houseDistricts"),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ruElectionsLive,
      label: "Supreme Soviet",
    },
    now,
    inFlightTurn
  );
}

/** Election type (and seated office) of the 1991 Soviet Congress of People's Deputies. */
const RU_UNION_CONGRESS_ELECTION_TYPE = "unionCongressDeputy";

/**
 * The Union Congress elects only while it is RU's active lower chamber: after
 * the Soviet succession the runtime office becomes the Russian Congress (and
 * later the Duma), and those chambers have their own seating paths.
 */
export async function ruUnionCongressLive(db: Db): Promise<boolean> {
  if (!(await ruElectionsLive(db))) return false;
  // Lazy, so this client-reachable leaf keeps its existing static import set.
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, "RU");
  return lowerOfficeType === RU_UNION_CONGRESS_ELECTION_TYPE;
}

/**
 * Soviet Congress of People's Deputies (1991 start). Seats per region = the
 * live region doc's houseDistricts, which sum to the 2,250-seat chamber. The
 * `ruUnionCongress` anchor is null outside the 1991 preset, so this spawns
 * nothing in the Cold War or modern eras.
 */
export async function ensureRUUnionCongressElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "RU",
      electionType: RU_UNION_CONGRESS_ELECTION_TYPE,
      seatsForRegions: (regions) => seatsFromRegionField(regions, "houseDistricts"),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ruUnionCongressLive,
      label: "Union Congress",
    },
    now,
    inFlightTurn
  );
}

/** Soviet of Nationalities — republic-weighted D11 map, same-day as the Union. */
export async function ensureRUNationalitiesElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "RU",
      electionType: "nationalitiesDeputy",
      seatsForRegions: (regions, preset) =>
        nationalitiesSeatsForRegions(
          regions.map((r) => r._id),
          preset
        ),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ruElectionsLive,
      label: "Nationalities",
    },
    now,
    inFlightTurn
  );
}

/**
 * Republic Supreme Soviets: each region's own authored chamber size
 * (`stateSenateSeats` on the seeded State doc). Reading the live doc keeps the
 * election totals, the admin seat panel, and state-bill passage thresholds
 * on one source of truth.
 */
export async function ensureRURepublicSovietElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "RU",
      electionType: "republicSupremeSoviet",
      seatsForRegions: (regions) => seatsFromRegionField(regions, "stateSenateSeats"),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ruElectionsLive,
      label: "Republic Soviet",
    },
    now,
    inFlightTurn
  );
}

/**
 * Republic First Secretaries — the shared governor family with the D10 anchor
 * override (ruRepublicSoviet, threaded via countryId). The shared helper has
 * no status gate, so the RU wrapper adds it (the NG pattern).
 */
export async function ensureRUGovernorElections(now: Date, inFlightTurn?: number): Promise<void> {
  const db = await getDb();
  if (!(await ruElectionsLive(db))) return;
  await ensureRegionalGovernorElections("RU", now, undefined, inFlightTurn);
}

/** Election type (and seated office) of the modern Russian State Duma. */
const RU_DUMA_ELECTION_TYPE = "dumaDeputy";

/**
 * The State Duma elects only while it is RU's active lower chamber. This
 * prevents modern Duma races from firing in Cold War or Union Congress presets.
 */
export async function ruDumaElectionsLive(db: Db): Promise<boolean> {
  if (!(await ruElectionsLive(db))) return false;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, "RU");
  return lowerOfficeType === RU_DUMA_ELECTION_TYPE;
}

/**
 * Russian State Duma (2027 start). Seats per region follow each region doc's
 * `houseDistricts` (sum = 450). The `ruDuma` anchor is null outside 2027-default.
 */
export async function ensureRUDumaElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureRegionalDelegateElections(
    {
      countryId: "RU",
      electionType: RU_DUMA_ELECTION_TYPE,
      seatsForRegions: (regions) => seatsFromRegionField(regions, "houseDistricts"),
      openPrimaryImmediately: true,
      statusGated: true,
      electionsLiveGate: ruDumaElectionsLive,
      label: "State Duma",
    },
    now,
    inFlightTurn
  );
}

/**
 * Direct Russian presidential election (2027 start). Gated on `ruElectionsLive`
 * and an active `president` head-of-state office; `ruPresident` is null outside
 * 2027-default so Soviet and 1991 paths stay untouched.
 */
export async function ruPresidentialElectionsLive(db: Db): Promise<boolean> {
  if (!(await ruElectionsLive(db))) return false;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { headOfStateOfficeType } = await loadRuntimeCountryOffices(db, "RU");
  return headOfStateOfficeType === "president";
}

export async function ensureRUPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  const { buildCanonicalSpawn, getCurrentTurnAndCtx, justResolvedInSameTurn } =
    await import("@/lib/elections/scheduling/engine");
  const { withCampaignRules } = await import("@/lib/campaignTargeting/rules");
  const { electionsCollection } = await import("@/lib/db/repositories/elections");
  const db = await getDb();
  if (!(await ruPresidentialElectionsLive(db))) return;
  const { currentTurn: persistedTurn, ctx } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;
  const races = electionsCollection<import("@/lib/db/types").Election>(db);
  if (
    await races.findOne({
      countryId: "RU",
      electionType: "president",
      status: { $in: ["active", "upcoming", "completed"] },
    })
  ) {
    return;
  }
  const prev = await races.findOne(
    { countryId: "RU", electionType: "president", status: "resolved" },
    { sort: { endTurn: -1 } }
  );
  if (justResolvedInSameTurn(prev ?? undefined, now, currentTurn)) return;
  const doc = buildCanonicalSpawn({
    electionType: "president",
    countryId: "RU",
    state: "RU",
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
      countryId: "RU",
      electionType: "president",
      cycle: doc.cycle,
    },
    {
      $setOnInsert: withCampaignRules(doc),
    },
    { upsert: true }
  );
}

// ─── East Germany: Volkskammer ──────────────────────────────────────────────
