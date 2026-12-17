// GET /api/country/[code]/executive/truces — the per-country bars on declaring war:
// live truces, and the alliance this country cannot fight inside.
//
// Read-only and not sensitive: a truce and a treaty roll are both public facts about
// two countries, and the declare-war panel needs them to state the bar rather than let
// a player discover it by being refused. Auth: any authenticated character.
// Errors: 400, 401, 404.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { listActiveTruces } from "@/lib/military/truce";
import { alliesOf, loadAllianceRoll } from "@/lib/military/allianceBar";
import { listWarDeclarationTargets } from "@/lib/military/warDeclarationTargets";

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const gs = await (
      await getGameStateCollection(db)
    ).findOne({ _id: "current" }, { projection: { currentTurn: 1 } });
    const currentTurn = gs?.currentTurn ?? 0;

    // The alliance roll is a second bar on the same picker, returned alongside the
    // truces so the panel resolves both in one round trip. `alliance` is null and
    // `allies` empty for a non-aligned country, which bars nothing.
    const [allianceRoll, truces, targets] = await Promise.all([
      loadAllianceRoll(db),
      listActiveTruces(db, countryId, currentTurn),
      listWarDeclarationTargets(db),
    ]);
    const { alliance, mates } = alliesOf(allianceRoll, countryId);

    return NextResponse.json({
      currentTurn,
      truces,
      alliance,
      allies: mates,
      targets: targets.filter((target) => target.countryId !== countryId),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
