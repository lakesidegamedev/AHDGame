/**
 * GET    /api/corporations/[id]/operator-policy  — stored policy and effective permissions
 * PUT    /api/corporations/[id]/operator-policy  — replace the policy
 * DELETE /api/corporations/[id]/operator-policy  — clear it, back to role defaults
 *
 * The policy limits what an NPP operator (autopilot, caretaker, or an NPP CEO of a
 * subsidiary) may do. Auth: requireBasicAuth, then the corporation's CEO or owner,
 * or the controlling parent's CEO for a managed subsidiary. Errors: 401, 403, 400, 409.
 */

import { isCeoActor, type CeoActor } from "@/lib/corporations/ceoActor";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { canActOnCorporationAsParent } from "@/lib/corporations/subsidiaries/authorization";
import { buildOperatorPolicy, operatorPolicyInputSchema } from "@/lib/corporations/operatorPolicy";
import { operatorPermissionsFor } from "@/lib/turn/npp/operatorPermissions";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function authorize(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  actor: CeoActor
) {
  if (isCeoActor(corporation, actor)) return true;
  return canActOnCorporationAsParent(db, actor, corporation);
}

function view(corporation: Corporation) {
  const permissions = operatorPermissionsFor(corporation);
  return {
    policy: corporation.operatorPolicy ?? null,
    effective: {
      role: permissions.role,
      actions: permissions.actions,
      sectorTypes: permissions.sectorTypes ? [...permissions.sectorTypes] : null,
      countryIds: permissions.countryIds ? [...permissions.countryIds] : null,
    },
  };
}

type Loaded =
  | { response: NextResponse }
  | { response?: undefined; db: Awaited<ReturnType<typeof getDb>>; corporation: Corporation };

async function load(params: RouteParams["params"]): Promise<Loaded> {
  const auth = await requireBasicAuth();
  if (!auth.ok) return { response: auth.response };
  const rateLimit = checkRateLimit(
    `api/corporations/[id]/operator-policy:${auth.user.userId}`,
    20,
    60000
  );
  if (!rateLimit.ok) return { response: rateLimitResponse(rateLimit.retryAfter) };
  const db = await getDb();
  const resolved = await resolveCorporation(db, (await params).id);
  if (!resolved.ok) return { response: resolved.response };
  const { corporation } = resolved;
  if (corporation.countryOwnerId || corporation.isNationalized) {
    return {
      response: errorResponse(400, "State-owned corporations have no operator policy."),
    };
  }
  if (!(await authorize(db, corporation, auth.user))) {
    return {
      response: errorResponse(403, "Only the CEO or the parent corporation's CEO can do this"),
    };
  }
  return { db, corporation };
}

export async function GET(_request: Request, { params }: RouteParams): Promise<NextResponse> {
  try {
    const loaded = await load(params);
    if (loaded.response) return loaded.response;
    return NextResponse.json(view(loaded.corporation));
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(request: Request, { params }: RouteParams): Promise<NextResponse> {
  try {
    const loaded = await load(params);
    if (loaded.response) return loaded.response;
    const { db, corporation } = loaded;
    const parsed = await parseJsonBody(request, operatorPolicyInputSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const policy = buildOperatorPolicy(parsed.data, await getCurrentTurn(db));
    // Re-assert the operator seat so a CEO change between read and write cannot land the edit.
    const result = await corporationsCollection(db).updateOne(
      {
        _id: corporation._id,
        userId: corporation.userId,
        ceoId: Object.hasOwn(corporation, "ceoId") ? corporation.ceoId : { $exists: false },
        ceoVacant: corporation.ceoVacant === true ? true : { $ne: true },
      },
      {
        $set: { operatorPolicy: policy, updatedAt: new Date() },
        ...(corporation.autopilot ? { $unset: { "autopilot.proposals": "" } } : {}),
      }
    );
    if (result.modifiedCount !== 1) {
      return errorResponse(409, "The corporation changed. Refresh and try again.");
    }
    return NextResponse.json(view({ ...corporation, operatorPolicy: policy }));
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_request: Request, { params }: RouteParams): Promise<NextResponse> {
  try {
    const loaded = await load(params);
    if (loaded.response) return loaded.response;
    const { db, corporation } = loaded;
    const result = await corporationsCollection(db).updateOne(
      {
        _id: corporation._id,
        userId: corporation.userId,
        ceoId: Object.hasOwn(corporation, "ceoId") ? corporation.ceoId : { $exists: false },
      },
      {
        $unset: {
          operatorPolicy: "",
          ...(corporation.autopilot ? { "autopilot.proposals": "" } : {}),
        },
        $set: { updatedAt: new Date() },
      }
    );
    if (!result.matchedCount)
      return errorResponse(409, "The corporation changed. Refresh and try again.");
    const { operatorPolicy: _removed, ...rest } = corporation;
    return NextResponse.json(view(rest as Corporation));
  } catch (error) {
    return handleRouteError(error);
  }
}
