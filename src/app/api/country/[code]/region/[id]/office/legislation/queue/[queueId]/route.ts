import { ObjectId } from "mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { canManageOffice } from "@/lib/governorOffice/access";
import { cancelQueue } from "@/lib/governorOffice/legislation/cancelQueue";
import type { GovernorQueuedBill } from "@/lib/db/types/governorQueuedBill";
import { governorLegislationQueueCollection } from "@/lib/db/repositories/governorLegislationQueue";

// DELETE /api/country/[code]/region/[id]/office/legislation/queue/[queueId]
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string; queueId: string }> }
) {
  try {
    const { code, id, queueId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    if (!ObjectId.isValid(queueId)) {
      return errorResponse(400, "Invalid queueId");
    }
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const stateId = id.toUpperCase();
    const db = await getDb();
    const canManage = await canManageOffice(db, countryId, stateId, auth.user.character._id);
    if (!canManage) return errorResponse(403, "Not authorized for this office");

    const oid = new ObjectId(queueId);
    const queueEntry = await governorLegislationQueueCollection(db).findOne({ _id: oid });
    if (!queueEntry) return errorResponse(404, "Not found");
    // The pending queue entry belongs to the office, not the individual who
    // created it, so any authorized officer of this office may cancel it.
    if (queueEntry.countryId !== countryId || queueEntry.stateId !== stateId) {
      return errorResponse(403, "Queue entry not for this office");
    }

    const result = await cancelQueue(db, oid, "manual");
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}
