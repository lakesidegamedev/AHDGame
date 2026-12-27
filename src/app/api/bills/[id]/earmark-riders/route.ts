import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuth, requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import {
  EARMARK_ELIGIBLE_STATUSES,
  addEarmarkRider,
  canAttachEarmarkRider,
} from "@/lib/appropriations/commands/addEarmarkRider";
import {
  MAX_EARMARK_RIDERS_PER_BILL,
  MAX_EARMARK_SHARE_OF_BILL,
  earmarkFiscalHawkPenalty,
  earmarkTotalLocal,
  resolveBillSpendingBasisLocal,
} from "@/lib/appropriations/rules/earmarkRiders";
import { billsCollection } from "@/lib/db/repositories/bills";
import { statesCollection } from "@/lib/db/repositories/states";
import { getDb } from "@/lib/mongodb";

const attachEarmarkSchema = z.object({
  stateId: z.string().trim().min(1).max(64),
  category: z.string().trim().min(1).max(64),
  amountLocal: z.number().finite().positive(),
});

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid bill ID");

    const db = await getDb();
    const bill = await billsCollection(db).findOne(
      { _id: new ObjectId(id) },
      {
        projection: {
          _id: 1,
          status: 1,
          countryId: 1,
          sponsorId: 1,
          earmarkRiders: 1,
          supplyStatement: 1,
          budgetValidation: 1,
        },
      }
    );
    if (!bill) return errorResponse(404, "Bill not found");

    const earmarkRiders = bill.earmarkRiders ?? [];
    const billTotalSpendingLocal = resolveBillSpendingBasisLocal(bill);
    const totalEarmarkLocal = earmarkTotalLocal(earmarkRiders);
    const authCheck = await canAttachEarmarkRider(
      db,
      bill,
      auth.user.character?._id,
      Boolean(auth.user.isAdmin)
    );
    const canAttach =
      authCheck.authorized &&
      EARMARK_ELIGIBLE_STATUSES.includes(bill.status) &&
      billTotalSpendingLocal > 0 &&
      earmarkRiders.length < MAX_EARMARK_RIDERS_PER_BILL;

    const availableStates = canAttach
      ? (
          await statesCollection(db)
            .find({ countryId: bill.countryId ?? "US" }, { projection: { _id: 1, name: 1 } })
            .sort({ name: 1 })
            .toArray()
        ).map((s) => ({ id: s._id, name: s.name }))
      : [];

    return NextResponse.json({
      earmarkRiders,
      totalEarmarkLocal,
      billTotalSpendingLocal,
      maxRiders: MAX_EARMARK_RIDERS_PER_BILL,
      maxShare: MAX_EARMARK_SHARE_OF_BILL,
      fiscalHawkPenalty: earmarkFiscalHawkPenalty(earmarkRiders, billTotalSpendingLocal),
      canAttach,
      availableStates,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const limit = checkRateLimit(`bills:earmark-riders:${auth.user.userId}`, 20, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, attachEarmarkSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;
    const db = await getDb();
    const result = await addEarmarkRider({
      db,
      billId: id,
      character: {
        _id: auth.user.character._id,
        name: auth.user.character.name,
        party: auth.user.character.party,
      },
      input: parsed.data,
      isAdmin: Boolean(auth.user.isAdmin),
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    return handleRouteError(error);
  }
}
