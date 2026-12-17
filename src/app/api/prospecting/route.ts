// GET /api/prospecting?stateId=&corporationId=&countryId=&includeMine=1 - List prospecting surveys.
// Auth: public read (active + last 50 resolved), optional session auth when includeMine=1.
// Errors: 400

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCurrentTurn } from "@/lib/currentTurn";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getProspectingSurveysCollection } from "@/lib/db/collections/prospectingSurveys";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { ProspectingSurvey } from "@/lib/db/types/prospectingSurvey";

// initiatorUserId is intentionally omitted so public rows never identify a player.
const PUBLIC_PROJECTION = {
  initiatorType: 1,
  corporationId: 1,
  countryId: 1,
  stateId: 1,
  resource: 1,
  startedTurn: 1,
  completesTurn: 1,
  costAnchor: 1,
  status: 1,
  capacityGained: 1,
  resolvedTurn: 1,
} as const;

type SurveyDoc = Partial<ProspectingSurvey> & { _id: ObjectId };

function shape(s: SurveyDoc, corpNames: Map<string, string>) {
  const corporationId = s.corporationId ? s.corporationId.toString() : undefined;
  return {
    _id: s._id.toString(),
    initiatorType: s.initiatorType,
    corporationId,
    ...(corporationId && corpNames.has(corporationId)
      ? { corporationName: corpNames.get(corporationId) }
      : {}),
    countryId: s.countryId,
    stateId: s.stateId,
    resource: s.resource,
    startedTurn: s.startedTurn,
    completesTurn: s.completesTurn,
    costAnchor: s.costAnchor,
    status: s.status,
    ...(s.capacityGained !== undefined ? { capacityGained: s.capacityGained } : {}),
    ...(s.resolvedTurn !== undefined ? { resolvedTurn: s.resolvedTurn } : {}),
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const stateId = searchParams.get("stateId");
    const corporationId = searchParams.get("corporationId");
    const countryId = searchParams.get("countryId");
    const includeMineParam = searchParams.get("includeMine") ?? searchParams.get("mine");
    const includeMine = includeMineParam === "1" || includeMineParam === "true";

    const db = await getDb();
    let resolvedCorpId: ObjectId | null = null;
    let corpNotFound = false;

    if (corporationId) {
      if (ObjectId.isValid(corporationId) && corporationId.length === 24) {
        resolvedCorpId = new ObjectId(corporationId);
      } else if (/^\d+$/.test(corporationId)) {
        const corp = await corporationsCollection(db).findOne(
          { sequentialId: parseInt(corporationId, 10) },
          { projection: { _id: 1 } }
        );
        if (corp) {
          resolvedCorpId = corp._id;
        } else {
          corpNotFound = true;
        }
      } else {
        return errorResponse(400, "Invalid corporationId");
      }
    }

    const base: Record<string, unknown> = {};
    if (stateId) base.stateId = stateId;
    if (countryId) base.countryId = countryId;
    if (resolvedCorpId) base.corporationId = resolvedCorpId;

    const col = await getProspectingSurveysCollection(db);

    const scopedPromise: Promise<[SurveyDoc[], SurveyDoc[]]> = corpNotFound
      ? Promise.resolve([[], []])
      : Promise.all([
          col
            .find({ ...base, status: "active" }, { projection: PUBLIC_PROJECTION })
            .sort({ completesTurn: 1 })
            .toArray(),
          col
            .find(
              { ...base, status: { $in: ["succeeded", "failed"] } },
              { projection: PUBLIC_PROJECTION }
            )
            .sort({ resolvedTurn: -1 })
            .limit(50)
            .toArray(),
        ]);

    const minePromise: Promise<[SurveyDoc[], SurveyDoc[]]> = includeMine
      ? (async () => {
          const authUser = await getAuthUser().catch(() => null);
          if (!authUser?.userId) return [[], []];

          const orClauses: Record<string, unknown>[] = [{ initiatorUserId: authUser.userId }];
          if (ObjectId.isValid(authUser.userId) && authUser.userId.length === 24) {
            const ownedCorps = await corporationsCollection(db)
              .find(
                { userId: new ObjectId(authUser.userId), ceoVacant: { $ne: true } },
                { projection: { _id: 1 } }
              )
              .toArray();
            if (ownedCorps.length > 0) {
              orClauses.push({ corporationId: { $in: ownedCorps.map((c) => c._id) } });
            }
          }

          const mineFilter = orClauses.length === 1 ? orClauses[0] : { $or: orClauses };
          return Promise.all([
            col
              .find({ ...mineFilter, status: "active" }, { projection: PUBLIC_PROJECTION })
              .sort({ completesTurn: 1 })
              .toArray(),
            col
              .find(
                { ...mineFilter, status: { $in: ["succeeded", "failed"] } },
                { projection: PUBLIC_PROJECTION }
              )
              .sort({ resolvedTurn: -1 })
              .limit(20)
              .toArray(),
          ]);
        })()
      : Promise.resolve([[], []]);

    const [[active, resolved], [mineActive, mineResolved], currentTurn] = await Promise.all([
      scopedPromise,
      minePromise,
      getCurrentTurn(db),
    ]);

    const uniqueCorpIds = new Map<string, ObjectId>();
    for (const s of [...active, ...resolved, ...mineActive, ...mineResolved]) {
      if (s.corporationId) {
        uniqueCorpIds.set(s.corporationId.toString(), s.corporationId);
      }
    }

    const corpNames = new Map<string, string>();
    if (uniqueCorpIds.size > 0) {
      const corps = await corporationsCollection(db)
        .find({ _id: { $in: [...uniqueCorpIds.values()] } }, { projection: { _id: 1, name: 1 } })
        .toArray();
      for (const corp of corps) {
        if (corp.name) corpNames.set(corp._id.toString(), corp.name);
      }
    }

    const payload = {
      active: active.map((s) => shape(s, corpNames)),
      resolved: resolved.map((s) => shape(s, corpNames)),
      currentTurn,
      ...(includeMine
        ? {
            mine: {
              active: mineActive.map((s) => shape(s, corpNames)),
              resolved: mineResolved.map((s) => shape(s, corpNames)),
            },
          }
        : {}),
    };

    return NextResponse.json(
      payload,
      includeMine ? { headers: { "Cache-Control": "private, no-store" } } : undefined
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
