import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { loadSavingsApyForCharacter } from "@/lib/api/savings/savingsApy";
import { turnsUntilSavingsCredit } from "@/lib/currency/rules/savingsInterest";
import { getCachedGameStateCore } from "@/lib/gameState";

// GET /api/character/savings — APY map (what each balance earns at its holder) and savings account flags for the active character
// Auth: requireBasicAuth
// Errors: 401, 404
async function handleGET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const [character, gameState] = await Promise.all([
      getCharacterByUserId(db, auth.user.userId),
      getCachedGameStateCore(),
    ]);

    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const apyByCurrency = await loadSavingsApyForCharacter(db, character);

    return NextResponse.json({
      apyByCurrency,
      savingsAccountsOpened: character.savingsAccountsOpened ?? {},
      savingsBalances: character.currencyBalances?.savings ?? {},
      interestEarned: character.currencyBalances?.interestEarned ?? {},
      savingsInterestEarnedLifetime: character.savingsInterestEarnedLifetime ?? 0,
      pendingInterest: character.currencyBalances?.pendingSavingsInterest ?? {},
      turnsUntilCredit: turnsUntilSavingsCredit(gameState?.currentTurn ?? 0),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
