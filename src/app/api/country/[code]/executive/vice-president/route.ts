/**
 * GET /api/country/[code]/executive/vice-president — VP office briefing.
 *
 * Returns the seated vice-president, the sitting president (target of the
 * Surrogate Address action), whether the viewer is the seated VP, and the
 * viewer's remaining self-serve action pool (player suggestion #67). Optional
 * auth — anyone can view the office; only the seated VP sees `isVicePresident`.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth"; // Optional auth — intentionally uses getAuthUser()
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { resolveExecutiveHolder } from "@/lib/elections/resolveExecutiveHolder";
import {
  VP_ACTIONS,
  VP_ACTION_CAP,
  VP_ACTION_RESET_HINT,
} from "@/lib/constants/vicePresidentActions";
import { officePoolTopUpStatus } from "@/lib/actions/officePoolTopUpRules";
import { getCurrentTurn } from "@/lib/currentTurn";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const db = await getDb();
    const authUser = await getAuthUser().catch(() => null);

    const [presidentOfficial, vicePresidentOfficial] = await Promise.all([
      electedOfficialsCollection(db).findOne({ countryId, officeType: "president" }),
      electedOfficialsCollection(db).findOne({ countryId, officeType: "vicePresident" }),
    ]);

    const [president, vicePresident] = await Promise.all([
      resolveExecutiveHolder(db, presidentOfficial),
      resolveExecutiveHolder(db, vicePresidentOfficial),
    ]);

    const myCharacter = authUser
      ? await charactersCollection(db).findOne(
          { userId: new ObjectId(authUser.userId) },
          { projection: { _id: 1, actions: 1 } }
        )
      : null;
    const isVicePresident =
      !!vicePresidentOfficial?.characterId &&
      !!myCharacter &&
      vicePresidentOfficial.characterId.equals(myCharacter._id);

    return NextResponse.json({
      countryId,
      president,
      vicePresident,
      isVicePresident,
      vpActionsRemaining: vicePresidentOfficial?.vpActionsRemaining ?? 0,
      actionCap: VP_ACTION_CAP,
      resetHint: VP_ACTION_RESET_HINT,
      actions: VP_ACTIONS,
      topUp: isVicePresident
        ? officePoolTopUpStatus(
            vicePresidentOfficial?.lastVpActionTopUpTurn,
            await getCurrentTurn(db),
            myCharacter?.actions
          )
        : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
