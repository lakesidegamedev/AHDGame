import type { Character } from "@/lib/db/types/character";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { MAX_NATIONAL_CAMPAIGNERS } from "@/lib/parties/access";
import { canActAsChair } from "@/lib/parties/actingChair";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { Db } from "mongodb";
import { getGameTime } from "@/lib/time/gameTime";
import {
  getPartyTenure,
  STATE_LEADERSHIP_RELOCATION_DELAY_TURNS,
} from "@/lib/parties/leadershipTenure";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import type { Document } from "mongodb";
import { committeeProposalsCollection } from "@/lib/db/repositories/committeeProposals";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

/**
 * Membership + relocation-residency checks for the ids the chair is
 * adding. Returns an error response when a candidate fails, or null when
 * every candidate is clean.
 *
 * The relocation gate mirrors the state-leadership rule so the national chair
 * cannot re-grant, via a campaigner seat, the powers a fresh relocation is meant
 * to withhold. Admins skip it.
 */
async function validateCandidates(
  db: Db,
  party: PoliticalParty,
  countryId: CountryId,
  candidateIds: ObjectId[],
  currentTurn: number,
  options: { skipRelocationGate: boolean }
): Promise<NextResponse | null> {
  if (candidateIds.length === 0) return null;

  const characters = await charactersCollection(db)
    .find({ _id: { $in: candidateIds } })
    .project<Character>({ _id: 1, party: 1, countryId: 1, name: 1, lastRelocatedTurn: 1 })
    .toArray();
  if (characters.length !== candidateIds.length) {
    return errorResponse(400, "One or more campaigners are not valid characters");
  }

  const partySeqStr = String(party.sequentialId);
  const nonMember = characters.find((c) => c.party !== partySeqStr || c.countryId !== countryId);
  if (nonMember) {
    return errorResponse(400, `${nonMember.name} is not a current member of this party`);
  }

  if (options.skipRelocationGate) return null;

  const blocked = characters
    .map((c) => ({
      character: c,
      tenure: getPartyTenure(
        c.lastRelocatedTurn,
        currentTurn,
        STATE_LEADERSHIP_RELOCATION_DELAY_TURNS
      ),
    }))
    .find((entry) => !entry.tenure.eligible);
  if (blocked) {
    return errorResponse(
      403,
      `${blocked.character.name} relocated recently and can't be made a campaigner for ${blocked.tenure.turnsRemaining} more turn${blocked.tenure.turnsRemaining === 1 ? "" : "s"}.`,
      { extra: { turnsRemaining: blocked.tenure.turnsRemaining } }
    );
  }

  return null;
}

async function logCampaignerChange(
  db: Db,
  party: PoliticalParty,
  authUser: AuthUserWithCharacter,
  isAdmin: boolean,
  detail: string
): Promise<void> {
  await adminLogsCollection<Document>(db).insertOne({
    category: "system",
    action: "national_campaigners_changed",
    username: authUser.username,
    characterName: authUser.character?.name,
    adminUsername: isAdmin ? authUser.username : undefined,
    details: `National campaigners for ${party.name}: ${detail}.`,
    createdAt: new Date(),
  });
}

const campaignersSchema = z.object({
  campaignerIds: z
    .array(z.string().min(1))
    .max(MAX_NATIONAL_CAMPAIGNERS, `At most ${MAX_NATIONAL_CAMPAIGNERS} campaigners`),
});

