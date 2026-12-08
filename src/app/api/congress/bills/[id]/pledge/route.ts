/**
 * GET  /api/congress/bills/[id]/pledge — public pledge tally, broken record and own pledge.
 * POST /api/congress/bills/[id]/pledge — record this member's public stance.
 *
 * A pledge is information only. It never writes or binds the vote; the public
 * record simply shows what a member said before the count.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Bill, BillStatus } from "@/lib/db/types";
import { billsCollection } from "@/lib/db/repositories/bills";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { brokenPledges, tallyPledges } from "@/lib/congress/pledges";

const pledgeSchema = z.object({
  stance: z.enum(["for", "against", "undecided"]),
});

const FINAL_STATUSES = new Set<BillStatus>([
  "signed",
  "vetoed",
  "failed",
  "withdrawn",
  "enrolled",
  "override_failed",
]);

type Params = { params: Promise<{ id: string }> };

async function loadBill(db: Awaited<ReturnType<typeof getDb>>, id: string) {
  if (!ObjectId.isValid(id)) return null;
  return billsCollection(db).findOne({ _id: new ObjectId(id) });
}

function publicState(bill: Bill, characterId?: string) {
  return {
    tally: tallyPledges(bill.pledges),
    broken: brokenPledges(bill.pledges, bill.votes),
    myPledge: characterId ? (bill.pledges?.[characterId]?.stance ?? null) : null,
    pledges: Object.fromEntries(
      Object.entries(bill.pledges ?? {}).map(([id, pledge]) => [id, pledge.stance])
    ),
    open: !FINAL_STATUSES.has(bill.status),
  };
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const db = await getDb();
    const bill = await loadBill(db, id);
    if (!bill) return errorResponse(404, "Bill not found");
    const user = await getAuthUser().catch(() => null);
    const character = user
      ? await charactersCollection(db).findOne(
          { userId: new ObjectId(user.userId) },
          { projection: { _id: 1 } }
        )
      : null;
    return NextResponse.json(publicState(bill, character?._id.toHexString()));
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to pledge");
    const limit = checkRateLimit(`congress:pledge:${user.userId}`, 30, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, pledgeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const bill = await loadBill(db, id);
    if (!bill) return errorResponse(404, "Bill not found");
    if (FINAL_STATUSES.has(bill.status)) return errorResponse(409, "This bill is closed");
    const character = await getCharacterByUserId(db, user.userId);
    if (!character) return errorResponse(403, "A character is required to pledge");

    const key = `pledges.${character._id.toHexString()}`;
    const updated = await billsCollection(db).updateOne(
      { _id: bill._id, status: { $nin: [...FINAL_STATUSES] } },
      { $set: { [key]: { stance: parsed.data.stance, at: new Date() } } }
    );
    if (updated.matchedCount !== 1) return errorResponse(409, "This bill is closed");
    const fresh = await loadBill(db, id);
    return NextResponse.json({
      ok: true,
      ...publicState(fresh ?? bill, character._id.toHexString()),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
