import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { ScotusNomination, SupremeCourtSeat } from "@/lib/db/types/scotus";
import type { NPP } from "@/lib/db/types/npp";
import { createNPP } from "@/lib/npp/generator";
import { getGameTime } from "@/lib/time/gameTime";
import { DISCORD_COLORS, sendCountryGameEvent } from "@/lib/discordWebhooks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";
import { recordAudit } from "@/lib/audit/recordAudit";
import { computeJusticeIdeology } from "@/lib/scotus/ideology";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

const VOTING_DURATION_HOURS = 24;
const VOTING_DURATION_MS = VOTING_DURATION_HOURS * 60 * 60 * 1000;

export interface NominateJusticeParams {
  countryId: "US";
  seatNumber: number;
  proposedByPresidentId: ObjectId;
  proposedByPresidentName: string;
  /** Existing player character path (no eligibility restriction). */
  nomineeCharacterId?: ObjectId;
  /** Existing NPP path (direct selection via searchable picker). */
  nomineeNppId?: ObjectId;
  /**
   * Generated NPP "legal scholar" path (per #3598, no eligibility restriction).
   * Party affiliation is the president's choice — reuses the existing
   * NPP-generation machinery (`createNPP`, party position + random variance)
   * exactly as any other NPP candidate is generated. The resulting Justice
   * Ideology is computed later from the NPP's own generated values, never
   * from the president's own position.
   */
  generateNppLegalScholar?: { party: string };
  /** RP-mode only: immediately seats the nominee without a Senate wait, with audit log. */
  rpInstantConfirm?: boolean;
}

export type NominateJusticeResult =
  | { ok: true; nominationId: ObjectId; nomineeName: string; instantConfirmed?: boolean }
  | { ok: false; error: string };

/**
 * Create a SCOTUS nomination for a vacant seat. Mirrors the cabinet-nomination
 * proposal flow (`POST /api/whitehouse/cabinet/nominations`) — same 24-hour
 * voting window keyed off the game clock — extended to also accept a
 * generated NPP nominee, which cabinet nominations don't support today.
 */
