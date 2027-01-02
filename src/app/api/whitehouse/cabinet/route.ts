/**
 * GET /api/whitehouse/cabinet — Cabinet members, pending nominations, positions
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { UnifiedCabinetMember } from "@/lib/db/types/unifiedCabinetMember";
import { bulkFetchCharacterNames } from "@/lib/db/characterLookup";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { getCabinetPositionGroup, getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { resolveCabinetRoster } from "@/lib/cabinet/rosterEra";
import { getManuallyEnabledSeats } from "@/lib/cabinet/liveGameYear";
import { getLiveGameYear } from "@/lib/cabinet/liveGameYear";
import { getPartyHex } from "@/lib/utils/politics";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { getCachedGameStateCore } from "@/lib/gameState";
import {
  actingAppointmentsEnabled,
  senateConfirmsCabinet,
} from "@/lib/cabinet/actingEligibility";
import { ACTING_TENURE_TURNS } from "@/lib/cabinet/actingScope";
import { getActingChargesCollection } from "@/lib/db/collections/actingAppointmentCharges";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import {
  describeLastNomination,
  lastNominationOutcomes,
  type ClosedNominationInput,
} from "@/lib/cabinet/lastNominationOutcome";

// GET /api/whitehouse/cabinet — Returns all cabinet positions with current members, pending nominations, and the caller's senator/president status.
// Country-scoped via ?country= (default US).
// Auth: public
// Errors: 400
export async function GET(request: Request) {
  try {
    const countryId = resolvePresidentialCountry(request);
    const senateVote = countryId !== null && senateConfirmsCabinet(countryId);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    const db = await getDb();
    const authUser = await getAuthUser().catch(() => null);

    const [
      cabinetMembers,
      nominations,
      closedNominations,
      presidentOfficial,
      myCharacter,
      parties,
    ] = await Promise.all([
      cabinetMembersCollection<UnifiedCabinetMember>(db).find({ countryId }).toArray(),
      cabinetNominationsCollection(db)
        .find({ countryId, status: { $in: ["active", "proposed"] } })
        .sort({ proposedAt: -1 })
        .toArray(),
      cabinetNominationsCollection(db)
        .find({ countryId, status: { $in: ["rejected", "withdrawn"] } })
        .project({
          positionId: 1,
          nomineeCharacterName: 1,
          status: 1,
          votesFor: 1,
          votesAgainst: 1,
          votingEndsOnTurn: 1,
          proposedAt: 1,
        })
        .sort({ proposedAt: -1 })
        .limit(500)
        .toArray(),
      electedOfficialsCollection(db).findOne({
        countryId,
        officeType: "president",
        characterId: { $ne: null },
      }),
      authUser
        ? charactersCollection(db).findOne(
            { userId: new ObjectId(authUser.userId) },
            { projection: { _id: 1 } }
          )
        : Promise.resolve(null),
      politicalPartiesCollection(db)
        .find({ countryId }, { projection: { sequentialId: 1, name: 1, color: 1, logoUrl: 1 } })
        .toArray(),
    ]);

    // Build party lookup map using composite key for safety
    const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

    // Fetch character data for avatar URLs and borders. NPP caretaker seats (V2.1) have a
    // null characterId, so filter them out before the character lookup.
    const characterIds = cabinetMembers
      .map((m) => m.characterId)
      .filter((id): id is NonNullable<typeof id> => !!id);
    const [charMap, borderChars] = await Promise.all([
      bulkFetchCharacterNames(db, characterIds, { includeAvatar: true }),
      characterIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: characterIds } }, { projection: { _id: 1, userId: 1 } })
            .toArray()
        : Promise.resolve([]),
    ]);
    const borderByUserId = await fetchBordersByUserIds(
      db,
      borderChars.map((c) => c.userId).filter((u): u is NonNullable<typeof u> => Boolean(u))
    );
    const borderByCharId = new Map(
      borderChars
        .filter((c) => c.userId)
        .map((c) => [c._id.toString(), borderByUserId.get(c.userId!.toString())])
    );

    const senatorOfficial = myCharacter
      ? await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          countryId,
          officeType: "senate",
        })
      : null;

    const isPresident =
      !!presidentOfficial?.characterId &&
      !!myCharacter &&
      presidentOfficial.characterId.equals(myCharacter._id);
    const isSenator = !!senatorOfficial;

    // Which seats this President has already spent their acting appointment
    // on, this presidency. Only loaded where the mechanic applies at all.
    const gameState = await getCachedGameStateCore(db);
    const currentTurn = gameState?.currentTurn ?? 1;
    const spentChargePositions = new Set<string>();
    if (actingAppointmentsEnabled(countryId) && presidentOfficial?.characterId) {
      const charges = await getActingChargesCollection(db)
        .find({
          countryId,
          presidentCharacterId: presidentOfficial.characterId,
          presidencyStartedAt: presidentOfficial.electedAt ?? null,
        })
        .toArray();
      for (const charge of charges) spentChargePositions.add(charge.positionId);
    }

    const memberByPosition = new Map(cabinetMembers.map((m) => [m.positionId, m]));
    const nominationByPosition = new Map(nominations.map((n) => [n.positionId, n]));
    const lastOutcomeByPosition = lastNominationOutcomes(
      closedNominations as ClosedNominationInput[]
    );
    const myCharId = myCharacter?._id.toString();

    // The viewer's own seat, if they hold one. Drives the roster's Resign action,
    // which is the holder's alone; the President's Fire stays separate.
    const myPositionId =
      myCharacter != null
        ? (cabinetMembers.find((member) => member.characterId?.equals(myCharacter._id))
            ?.positionId ?? null)
        : null;

    const positions = resolveCabinetRoster(
      getCabinetPositions(countryId),
      await getLiveGameYear(db),
      await getManuallyEnabledSeats(db)
    ).map((pos) => {
      const member = memberByPosition.get(pos.id);
      const nomination = nominationByPosition.get(pos.id);
      const myVote = nomination && myCharId ? (nomination.votes?.[myCharId] ?? null) : null;
      return {
        id: pos.id,
        name: pos.name,
        order: pos.order,
        // Policy bucket for the grouped roster table on the executive page.
        group: getCabinetPositionGroup(countryId, pos.id),
        // Seats the President fills alone (US Chief of Staff), or every seat
        // in a country whose upper chamber cannot confirm anyone: no Senate
        // vote, no place in the line of succession there.
        appointedWithoutConfirmation: !senateVote || pos.appointedWithoutConfirmation === true,
        outsideSuccession: pos.outsideSuccession === true,
        member: member
          ? {
              // NPP caretaker seats (V2.1) have a null characterId — surface the
              // NPP instead so the cabinet page renders the seat as filled.
              characterId: member.characterId?.toString() ?? null,
              isNPP: member.isNPP ?? false,
              nppId: member.nppId?.toString() ?? null,
              sequentialId: member.characterId
                ? charMap.get(member.characterId.toString())?.sequentialId
                : undefined,
              characterName: member.characterName,
              party: member.party,
              partyName:
                member.party === "independent"
                  ? "Independent"
                  : (partyMap.get(member.party ?? "")?.name ?? member.party ?? "Unknown"),
              partyColor:
                member.party === "independent"
                  ? "#6B7280"
                  : getPartyHex(member.party ?? "", partyMap.get(member.party ?? "")?.color),
              partyLogoUrl:
                member.party === "independent"
                  ? null
                  : (partyMap.get(member.party ?? "")?.logoUrl ?? null),
              avatarUrl: member.characterId
                ? charMap.get(member.characterId.toString())?.avatarUrl
                : undefined,
              borderKey: member.characterId
                ? (borderByCharId.get(member.characterId.toString())?.borderKey ?? null)
                : null,
              tintColor: member.characterId
                ? (borderByCharId.get(member.characterId.toString())?.tintColor ?? null)
                : null,
              // Use `acting`, not `isNPP`: `isNPP` hides genuine acting holders and mislabels NPP-held seats. `isNPP` is reported separately above.
              acting: member.acting === true,
              actingExpiresOnTurn: member.actingExpiresOnTurn ?? null,
              confirmedAt: (member.confirmedAt ?? member.createdAt).toISOString(),
            }
          : null,
        nomination: nomination
          ? {
              id: nomination._id.toString(),
              nomineeCharacterId: nomination.nomineeCharacterId?.toString() ?? null,
              nomineeNppId: nomination.nomineeNppId?.toString() ?? null,
              nomineeMode: nomination.nomineeMode ?? "character",
              nomineeCharacterName: nomination.nomineeCharacterName,
              nomineeParty: nomination.nomineeParty,
              nomineePartyName:
                nomination.nomineeParty === "independent"
                  ? "Independent"
                  : (partyMap.get(nomination.nomineeParty ?? "")?.name ??
                    nomination.nomineeParty ??
                    "Unknown"),
              nomineePartyColor:
                nomination.nomineeParty === "independent"
                  ? "#6B7280"
                  : getPartyHex(
                      nomination.nomineeParty ?? "",
                      partyMap.get(nomination.nomineeParty ?? "")?.color
                    ),
              status: nomination.status,
              votesFor: nomination.votesFor,
              votesAgainst: nomination.votesAgainst,
              votesAbstain: nomination.votesAbstain,
              votingEndsAt: nomination.votingEndsAt?.toISOString() ?? null,
              myVote,
            }
          : null,
        // Why a vacant seat is still vacant: the latest closed nomination.
        lastNominationNote:
          !member && !nomination && lastOutcomeByPosition.has(pos.id)
            ? describeLastNomination(lastOutcomeByPosition.get(pos.id)!)
            : null,
        // Whether this President has already spent their one acting
        // appointment for this seat. Drives the disabled state on the appoint
        // control, so the rule is visible before it is hit.
        actingChargeSpent: spentChargePositions.has(pos.id),
      };
    });

    return NextResponse.json({
      positions,
      isPresident,
      isSenator,
      myPositionId,
      isAdmin: authUser?.isAdmin ?? false,
      currentTurn,
      actingEnabled: actingAppointmentsEnabled(countryId),
      actingTenureTurns: ACTING_TENURE_TURNS,
      senateConfirmsCabinet: senateVote,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