/**
 * POST submits the chair's desired campaigner roster (up to
 * MAX_NATIONAL_CAMPAIGNERS).
 *
 * Dropped names are removed immediately (chair fires at will). Added names
 * become `campaignerAppointment` proposals confirmed by the National Committee
 * before seating, because campaigners carry NPP Management on top of Build Org.
 * The committee can strip a seated campaigner via `removeOfficeHolder`.
 *
 * Additions must resolve to a Character, be a current party member, be unique,
 * not already nominated, and fit the cap counting pending nominations. Chair or
 * acting VC only; admins bypass the committee.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const parsed = await parseJsonBody(request, campaignersSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) return errorResponse(404, "Party not found");

    // Chair authority — VC excluded while chair is seated, but acts as
    // chair when the chair slot is vacant (per the 2026-05-22 redesign).
    const isAdmin = authUser.isAdmin;
    if (!isAdmin && !canActAsChair(party, authUser.character._id)) {
      return errorResponse(
        403,
        "Only the party chair (or acting vice-chair when the chair seat is vacant) or an admin can assign campaigners"
      );
    }

    // Deduplicate input ids.
    const uniqueIds = Array.from(new Set(parsed.data.campaignerIds));
    if (uniqueIds.length !== parsed.data.campaignerIds.length) {
      return errorResponse(400, "Duplicate campaigner ids");
    }

    let requestedIds: ObjectId[];
    try {
      requestedIds = uniqueIds.map((id) => new ObjectId(id));
    } catch {
      return errorResponse(400, "Malformed campaigner id");
    }

    // Removals land immediately; additions become National Committee nominations
    // and only seat on a passing vote.
    const seated = party.campaignerIds ?? [];
    const keptIds = seated.filter((id) => requestedIds.some((r) => r.equals(id)));
    const removedIds = seated.filter((id) => !requestedIds.some((r) => r.equals(id)));
    const addedIds = requestedIds.filter((id) => !seated.some((s) => s.equals(id)));

    const { currentTurn } = await getGameTime();
    const now = new Date();

    // Admins bypass the committee — they seat the roster directly, as before.
    if (isAdmin) {
      const validation = await validateCandidates(db, party, countryId, addedIds, currentTurn, {
        skipRelocationGate: true,
      });
      if (validation) return validation;
      await politicalPartiesCollection(db).updateOne(
        { _id: party._id },
        { $set: { campaignerIds: requestedIds, updatedAt: now } }
      );
      await logCampaignerChange(db, party, authUser, true, `set to ${requestedIds.length}`);
      return NextResponse.json({
        ok: true,
        message: "Campaigners updated",
        campaignerIds: requestedIds.map((id) => id.toString()),
        pendingNominations: [],
      });
    }

    if (addedIds.length > 0) {
      const validation = await validateCandidates(db, party, countryId, addedIds, currentTurn, {
        skipRelocationGate: false,
      });
      if (validation) return validation;
    }

    // Cap check counts seats that will remain, plus nominations already in
    // flight, plus the new ones — otherwise a chair could queue five
    // nominations against three slots and let the resolver pick winners.
    const openNominations = await committeeProposalsCollection(db)
      .find({ partyId: party._id, status: "open", type: "campaignerAppointment" })
      .toArray();
    const openTargets = openNominations
      .map((p) => p.campaignerAppointment?.targetCharacterId)
      .filter((id): id is ObjectId => !!id);

    const alreadyNominated = addedIds.filter((id) => openTargets.some((t) => t.equals(id)));
    if (alreadyNominated.length > 0) {
      return errorResponse(
        409,
        "A nomination for that member is already before the National Committee"
      );
    }

    const projected = keptIds.length + openTargets.length + addedIds.length;
    if (projected > MAX_NATIONAL_CAMPAIGNERS) {
      return errorResponse(
        400,
        `That would put the party over ${MAX_NATIONAL_CAMPAIGNERS} campaigners once pending nominations are counted (${keptIds.length} seated, ${openTargets.length} awaiting confirmation).`
      );
    }

    if (removedIds.length > 0) {
      await politicalPartiesCollection(db).updateOne(
        { _id: party._id },
        { $set: { campaignerIds: keptIds, updatedAt: now } }
      );
    }

    const createdNominations: string[] = [];
    for (const targetId of addedIds) {
      const doc: Omit<CommitteeProposal, "_id"> = {
        type: "campaignerAppointment",
        status: "open",
        partyId: party._id,
        countryId: party.countryId,
        proposedBy: authUser.character._id,
        createdAtTurn: currentTurn,
        expiresAtTurn: currentTurn + 24,
        createdAt: now,
        updatedAt: now,
        proposingVotes: [],
        campaignerAppointment: { targetCharacterId: targetId },
      };
      const inserted = await committeeProposalsCollection(db).insertOne(doc as CommitteeProposal);
      createdNominations.push(inserted.insertedId.toString());
    }

    await logCampaignerChange(
      db,
      party,
      authUser,
      false,
      `${removedIds.length} removed, ${addedIds.length} nominated for committee confirmation`
    );

    return NextResponse.json({
      ok: true,
      message:
        addedIds.length > 0
          ? `Nominated ${addedIds.length} campaigner${addedIds.length === 1 ? "" : "s"} — the National Committee must confirm before they take the seat.`
          : "Campaigners updated",
      campaignerIds: keptIds.map((id) => id.toString()),
      pendingNominations: createdNominations,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
