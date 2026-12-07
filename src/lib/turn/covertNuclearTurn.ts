import { withSessionDb } from "@/lib/db/sessionDb";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { stepCovertProgram } from "@/lib/military/covertNuclear";
import { applyCovertCrackdown } from "@/lib/military/covertCrackdown";
import {
  getCovertNuclearProgramsCollection,
  emptyCovertNuclearProgram,
  putCovertNuclearProgram,
} from "@/lib/db/collections/covertNuclearPrograms";
import {
  debitAppropriation,
  getDefenseAppropriation,
  uncommittedFrom,
} from "@/lib/db/collections/defenseAppropriation";

// Re-exported from its new home so existing importers keep working.
export { CRACKDOWN_APPROVAL_HIT } from "@/lib/military/covertCrackdown";

export interface CovertNuclearTurnResult {
  spent: number;
  discovered: boolean;
}

const NOTHING: CovertNuclearTurnResult = { spent: 0, discovered: false };

/**
 * Advance covert funding after overt production. The programme and its guarded
 * appropriation debit commit together. Covert funding ignores the public
 * procurement pause, and discoveries use the shared crackdown path.
 */
async function applyCovertNuclearTurnInTransaction(
  db: Db,
  countryId: CountryId,
  turn: number
): Promise<CovertNuclearTurnResult> {
  // Never started: no doc, nothing funded, nothing built. Skip without a write
  // so the collection never grows a doc for a country that never opened it.
  const doc = await getCovertNuclearProgramsCollection(db).findOne({ _id: countryId });
  if (!doc || (doc.lastProcessedTurn ?? -1) >= turn) return NOTHING;
  const state = { ...emptyCovertNuclearProgram(countryId), ...doc };

  const pot = await getDefenseAppropriation(db, countryId);
  const available = Math.max(0, uncommittedFrom(pot));
  const roll = Math.random();
  let result = stepCovertProgram(state, available, roll);

  if (result.spent > 0) {
    // Guarded debit: a concurrent order between our read and this write makes
    // it return false, and the turn re-steps as an unfunded one instead of
    // minting progress the treasury never paid for.
    const paid = await debitAppropriation(db, countryId, result.spent);
    if (!paid) result = stepCovertProgram(state, 0, roll);
  }

  await putCovertNuclearProgram(db, {
    ...state,
    ...result.state,
    lastProcessedTurn: turn,
    _id: countryId,
  });

  if (result.discovered) {
    // Shared with the patron's intelligence service, which can reach the same
    // event by finding the programme and acting on it. See covertCrackdown.ts.
    await applyCovertCrackdown(db, countryId, turn);
  }

  return { spent: result.spent, discovered: result.discovered };
}

export async function applyCovertNuclearTurn(
  db: Db,
  countryId: CountryId,
  turn: number,
  hasActiveProgram?: boolean
): Promise<CovertNuclearTurnResult> {
  if (hasActiveProgram === false) return NOTHING;
  return withSessionDb(db, (tx) => applyCovertNuclearTurnInTransaction(tx, countryId, turn));
}
