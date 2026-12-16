import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError } from "@/lib/api/errors";
import { charactersCollection } from "@/lib/db/repositories/characters";
// GET /api/moderator/resources/characters — List characters for resource grant UI.
// Auth: requireAdmin
// Errors: 403
export async function GET() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();

    const characters = await charactersCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            name: 1,
            party: 1,
            homeState: 1,
            actions: 1,
            "currencyBalances.campaign": 1,
            funds: 1,
          },
        }
      )
      .sort({ name: 1 })
      .toArray();

    const characterList = characters.map((char) => ({
      id: char._id.toString(),
      name: char.name,
      party: char.party,
      homeState: char.homeState,
      actions: char.actions,
      // LOCAL home-currency balance (canonical source of truth).
      funds: char.currencyBalances?.campaign ?? char.funds ?? 0,
    }));

    return NextResponse.json({
      characters: characterList,
      total: characterList.length,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
