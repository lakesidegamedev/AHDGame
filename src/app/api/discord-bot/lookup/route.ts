import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { checkRateLimit, rateLimitResponse, BOT_READ_LIMITS } from "@/lib/api/rateLimit";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { findOfficeLabel } from "@/lib/api/discordBotLabels";
import { getDiscordAvatarUrl, toAbsoluteUploadUrl } from "@/lib/discord";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { buildCharacterHref } from "@/lib/utils/profileUrls";
import { partyUrl } from "@/lib/urls";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate, Election } from "@/lib/db/types/election";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { User } from "@/lib/db/types/user";
import { isPatreonActive, resolveVisibleProfileBorder } from "@/lib/db/types/patreon";
import type { CountryId } from "@/lib/constants/countries";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { usersCollection } from "@/lib/db/repositories/users";
import { investorRankingSnapshotsCollection } from "@/lib/db/repositories/investorRankingSnapshots";
import { runtimeConfig } from "@/lib/config/runtime";

const BASE_URL = runtimeConfig.publicBaseUrlOrDefault();

const characterProjection = {
  _id: 1,
  userId: 1,
  name: 1,
  bio: 1,
  countryId: 1,
  party: 1,
  homeState: 1,
  currentOffice: 1,
  politicalInfluence: 1,
  nationalInfluence: 1,
  favorability: 1,
  infamy: 1,
  "currencyBalances.campaign": 1,
  funds: 1,
  actions: 1,
  donorBaseLevel: 1,
  policies: 1,
  avatarUrl: 1,
  sequentialId: 1,
  createdAt: 1,
};

