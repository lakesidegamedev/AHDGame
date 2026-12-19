import { z } from "zod";
import { NextResponse } from "next/server";
import { requireAuth, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { changeFederalStance } from "@/lib/governorOffice/devolution/changeFederalStance";
import { loadIndependenceDesireSnapshots } from "@/lib/governorOffice/devolution/queries";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import type { GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import { loadWestminsterGovernment } from "@/lib/governorOffice/devolution/westminsterGovernment";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { loadBlocMembers } from "@/lib/referendum/blocMembers";
import { pooledDesire } from "@/lib/referendum/rules/pooledElectorate";
import {
  entryRegionIds,
  hostsSovereigntyReferendums,
  sovereigntyBidEntries,
  sovereigntyRegionIn,
} from "@/lib/referendum/rules/sovereigntyRegions";

type Context = { params: Promise<{ code: string }> };

// The sitting head of government (or an admin) can view the national stance on
// every independence bid their country hosts; only the sitting head of
// government can change one.
export async function GET(_request: Request, { params }: Context) {
  try {
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country.");
    if (!hostsSovereigntyReferendums(countryId))
      return errorResponse(404, "This country has no sovereignty referendums.");
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const canManage = auth.user.character
      ? await isSittingLeader(db, countryId, auth.user.character._id)
      : false;
    if (!canManage && !auth.user.isAdmin) {
      return errorResponse(
        403,
        "Only the sitting head of government or an admin can view stances."
      );
    }
    const [regions, entries, office, currentTurn, government] = await Promise.all([
      loadIndependenceDesireSnapshots(db, countryId),
      describeIndependenceBids(db, countryId),
      governorOfficeStateCollection(db).findOne({
        countryId,
        stateId: getNationalStateId(countryId),
      }),
      getCurrentTurn(db),
      // Only the UK inherits its first changes from an incoming ministry.
      countryId === COUNTRY_CONFIGS.UK.id ? loadWestminsterGovernment(db) : Promise.resolve(null),
    ]);
    return NextResponse.json(
      {
        countryId,
        regions,
        entries,
        currentTurn,
        canManage,
        actions: office?.gubernatorialActions ?? 0,
        stances: office?.westminsterStances ?? {},
        government,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country.");
    if (!hostsSovereigntyReferendums(countryId))
      return errorResponse(404, "This country has no sovereignty referendums.");
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(
      request,
      z
        .object({
          stateId: z.string().trim().min(1).max(32),
          policy: z.enum(["anti", "pro", "independence"]),
        })
        .strict()
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const stateId = parsed.data.stateId.toUpperCase();
    const entry = sovereigntyRegionIn(countryId, stateId);
    // A bloc member is not a bid of its own: the bloc id carries the stance.
    if (!entry || entry.regionId !== stateId) {
      return errorResponse(400, "That region has no national stance.");
    }
    const db = await getDb();
    if (!(await isSittingLeader(db, countryId, auth.user.character._id))) {
      return errorResponse(403, "Only the sitting head of government can change this stance.");
    }
    const result = await changeFederalStance(db, {
      countryId,
      stateId,
      policy: parsed.data.policy,
    });
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}

/** One row per sovereignty bid: a single region, or a bloc that votes together. */
async function describeIndependenceBids(
  db: Awaited<ReturnType<typeof getDb>>,
  countryId: CountryId
) {
  return Promise.all(
    sovereigntyBidEntries(countryId).map(async (entry) => {
      const members = await loadBlocMembers(db, entry.regionId);
      return {
        regionId: entry.regionId,
        label: entry.displayName ?? entry.regionId,
        memberRegionIds: [...entryRegionIds(entry)],
        desire: pooledDesire(
          members.map((member) => ({
            regionId: member.regionId,
            population: member.population,
            desire: member.desire,
          }))
        ),
      };
    })
  );
}

export type SovereigntyStanceDashboard = {
  countryId: CountryId;
  entries: Awaited<ReturnType<typeof describeIndependenceBids>>;
  currentTurn: number;
  canManage: boolean;
  actions: number;
  stances: NonNullable<GovernorOfficeState["westminsterStances"]>;
};
