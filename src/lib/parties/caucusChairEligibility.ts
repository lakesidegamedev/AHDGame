import type { NextResponse } from "next/server";
import type { Db } from "mongodb";
import type { Document } from "mongodb";
import { errorResponse } from "@/lib/api/errors";
import { isInNewCharacterCooldown } from "@/lib/auth/newCharacterCooldown";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findCaucusBySlug } from "@/lib/db/caucusLookup";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { caucusChairElectionsCollection } from "@/lib/db/repositories/caucusChairElections";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Caucus } from "@/lib/db/types/caucus";
import type { CaucusChairElection } from "@/lib/db/types/caucusChairElection";
import type { Character } from "@/lib/db/types/character";
import { getLeadershipEligibility } from "@/lib/parties/leadershipTenure";
import { getCurrentTurn } from "@/lib/turn/currentTurn";

export interface CaucusChairContextOptions {
  code: string;
  id: string;
  slug: string;
  character: Character;
  membershipError: string;
  cooldownError: string;
  includeUnblockAt?: boolean;
  tenureActionLabel: string;
}

export type CaucusChairContextResult =
  | { ok: true; caucus: Caucus; election: CaucusChairElection }
  | { ok: false; response: NextResponse };

/**
 * Shared country/party/caucus resolution and cooldown/tenure eligibility gate
 * for caucus chair election enter and vote endpoints.
 */
export async function resolveEligibleCaucusChairContext(
  db: Db,
  opts: CaucusChairContextOptions
): Promise<CaucusChairContextResult> {
  const countryId = opts.code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return { ok: false, response: errorResponse(400, "Invalid country code") };
  }

  const party = await findPartyBySequentialId(db, opts.id, countryId);
  if (!party) {
    return { ok: false, response: errorResponse(404, "Party not found") };
  }
  const partyId = String(party.sequentialId);
  const resolved = await findCaucusBySlug(db, countryId, partyId, opts.slug);
  if (!resolved) {
    return { ok: false, response: errorResponse(404, "Caucus not found") };
  }
  const { caucus } = resolved;

  const membership = await caucusMembershipsCollection(db).findOne({
    caucusId: caucus._id,
    memberType: "character",
    memberId: opts.character._id,
    status: "active",
  });
  if (!membership) {
    return { ok: false, response: errorResponse(403, opts.membershipError) };
  }

  const election = await caucusChairElectionsCollection(db).findOne({
    caucusId: caucus._id,
    status: "voting",
  });
  if (!election) {
    return { ok: false, response: errorResponse(404, "No active caucus chair election found.") };
  }

  if (!election.founding) {
    const userDoc = await usersCollection<Document>(db).findOne(
      { _id: opts.character.userId },
      { projection: { createdAt: 1 } }
    );
    const cooldown = isInNewCharacterCooldown({
      userCreatedAt: userDoc?.createdAt ?? new Date(0),
      characterCreatedAt: opts.character.createdAt,
      partyJoinedAt: opts.character.partyJoinedAt,
      includePartyJoinedAt: false,
    });
    if (cooldown.blocked) {
      return {
        ok: false,
        response: errorResponse(
          403,
          opts.cooldownError,
          opts.includeUnblockAt
            ? { extra: { unblockAt: cooldown.unblockAt.toISOString() } }
            : undefined
        ),
      };
    }

    const currentTurn = await getCurrentTurn(db);
    const tenure = getLeadershipEligibility(opts.character, currentTurn, partyId);
    if (!tenure.eligible) {
      return {
        ok: false,
        response: errorResponse(
          403,
          `You must be a member of this party for ${tenure.turnsRemaining} more turn${tenure.turnsRemaining === 1 ? "" : "s"} before you can ${opts.tenureActionLabel}.`,
          { extra: { turnsRemaining: tenure.turnsRemaining } }
        ),
      };
    }
  }

  return { ok: true, caucus, election };
}
