/**
 * GET /api/whitehouse — President, Vice President, admin flags, official IDs for appoint
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { CountryId } from "@/lib/constants/countries";
import { getExecutiveTermsServed } from "@/lib/elections/executiveTermLimits";
import { resolvePresidentialCountry } from "@/lib/executive/presidentialCountry";
import { resolveExecutiveHolder } from "@/lib/elections/resolveExecutiveHolder";
import { getGameTime } from "@/lib/time/gameTime";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { executiveStatusPayload } from "@/lib/elections/rules/successionFill";
import { pastRealTimestampToLarpDate } from "@/lib/utils/formatters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

// GET /api/whitehouse — Returns the current President and Vice President details along with caller admin and president flags.
// Country-scoped via ?country= (default US) so any presidential country renders the surface.
// Auth: public
// Errors: 400
export async function GET(request: Request) {
  try {
    const countryId = resolvePresidentialCountry(request);
    if (!countryId) {
      return errorResponse(400, "Unknown country");
    }
    const db = await getDb();
    const authUser = await getAuthUser().catch(() => null);
    const gameTime = await getGameTime();
    // "since" badges show the in-game week the official was seated, not the
    // real-world date (turn length is config-tunable and games start in
    // different years, so real dates lie).
    const seatedGameDate = (electedAt: Date | undefined | null): string | null =>
      electedAt
        ? pastRealTimestampToLarpDate(
            electedAt,
            gameTime.currentTurn,
            gameTime.lastTurnProcessed,
            gameTime.startingYear,
            { preIterationTurns: gameTime.preIterationTurns }
          ) || null
        : null;

    const [presidentOfficial, vicePresidentOfficial, activeVpNomination, govFormation] =
      await Promise.all([
        electedOfficialsCollection(db).findOne({ countryId, officeType: "president" }),
        electedOfficialsCollection(db).findOne({ countryId, officeType: "vicePresident" }),
        cabinetNominationsCollection(db).findOne({
          countryId,
          positionId: "vicePresident",
          status: "active",
        }),
        getGovernmentFormationsCollection(db).findOne(
          { _id: countryId },
          { projection: { status: 1, caretaker: 1, succession: 1 } }
        ),
      ]);

    // Character-backed holders resolve below; NPP-backed holders (characterId
    // null, nppId set) fall through to the resolveExecutiveHolder branches.
    const presCharId = presidentOfficial?.characterId;
    const vpCharId = vicePresidentOfficial?.characterId;

    type ExecutiveInfo = {
      id: string;
      characterId: string;
      sequentialId?: number;
      characterName: string;
      party?: string;
      partyName?: string;
      partyColor?: string;
      partyLogoUrl?: string | null;
      homeState?: string | null;
      countryId?: CountryId;
      avatarUrl?: string;
      borderKey?: string | null;
      tintColor?: string | null;
      administrationStartDate?: string | null;
      /** In-game week + year the official was seated (e.g. "Week 23, 1991"). */
      administrationStartGameDate?: string | null;
      /** True when the seat is held by an NPP (non-player politician). */
      isNPP?: boolean;
    } | null;
    let president: ExecutiveInfo = null;
    let vicePresident: ExecutiveInfo = null;
    // Sitting president's current term (1-based): executiveTermsServed is
    // incremented at each seating (election win or succession), so the stored
    // count IS the term in progress. Drives the Term Clock's "TERM n OF x".
    let presidentCurrentTerm: number | null = null;

    if (presCharId) {
      const char = await charactersCollection(db).findOne(
        { _id: presCharId },
        {
          projection: {
            _id: 1,
            userId: 1,
            name: 1,
            party: 1,
            homeState: 1,
            countryId: 1,
            sequentialId: 1,
            avatarUrl: 1,
            executiveTermsServed: 1,
            "careerHistory.office.type": 1,
            "careerHistory.type": 1,
            "careerHistory.partyCountryId": 1,
          },
        }
      );
      if (char) {
        presidentCurrentTerm = Math.max(1, getExecutiveTermsServed(char, countryId));
        const charCountry: CountryId = char.countryId ?? countryId;
        const [party, borderMap] = await Promise.all([
          char.party
            ? politicalPartiesCollection(db).findOne(
                {
                  sequentialId: Number(char.party),
                  countryId: charCountry,
                },
                { projection: { name: 1, color: 1, logoUrl: 1 } }
              )
            : Promise.resolve(null),
          char.userId ? fetchBordersByUserIds(db, [char.userId]) : Promise.resolve(new Map()),
        ]);
        const border = char.userId ? borderMap.get(char.userId.toString()) : undefined;
        president = {
          id: presidentOfficial!._id.toString(),
          characterId: char._id.toString(),
          sequentialId: char.sequentialId,
          characterName: char.name,
          party: char.party,
          partyName: party?.name ?? char.party,
          partyColor: party?.color,
          partyLogoUrl: party?.logoUrl ?? null,
          homeState: char.homeState ?? null,
          countryId: charCountry,
          avatarUrl: char.avatarUrl,
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
          administrationStartDate: presidentOfficial!.electedAt?.toISOString() ?? null,
          administrationStartGameDate: seatedGameDate(presidentOfficial!.electedAt),
          isNPP: false,
          ...(presidentOfficial!.isActing ? { isActing: true } : {}),
        };
      }
    } else if (presidentOfficial?.nppId) {
      // NPP-backed president (characterId null) — resolve via the shared helper.
      const holder = await resolveExecutiveHolder(db, presidentOfficial);
      if (holder) {
        president = {
          id: presidentOfficial._id.toString(),
          characterId: "",
          sequentialId: holder.sequentialId,
          characterName: holder.characterName,
          party: holder.party,
          partyName: holder.partyName,
          partyColor: holder.partyColor,
          countryId: holder.countryId,
          avatarUrl: holder.avatarUrl,
          administrationStartDate: holder.administrationStartDate,
          administrationStartGameDate: seatedGameDate(presidentOfficial.electedAt),
          isNPP: true,
          ...(presidentOfficial.isActing ? { isActing: true } : {}),
        };
      }
    }

    if (vpCharId) {
      const char = await charactersCollection(db).findOne(
        { _id: vpCharId },
        {
          projection: {
            _id: 1,
            userId: 1,
            name: 1,
            party: 1,
            homeState: 1,
            countryId: 1,
            sequentialId: 1,
            avatarUrl: 1,
          },
        }
      );
      if (char) {
        const charCountry: CountryId = char.countryId ?? countryId;
        const [party, borderMap] = await Promise.all([
          char.party
            ? politicalPartiesCollection(db).findOne(
                {
                  sequentialId: Number(char.party),
                  countryId: charCountry,
                },
                { projection: { name: 1, color: 1, logoUrl: 1 } }
              )
            : Promise.resolve(null),
          char.userId ? fetchBordersByUserIds(db, [char.userId]) : Promise.resolve(new Map()),
        ]);
        const border = char.userId ? borderMap.get(char.userId.toString()) : undefined;
        vicePresident = {
          id: vicePresidentOfficial!._id.toString(),
          characterId: char._id.toString(),
          sequentialId: char.sequentialId,
          characterName: char.name,
          party: char.party,
          partyName: party?.name ?? char.party,
          partyColor: party?.color,
          partyLogoUrl: party?.logoUrl ?? null,
          homeState: char.homeState ?? null,
          countryId: charCountry,
          avatarUrl: char.avatarUrl,
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
          administrationStartDate: vicePresidentOfficial!.electedAt?.toISOString() ?? null,
          administrationStartGameDate: seatedGameDate(vicePresidentOfficial!.electedAt),
          isNPP: false,
        };
      }
    } else if (vicePresidentOfficial?.nppId) {
      const holder = await resolveExecutiveHolder(db, vicePresidentOfficial);
      if (holder) {
        vicePresident = {
          id: vicePresidentOfficial._id.toString(),
          characterId: "",
          sequentialId: holder.sequentialId,
          characterName: holder.characterName,
          party: holder.party,
          partyName: holder.partyName,
          partyColor: holder.partyColor,
          countryId: holder.countryId,
          avatarUrl: holder.avatarUrl,
          administrationStartDate: holder.administrationStartDate,
          administrationStartGameDate: seatedGameDate(vicePresidentOfficial.electedAt),
          isNPP: true,
        };
      }
    }

    const myCharacter = authUser
      ? await charactersCollection(db).findOne(
          { userId: new ObjectId(authUser.userId) },
          { projection: { _id: 1 } }
        )
      : null;
    const isPresident =
      !!presidentOfficial?.characterId &&
      !!myCharacter &&
      presidentOfficial.characterId.equals(myCharacter._id);
    const isVicePresident =
      !!vicePresidentOfficial?.characterId &&
      !!myCharacter &&
      vicePresidentOfficial.characterId.equals(myCharacter._id);

    // Check if user is a senator (needed for VP nomination voting controls)
    const isSenator = myCharacter
      ? !!(await electedOfficialsCollection(db).findOne({
          characterId: myCharacter._id,
          countryId,
          officeType: "senate",
        }))
      : false;

    // Build VP nomination payload, including the user's own vote if senator
    let vpNomination = null;
    if (activeVpNomination) {
      const myVoteKey = myCharacter?._id.toString() ?? "";
      const myVote =
        isSenator && myVoteKey
          ? ((activeVpNomination.votes?.[myVoteKey] as "for" | "against" | "abstain") ?? null)
          : null;
      vpNomination = {
        id: activeVpNomination._id.toString(),
        nomineeCharacterId: activeVpNomination.nomineeCharacterId?.toString() ?? null,
        nomineeCharacterName: activeVpNomination.nomineeCharacterName,
        nomineeParty: activeVpNomination.nomineeParty,
        status: activeVpNomination.status,
        votesFor: activeVpNomination.votesFor,
        votesAgainst: activeVpNomination.votesAgainst,
        votesAbstain: activeVpNomination.votesAbstain,
        votingEndsAt: activeVpNomination.votingEndsAt?.toISOString() ?? null,
        myVote,
      };
    }

    return NextResponse.json({
      president,
      vicePresident,
      presidentCurrentTerm,
      presidentOfficialId: presidentOfficial?._id?.toString() ?? null,
      vicePresidentOfficialId: vicePresidentOfficial?._id?.toString() ?? null,
      isAdmin: authUser?.isAdmin ?? false,
      isPresident,
      isVicePresident,
      isSenator,
      vpNomination,
      executiveStatus: executiveStatusPayload(govFormation, gameTime.currentTurn),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