export async function createJusticeNomination(
  db: Db,
  params: NominateJusticeParams
): Promise<NominateJusticeResult> {
  const seat = await supremeCourtSeatsCollection(db).findOne({
    countryId: params.countryId,
    seatNumber: params.seatNumber,
  });
  if (!seat) return { ok: false, error: "Unknown seat" };
  if (seat.justiceCharacterId || seat.justiceNppId || seat.justiceMode === "historical") {
    return { ok: false, error: "Seat is not vacant" };
  }

  const existingActive = await scotusNominationsCollection(db).findOne({
    countryId: params.countryId,
    seatNumber: params.seatNumber,
    status: "active",
  });
  if (existingActive) {
    return { ok: false, error: "An active nomination for this seat already exists" };
  }

  const now = new Date();
  let nomineeMode: "character" | "npp";
  let nomineeCharacterId: ObjectId | null = null;
  let nomineeNppId: ObjectId | null = null;
  let nomineeName: string;
  let nomineeParty: string | undefined;
  let nomineeAvatarUrl: string | undefined;

  if (params.nomineeCharacterId) {
    const nominee = await charactersCollection(db).findOne({ _id: params.nomineeCharacterId });
    if (!nominee) return { ok: false, error: "Nominee character not found" };
    if (nominee.countryId !== params.countryId) {
      return { ok: false, error: "Nominee must be a politician of this country" };
    }
    nomineeMode = "character";
    nomineeCharacterId = nominee._id;
    nomineeName = nominee.name;
    nomineeParty = nominee.party;
    nomineeAvatarUrl = nominee.avatarUrl;
  } else if (params.nomineeNppId) {
    const npp = await nppsCollection(db).findOne({ _id: params.nomineeNppId });
    if (!npp) return { ok: false, error: "Nominee NPP not found" };
    if (npp.countryId !== params.countryId) {
      return { ok: false, error: "Nominee NPP must belong to this country" };
    }
    nomineeMode = "npp";
    nomineeNppId = npp._id;
    nomineeName = npp.name;
    nomineeParty = npp.party;
    nomineeAvatarUrl = npp.avatarUrl;
  } else if (params.generateNppLegalScholar) {
    // Reuses the existing NPP-generation machinery as-is (party position +
    // random variance) — see src/lib/npp/generator.ts `generatePolicyPositions`.
    // targetOffice: null keeps this NPP out of election-candidate pools.
    const npp = await createNPP({
      state: "",
      party: params.generateNppLegalScholar.party,
      countryId: params.countryId,
      targetOffice: null,
      quality: 0,
    });
    nomineeMode = "npp";
    nomineeNppId = npp._id;
    nomineeName = npp.name;
    nomineeParty = npp.party;
    nomineeAvatarUrl = npp.avatarUrl;
  } else {
    return { ok: false, error: "Must supply either nomineeCharacterId or generateNppLegalScholar" };
  }

  const gameTimeForVote = await getGameTime();
  const votingEndsAt = new Date(gameTimeForVote.effectiveNow.getTime() + VOTING_DURATION_MS);
  const votingEndsOnTurn = gameTimeForVote.currentTurn + VOTING_DURATION_HOURS;

  const status = params.rpInstantConfirm ? "confirmed" : "active";
  const nomination: Omit<ScotusNomination, "_id"> = {
    countryId: params.countryId,
    seatNumber: params.seatNumber,
    nomineeMode,
    nomineeCharacterId,
    nomineeNppId,
    nomineeName,
    nomineeParty,
    proposedByPresidentId: params.proposedByPresidentId,
    proposedByPresidentName: params.proposedByPresidentName,
    status,
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    votingStartedAt: now,
    votingEndsAt: params.rpInstantConfirm ? now : votingEndsAt,
    votingEndsOnTurn: params.rpInstantConfirm ? gameTimeForVote.currentTurn : votingEndsOnTurn,
    ...(params.rpInstantConfirm ? { confirmedAt: now } : {}),
    proposedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  const result = await scotusNominationsCollection(db).insertOne({
    _id: new ObjectId(),
    ...nomination,
  } as ScotusNomination);

  if (params.rpInstantConfirm) {
    const personal = (await loadNomineePersonalPositions(db, nomination)) ?? {
      economic: 0,
      social: 0,
    };
    const partyDoc = nomineeParty
      ? await politicalPartiesCollection(db).findOne(
          { countryId: params.countryId, id: nomineeParty },
          { projection: { economicPosition: 1, socialPosition: 1 } }
        )
      : null;
    const ideology = computeJusticeIdeology(personal, {
      economicPosition: partyDoc?.economicPosition ?? 0,
      socialPosition: partyDoc?.socialPosition ?? 0,
    });
    await supremeCourtSeatsCollection(db).updateOne(
      { _id: seat._id },
      {
        $set: {
          justiceMode: nomineeMode,
          justiceCharacterId: nomineeCharacterId,
          justiceNppId: nomineeNppId,
          justiceName: nomineeName,
          justiceParty: nomineeParty ?? null,
          economicLean: ideology.economicLean,
          socialLean: ideology.socialLean,
          seatedAt: now,
          seatedAtTurn: gameTimeForVote.currentTurn,
          vacantSinceTurn: null,
          vacancyReminderStage: null,
          isDivergent: true,
          updatedAt: now,
        },
      }
    );
    recordAudit({
      source: "api",
      phase: "scotus.nominate",
      action: "scotus.rp_instant_confirm",
      category: "governance",
      outcome: "ok",
      actor: {
        kind: "player",
        characterId: params.proposedByPresidentId,
        name: params.proposedByPresidentName,
      },
      subject: {
        type: "scotusSeat",
        id: String(params.seatNumber),
        name: `Seat ${params.seatNumber}`,
      },
      counterparty: {
        type: nomineeMode,
        id: nomineeNppId ?? nomineeCharacterId ?? undefined,
        name: nomineeName,
      },
      delta: [{ field: "justiceName", before: null, after: nomineeName }],
    });
  }

  sendCountryGameEvent("US", {
    title: params.rpInstantConfirm ? "Supreme Court Appointment (RP)" : "Supreme Court Nomination",
    description: params.rpInstantConfirm
      ? `**${nomineeName}** was immediately seated on Seat ${params.seatNumber} of the Supreme Court by President ${params.proposedByPresidentName} (RP mode instant slot).`
      : `**${nomineeName}** has been nominated for Seat ${params.seatNumber} of the Supreme Court by President ${params.proposedByPresidentName}.`,
    color: DISCORD_COLORS.scotusRuling,
    fields: [
      {
        name: "Status",
        value: params.rpInstantConfirm
          ? "Seated (RP instant slot)"
          : "Awaiting Senate confirmation",
        inline: true,
      },
    ],
    ...(nomineeAvatarUrl ? { thumbnail: { url: nomineeAvatarUrl } } : {}),
  }).catch(() => {});

  return {
    ok: true,
    nominationId: result.insertedId,
    nomineeName,
    instantConfirmed: Boolean(params.rpInstantConfirm),
  };
}

/** Fetch the nominee's personal PolicyPositions + party, for ideology computation at confirmation. */
export async function loadNomineePersonalPositions(
  db: Db,
  nomination: Pick<ScotusNomination, "nomineeMode" | "nomineeCharacterId" | "nomineeNppId">
): Promise<{ economic: number; social: number } | null> {
  if (nomination.nomineeMode === "character" && nomination.nomineeCharacterId) {
    const character = await charactersCollection(db).findOne({
      _id: nomination.nomineeCharacterId,
    });
    return character?.policies ?? null;
  }
  if (nomination.nomineeMode === "npp" && nomination.nomineeNppId) {
    const npp = await nppsCollection(db).findOne({ _id: nomination.nomineeNppId });
    return npp?.policies ?? null;
  }
  return null;
}
