import { randomInt } from "node:crypto";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { contactLegislatorOnStateBill } from "@/lib/governorOffice/legislation/outreach";
import { getDb } from "@/lib/mongodb";

const schema = z.object({
  nppId: z.string().refine((id) => ObjectId.isValid(id)),
  direction: z.enum(["for", "against"]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string; billId: string }> }
) {
  try {
    const { code, id, billId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId) || !ObjectId.isValid(billId)) {
      return errorResponse(400, "Invalid country or bill.");
    }
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`governor-bill-outreach:${auth.user.userId}`, 10, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const roll = randomInt(1, 101);
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const result = await contactLegislatorOnStateBill(db, {
        countryId,
        stateId: id,
        billId: new ObjectId(billId),
        governorId: auth.user.character._id,
        nppId: new ObjectId(parsed.data.nppId),
        direction: parsed.data.direction,
        roll,
        now: new Date(),
      });
      return NextResponse.json({
        persuaded: result.persuaded,
        message: result.persuaded ? "The legislator agreed." : "The legislator declined.",
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
