import { getDb } from "@/lib/mongodb";
import type { ElectionDisplay } from "@/lib/db/types/display";
import type { Election } from "@/lib/db/types/election";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { resolveElections } from "@/lib/elections/resolveElection";
import { toElectionListDisplay } from "./electionDisplay";
import { electionsCollection } from "@/lib/db/repositories/elections";

export interface ElectionsViewerContext {
  userId: string | null;
  isAdmin: boolean;
  activeCharacterId: string | null;
}

/**
 * Load all upcoming/active summary elections for a country, resolved for the
 * given viewer. Mirrors GET /api/elections (country + view=summary) but without
 * pagination — the page requested every page anyway. Shared by the route and the
 * server component that seeds the page (direct DB call, no client self-fetch).
 */
export async function loadCountryElections(
  countryId: CountryId,
  viewer: ElectionsViewerContext
): Promise<ElectionDisplay[]> {
  const db = await getDb();
  const query: Record<string, unknown> = { status: { $in: ["upcoming", "active"] } };
  // Match explicit countryId, or legacy US docs that predate the field.
  if (countryId === COUNTRY_CONFIGS.US.id) {
    query.$or = [{ countryId: COUNTRY_CONFIGS.US.id }, { countryId: { $exists: false } }];
  } else {
    query.countryId = countryId;
  }
  const elections = await electionsCollection(db)
    .find(query, {
      projection: {
        _id: 1,
        seatId: 1,
        countryId: 1,
        state: 1,
        electionType: 1,
        senateClass: 1,
        chamberClass: 1,
        cycle: 1,
        status: 1,
        totalSeats: 1,
        allocationMethod: 1,
        startTime: 1,
        primaryEndTime: 1,
        endTime: 1,
        startTurn: 1,
        primaryEndTurn: 1,
        endTurn: 1,
        primaryWinners: 1,
        specialElection: 1,
        specialPresidentRound: 1,
        snapElection: 1,
        snapReason: 1,
        snapTriggerBillId: 1,
        campaignRulesVersion: 1,
        bulgarianFoundingRound: 1,
        hungarianAssemblyRound: 1,
        hungarianModernByElection: 1,
        hungarianModernAssembly: 1,
        russianAssembly: 1,
        russianPresident: 1,
        runoff: 1,
      },
    })
    .sort({ state: 1, electionType: 1, senateClass: 1 })
    .toArray();
  const resolved = await resolveElections(db, elections, {
    view: "summary",
    userId: viewer.userId,
    isAdmin: viewer.isAdmin,
    activeCharacterId: viewer.activeCharacterId,
  });
  return resolved.map(toElectionListDisplay);
}