// GET /api/discord-bot/lookup — Returns full character profile data looked up by name or Discord ID.
// Auth: requireAdminOrApiKey
// Errors: 400, 401
export async function GET(request: Request) {
  try {
    if (!requireBotToken(request)) {
      return errorResponse(401, "Unauthorized");
    }

    const rateLimit = checkRateLimit(
      "discord-bot:lookup",
      BOT_READ_LIMITS.maxRequests,
      BOT_READ_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const url = new URL(request.url);
    const name = url.searchParams.get("name");
    const discordId = url.searchParams.get("discordId");

    if (!name && !discordId) {
      return errorResponse(400, "Must provide name or discordId");
    }

    const db = await getDb();

    let characters: Character[] = [];

    if (discordId) {
      // Find user by Discord ID, then their character
      const user = await usersCollection(db).findOne({ discordId }, { projection: { _id: 1 } });
      if (user) {
        const char = await charactersCollection(db).findOne(
          { userId: user._id },
          { projection: characterProjection }
        );
        if (char) characters = [char];
      }
    } else if (name) {
      // Search by character name (case-insensitive, partial match)
      characters = await charactersCollection(db)
        .find(
          {
            name: { $regex: escapeRegex(name), $options: "i" },
          },
          { projection: characterProjection }
        )
        .limit(5)
        .toArray();
    }

    if (characters.length === 0) {
      return NextResponse.json({ found: false, characters: [] });
    }

    // Fetch related data
    const stateIds = [...new Set(characters.map((c) => c.homeState))];
    const userIds = characters.map((c) => c.userId);

    const characterIds = characters.map((c) => c._id);

    type UserProjection = Pick<
      User,
      | "_id"
      | "discordId"
      | "discordUsername"
      | "discordAvatar"
      | "isBanned"
      | "patreonTier"
      | "patreonExpiresAt"
      | "patreonProfileBorder"
      | "patreonHighlightColor"
      | "role"
      | "isAdmin"
    >;

    // Build unique party lookups by countryId + sequentialId
    const partyLookups: { countryId: CountryId; sequentialId: number }[] = [];
    for (const char of characters) {
      if (char.party && char.party !== "independent") {
        const seqId = Number(char.party);
        if (!isNaN(seqId)) {
          partyLookups.push({
            countryId: (char.countryId ?? "US") as CountryId,
            sequentialId: seqId,
          });
        }
      }
    }

    const [parties, states, userDocs, activeCandidacies] = await Promise.all([
      partyLookups.length > 0
        ? politicalPartiesCollection(db)
            .find(
              {
                $or: partyLookups.map((l) => ({
                  countryId: l.countryId,
                  sequentialId: l.sequentialId,
                })),
              },
              { projection: { countryId: 1, sequentialId: 1, name: 1, color: 1 } }
            )
            .toArray()
        : Promise.resolve([]),
      statesCollection(db)
        .find({ _id: { $in: stateIds } }, { projection: { _id: 1, name: 1 } })
        .toArray(),
      usersCollection<UserProjection>(db)
        .find({ _id: { $in: userIds } })
        .project<UserProjection>({
          _id: 1,
          discordId: 1,
          discordUsername: 1,
          discordAvatar: 1,
          isBanned: 1,
          patreonTier: 1,
          patreonExpiresAt: 1,
          patreonProfileBorder: 1,
          patreonHighlightColor: 1,
          role: 1,
          isAdmin: 1,
        })
        .toArray(),
      electionCandidatesCollection(db)
        .find({ characterId: { $in: characterIds }, status: "active" })
        .toArray(),
    ]);

    // Look up the elections for active candidacies to get election type
    const activeElectionIds = (activeCandidacies as ElectionCandidate[]).map((c) => c.electionId);
    const activeElections =
      activeElectionIds.length > 0
        ? await electionsCollection<Pick<Election, "_id" | "electionType" | "state">>(db)
            .find(
              { _id: { $in: activeElectionIds } },
              { projection: { electionType: 1, state: 1 } }
            )
            .toArray()
        : [];
    type ElectionProjection = { _id: unknown; electionType: string; state: string };
    const electionMap = new Map(
      (activeElections as ElectionProjection[]).map((e) => [String(e._id), e])
    );

    // Key by countryId:sequentialId to handle same sequentialId in different countries
    const partyMap = new Map(
      (parties as PoliticalParty[]).map((p) => [`${p.countryId}:${p.sequentialId}`, p])
    );
    const stateMap = new Map((states as State[]).map((s) => [s._id, s]));
    const userMap = new Map((userDocs as UserProjection[]).map((u) => [u._id!.toString(), u]));
    const candidacyMap = new Map(
      (activeCandidacies as ElectionCandidate[]).map((c) => [c.characterId.toString(), c])
    );

    // CEO lookup - only query corps where these characters are CEO
    // This avoids scanning all corporations for a single profile lookup
    const corporations =
      characterIds.length > 0
        ? await corporationsCollection(db)
            .find({ ceoId: { $in: characterIds }, ceoVacant: { $ne: true } })
            .project<{
              _id: import("mongodb").ObjectId;
              name: string;
              ceoId: import("mongodb").ObjectId;
            }>({ _id: 1, name: 1, ceoId: 1 })
            .toArray()
        : [];

    // Build CEO map (characterId -> corp name)
    const ceoCorpMap = new Map<string, string>();
    for (const corp of corporations) {
      if (corp.ceoId) ceoCorpMap.set(corp.ceoId.toString(), corp.name);
    }

    // Get portfolio values and investor rankings from pre-computed snapshot
    // This is generated once per turn and avoids scanning all corporations
    const investorSnapshot = await investorRankingSnapshotsCollection(db).findOne({
      _id: "global",
    });

    const portfolioValues = new Map<string, number>();
    const investorRankMap = new Map<string, number>();

    if (investorSnapshot) {
      // Look up portfolio values for requested characters
      for (const charId of characterIds) {
        const charIdStr = charId.toString();
        const value = investorSnapshot.portfolioValues[charIdStr];
        if (value != null && value > 0) {
          portfolioValues.set(charIdStr, value);
        }
      }

      // Look up rankings for requested characters
      for (const ranking of investorSnapshot.rankings) {
        if (characterIds.some((id) => id.toString() === ranking.characterId)) {
          investorRankMap.set(ranking.characterId, ranking.rank);
        }
      }
    }

    const results = characters
      .filter((char) => {
        const user = userMap.get(char.userId.toString());
        return !user?.isBanned;
      })
      .map((char) => {
        const charCountryId = char.countryId ?? "US";
        const party = partyMap.get(`${charCountryId}:${char.party}`);
        const state = stateMap.get(char.homeState);
        const user = userMap.get(char.userId.toString());

        const candidacy = candidacyMap.get(char._id.toString());
        return {
          id: char._id.toString(),
          name: char.name,
          bio: char.bio ?? null,
          countryId: char.countryId ?? null,
          // Fallback to "Independent" if party not found (avoid numeric party names)
          party: party?.name ?? "Independent",
          partyId: char.party,
          partyColor: party?.color ?? "#666666",
          partyUrl:
            char.party !== "independent"
              ? `${BASE_URL}${partyUrl(char.countryId ?? "US", char.party)}`
              : null,
          state: state?.name ?? char.homeState,
          stateCode: char.homeState,
          stateUrl: `${BASE_URL}/state/${char.homeState}`,
          countryUrl: char.countryId ? `${BASE_URL}/country/${char.countryId}` : null,
          position: getOfficeLabel(char.currentOffice),
          officeType: char.currentOffice?.type ?? null,
          politicalInfluence: char.politicalInfluence ?? 0,
          nationalInfluence: char.nationalInfluence ?? 0,
          favorability: char.favorability ?? 50,
          infamy: char.infamy ?? 0,
          // LOCAL home-currency balance (canonical source of truth).
          funds: char.currencyBalances?.campaign ?? char.funds ?? 0,
          actions: char.actions ?? 0,
          donorBaseLevel: char.donorBaseLevel ?? 0,
          policies: char.policies ?? { economic: 0, social: 0 },
          // Absolutise relative upload paths so Discord embeds can fetch them
          // (locally-stored avatars are persisted as `/api/uploads/avatars/…`).
          avatarUrl: toAbsoluteUploadUrl(char.avatarUrl, BASE_URL),
          borderKey: resolveVisibleProfileBorder(user?.patreonProfileBorder, {
            tier: user?.patreonTier ?? null,
            isActive: isPatreonActive(user?.patreonTier ?? null, user?.patreonExpiresAt ?? null),
            isAdmin: Boolean(user?.role === "admin" || user?.isAdmin),
          }),
          tintColor: user?.patreonHighlightColor ?? null,
          discordAvatarUrl:
            user?.discordId && user?.discordAvatar
              ? getDiscordAvatarUrl(user.discordId, user.discordAvatar)
              : null,
          discordUsername: user?.discordUsername ?? null,
          profileUrl: `${BASE_URL}${buildCharacterHref(char)}`,
          createdAt: char.createdAt?.toISOString() ?? null,
          activeElection:
            candidacy && electionMap.has(candidacy.electionId.toString())
              ? {
                  electionId: candidacy.electionId.toString(),
                  electionType: electionMap.get(candidacy.electionId.toString())!.electionType,
                  /*
                   * Office-flavoured label (the bot renders this field with
                   * formatOfficeType, not formatElectionType). Undefined when
                   * the type has no config entry — snap races have none — so
                   * the bot's own fallback map still wins for those.
                   */
                  electionLabel: findOfficeLabel(
                    charCountryId as CountryId,
                    electionMap.get(candidacy.electionId.toString())!.electionType
                  ),
                  electionState: electionMap.get(candidacy.electionId.toString())!.state,
                  enteredAt: candidacy.enteredAt?.toISOString() ?? null,
                }
              : null,
          // Corporation & investment roles
          isCeo: ceoCorpMap.has(char._id.toString()),
          ceoOf: ceoCorpMap.get(char._id.toString()) ?? null,
          isInvestor: portfolioValues.has(char._id.toString()),
          portfolioValue: portfolioValues.get(char._id.toString()) ?? 0,
          investorRank: investorRankMap.get(char._id.toString()) ?? null,
        };
      });

    return NextResponse.json({ found: true, characters: results });
  } catch (error) {
    return handleRouteError(error);
  }
}
