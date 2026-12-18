import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { User } from "@/lib/db/types/user";
import { ObjectId, type Filter } from "mongodb";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";

const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 10;
const MAX_QUERY_LENGTH = 100;
const MAX_QUERY_STRING_LENGTH = 8192;
const MAX_EXCLUSIONS = 100;
const MAX_ACCOUNT_MATCHES = 100;

const characterProjection = {
  _id: 1,
  userId: 1,
  name: 1,
  party: 1,
  homeState: 1,
  avatarUrl: 1,
  currentOffice: 1,
} as const;
const userProjection = {
  _id: 1,
  username: 1,
  discordUsername: 1,
  discordId: 1,
  discordAvatar: 1,
  isBanned: 1,
} as const;
const characterSort = { name: 1, _id: 1 } as const;

type SearchCharacter = Pick<Character, keyof typeof characterProjection>;
type SearchUser = Pick<User, keyof typeof userProjection>;

function searchLimit(raw: string | null): number {
  const digits = raw?.trim();
  if (!digits || Array.from(digits).some((digit) => digit < "0" || digit > "9"))
    return DEFAULT_LIMIT;
  const limit = Number(digits);
  return limit > 0 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    if (url.search.length > MAX_QUERY_STRING_LENGTH)
      return errorResponse(400, "Search parameters are too long");

    const { searchParams } = url;
    const query = searchParams.get("q");
    if (query && query.length > MAX_QUERY_LENGTH)
      return errorResponse(400, "Search query is too long");

    const excluded = searchParams.getAll("exclude").flatMap((value) => value.split(","));
    if (excluded.length > MAX_EXCLUSIONS) return errorResponse(400, "Too many excluded characters");

    if (!query || query.length < 2) return NextResponse.json({ results: [] });

    const limit = searchLimit(searchParams.get("limit"));
    const party = searchParams.get("party");
    const countryId = searchParams.get("countryId");
    const excludedIds = excluded.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const filters: Filter<Character> = {
      ...(party ? { party } : {}),
      ...(countryId ? { countryId: countryId as Character["countryId"] } : {}),
    };
    const match = { $regex: escapeRegex(query), $options: "i" };

    const db = await getDb();
    const characters = charactersCollection(db);
    const users = usersCollection(db);
    const [nameMatches, accountMatches] = await Promise.all([
      characters
        .find<SearchCharacter>(
          {
            ...filters,
            name: match,
            ...(excludedIds.length ? { _id: { $nin: excludedIds } } : {}),
          },
          { projection: characterProjection }
        )
        .sort(characterSort)
        .limit(limit)
        .toArray(),
      users
        .find<Pick<User, "_id">>(
          {
            $or: [{ username: match }, { discordUsername: match }],
            isBanned: { $ne: true },
          },
          { projection: { _id: 1 } }
        )
        .sort({ _id: 1 })
        .limit(MAX_ACCOUNT_MATCHES)
        .toArray(),
    ]);

    const linkedMatches = accountMatches.length
      ? await characters
          .find<SearchCharacter>(
            {
              ...filters,
              userId: { $in: accountMatches.map((user) => user._id) },
              _id: { $nin: [...excludedIds, ...nameMatches.map((character) => character._id)] },
            },
            { projection: characterProjection }
          )
          .sort(characterSort)
          .limit(limit)
          .toArray()
      : [];

    const candidates = [...nameMatches, ...linkedMatches];
    const userIds = candidates.flatMap((character) => (character.userId ? [character.userId] : []));
    const accounts = userIds.length
      ? await users
          .find<SearchUser>({ _id: { $in: userIds } }, { projection: userProjection })
          .toArray()
      : [];
    const userMap = new Map(accounts.map((user) => [user._id.toString(), user]));
    const results = candidates
      .filter((character) => !userMap.get(character.userId?.toString())?.isBanned)
      .slice(0, limit)
      .map((character) => {
        const user = userMap.get(character.userId?.toString());
        return {
          id: character._id.toString(),
          userId: character.userId?.toString() ?? null,
          name: character.name,
          username: user?.username ?? null,
          discordUsername: user?.discordUsername ?? null,
          party: character.party,
          homeState: character.homeState,
          avatarUrl: resolveCharacterAvatarUrl(character, user) ?? undefined,
          currentOffice: character.currentOffice ? getOfficeLabel(character.currentOffice) : null,
        };
      });

    return NextResponse.json({ results });
  } catch (error) {
    return handleRouteError(error);
  }
}
