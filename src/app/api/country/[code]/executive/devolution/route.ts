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
import { loadStanceGovernment } from "@/lib/governorOffice/devolution/stanceGovernment";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import {
  CONCESSION_DURATION_TURNS,
  CONCESSION_PRESETS,
  MAX_ACTIVE_CONCESSIONS_PER_BID,
  computeRevokeBacklash,
  isConcessionKind,
  type SovereigntyConcession,
} from "@/lib/governorOffice/devolution/concessions";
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
      loadStanceGovernment(db, countryId),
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
        concessions: office?.sovereigntyConcessions ?? [],
        consecutiveDeclines: office?.consecutiveDeclines ?? {},
        sovereigntyUnrest: office?.sovereigntyUnrest ?? {},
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
      z.union([
        z
          .object({
            stateId: z.string().trim().min(1).max(32),
            policy: z.enum(["anti", "pro", "independence"]),
          })
          .strict(),
        z
          .object({
            action: z.literal("offer_concession"),
            stateId: z.string().trim().min(1).max(32),
            kind: z.string().refine(isConcessionKind, "Invalid concession kind"),
          })
          .strict(),
        z
          .object({
            action: z.literal("revoke_concession"),
            stateId: z.string().trim().min(1).max(32),
            concessionId: z.string().trim().min(1).max(64),
          })
          .strict(),
      ])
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
    if ("action" in parsed.data && parsed.data.action === "offer_concession") {
      const natKey = { countryId, stateId: getNationalStateId(countryId) };
      const officeCol = governorOfficeStateCollection(db);
      const [office, currentTurn] = await Promise.all([
        officeCol.findOne(natKey, {
          projection: { gubernatorialActions: 1, sovereigntyConcessions: 1 },
        }),
        getCurrentTurn(db),
      ]);
      const preset = CONCESSION_PRESETS[parsed.data.kind];
      if ((office?.gubernatorialActions ?? 0) < preset.apCost) {
        return errorResponse(400, "Insufficient office action points.");
      }
      const existing = (office?.sovereigntyConcessions ?? []).filter(
        (c) => c.status === "active" || c.status === "offered"
      );
      if (existing.filter((c) => c.regionId === stateId).length >= MAX_ACTIVE_CONCESSIONS_PER_BID) {
        return errorResponse(400, "Maximum active concessions reached for this bid.");
      }
      const concession: SovereigntyConcession = {
        id: `${stateId}_${parsed.data.kind}_${currentTurn}`,
        regionId: stateId,
        kind: parsed.data.kind,
        status: "active",
        offeredTurn: currentTurn,
        acceptedTurn: currentTurn,
        expiresTurn: currentTurn + CONCESSION_DURATION_TURNS,
        desireShift: preset.desireShift,
        fiscalCostSharePct: preset.fiscalCostSharePct,
        summary: preset.description,
      };
      await officeCol.updateOne(
        { ...natKey, gubernatorialActions: { $gte: preset.apCost } },
        {
          $inc: { gubernatorialActions: -preset.apCost },
          $set: {
            sovereigntyConcessions: [...existing, concession].slice(-24),
            [`consecutiveDeclines.${stateId}`]: 0,
            updatedAt: new Date(),
          },
        }
      );
      const members = await loadBlocMembers(db, stateId);
      if (members.length > 0) {
        await macroMetricsCollection<MacroMetricsDoc>(db).bulkWrite(
          members.map((m) => ({
            updateOne: {
              filter: { _id: m.regionId },
              update: {
                $set: {
                  "independenceDesire.value": Math.max(0, m.desire + preset.desireShift),
                  lastUpdated: new Date(),
                },
              },
            },
          }))
        );
      }
      return statusResponse(200, { concession });
    }
    if ("action" in parsed.data && parsed.data.action === "revoke_concession") {
      const { concessionId } = parsed.data;
      const natKey = { countryId, stateId: getNationalStateId(countryId) };
      const officeCol = governorOfficeStateCollection(db);
      const office = await officeCol.findOne(natKey, {
        projection: { sovereigntyConcessions: 1 },
      });
      const list = office?.sovereigntyConcessions ?? [];
      const target = list.find(
        (c) => c.id === concessionId && c.regionId === stateId && c.status === "active"
      );
      if (!target) return errorResponse(404, "Active concession not found.");
      const backlash = computeRevokeBacklash(target);
      const nextList = list.map((c) =>
        c.id === target.id ? { ...c, status: "revoked" as const } : c
      );
      await officeCol.updateOne(natKey, {
        $set: { sovereigntyConcessions: nextList, updatedAt: new Date() },
      });
      const members = await loadBlocMembers(db, stateId);
      if (members.length > 0) {
        await macroMetricsCollection<MacroMetricsDoc>(db).bulkWrite(
          members.map((m) => ({
            updateOne: {
              filter: { _id: m.regionId },
              update: {
                $set: {
                  "independenceDesire.value": Math.min(100, m.desire + backlash.desireRebound),
                  lastUpdated: new Date(),
                },
              },
            },
          }))
        );
      }
      return statusResponse(200, { revoked: target.id, backlash });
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
