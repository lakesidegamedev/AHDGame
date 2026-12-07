import { withNoStore } from "@/lib/api/withNoStore";
/**
 * GET /api/whitehouse/bills — Bills awaiting presidential action (enrolled)
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billsCollection } from "@/lib/db/repositories/bills";

// GET /api/whitehouse/bills — Returns enrolled bills awaiting presidential action (President only).
// Country-scoped via ?country= (default US).
// Auth: requireAuth
// Errors: 400, 401
async function handleGET(request: Request) {
  try {
    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();

    const presidentOfficial = await electedOfficialsCollection(db).findOne({
      officeType: "president",
      countryId,
      characterId: { $ne: null },
    });
    if (!presidentOfficial?.characterId) {
      return NextResponse.json({ bills: [], isPresident: false });
    }

    const myCharacter = auth.user.character;
    const isPresident = !!myCharacter && presidentOfficial.characterId.equals(myCharacter._id);

    if (!isPresident) {
      return NextResponse.json({ bills: [], isPresident: false });
    }

    const bills = await billsCollection(db)
      .find({ status: "enrolled", countryId })
      .sort({ sentToPresidentAt: 1 })
      .limit(20)
      .toArray();

    return NextResponse.json({
      bills: bills.map((b) => ({
        id: b._id.toString(),
        title: b.title,
        summary: b.summary,
        sentToPresidentAt: b.sentToPresidentAt?.toISOString() ?? null,
        presidentActionDeadline: b.presidentActionDeadline?.toISOString() ?? null,
        presidentActionDeadlineOnTurn: b.presidentActionDeadlineOnTurn ?? null,
      })),
      isPresident: true,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(async (request: Request) => {
  const response = await handleGET(request);
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return response;
});
