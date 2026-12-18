import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { GET } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/repositories/characters", () => ({ charactersCollection: vi.fn() }));
vi.mock("@/lib/db/repositories/users", () => ({ usersCollection: vi.fn() }));

const findCharacters = vi.fn();
const findUsers = vi.fn();

function cursor(rows: unknown[] = []) {
  return {
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    toArray: vi.fn().mockResolvedValue(rows),
  };
}

function search(params: Record<string, string>) {
  return GET(
    new Request(`https://example.com/api/characters/search?${new URLSearchParams(params)}`)
  );
}

describe("character search", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(charactersCollection).mockReturnValue({
      find: findCharacters,
    } as unknown as ReturnType<typeof charactersCollection>);
    vi.mocked(usersCollection).mockReturnValue({ find: findUsers } as unknown as ReturnType<
      typeof usersCollection
    >);
    findCharacters.mockImplementation(() => cursor());
    findUsers.mockImplementation(() => cursor());
  });

  it.each([
    ["1", 1],
    [" 2 ", 2],
    ["0004", 4],
    ["10", 10],
    ["9999", 10],
    ["0", 3],
    ["-3", 3],
    ["2.7", 3],
    ["8items", 3],
    ["1e2", 3],
    ["", 3],
  ])("converts limit %j to a bounded positive integer", async (limit, expected) => {
    const names = cursor();
    findCharacters.mockReturnValueOnce(names);
    expect((await search({ q: "an", limit })).status).toBe(200);
    expect(names.limit).toHaveBeenCalledExactlyOnceWith(expected);
  });

  const oversizedParams: Record<string, string>[] = [
    { q: "a".repeat(101) },
    { q: "an", exclude: Array.from({ length: 101 }, () => "invalid").join(",") },
    { q: "an", exclude: "z".repeat(8192) },
  ];
  it.each(oversizedParams)(
    "rejects oversized parameters before querying MongoDB",
    async (params) => {
      expect((await search(params)).status).toBe(400);
      expect(getDb).not.toHaveBeenCalled();
    }
  );

  it("applies the same filters to both match sources and returns only projected DTO fields", async () => {
    const nameAccount = new ObjectId();
    const linkedAccount = new ObjectId();
    const bannedAccount = new ObjectId();
    const excluded = new ObjectId();
    const nameMatch = {
      _id: new ObjectId(),
      userId: nameAccount,
      name: "Ann Brown",
      party: "1",
      homeState: "TX",
      avatarUrl: "/ann.png",
      currentOffice: { type: "governor", state: "TX" },
      politicalInfluence: 100,
    };
    const bannedMatch = {
      ...nameMatch,
      _id: new ObjectId(),
      userId: bannedAccount,
      name: "Ann Gray",
    };
    const linkedMatch = {
      _id: new ObjectId(),
      userId: linkedAccount,
      name: "Ada West",
      party: "1",
      homeState: "TX",
    };
    const names = cursor([nameMatch, bannedMatch]);
    const linked = cursor([linkedMatch]);
    const matchedAccounts = cursor([{ _id: nameAccount }, { _id: linkedAccount }]);
    findCharacters.mockReturnValueOnce(names).mockReturnValueOnce(linked);
    findUsers.mockReturnValueOnce(matchedAccounts).mockReturnValueOnce(
      cursor([
        { _id: nameAccount, username: "annd", email: "private@example.com" },
        { _id: linkedAccount, username: "awest", discordUsername: "ann.gamer" },
        { _id: bannedAccount, username: "banned", isBanned: true },
      ])
    );

    const response = await search({
      q: "ann",
      limit: "2",
      party: "1",
      countryId: "US",
      exclude: excluded.toString(),
    });
    const match = { $regex: "ann", $options: "i" };
    const projection = {
      _id: 1,
      userId: 1,
      name: 1,
      party: 1,
      homeState: 1,
      avatarUrl: 1,
      currentOffice: 1,
    };
    expect(findCharacters).toHaveBeenNthCalledWith(
      1,
      { name: match, party: "1", countryId: "US", _id: { $nin: [excluded] } },
      { projection }
    );
    expect(findCharacters).toHaveBeenNthCalledWith(
      2,
      {
        party: "1",
        countryId: "US",
        userId: { $in: [nameAccount, linkedAccount] },
        _id: { $nin: [excluded, nameMatch._id, bannedMatch._id] },
      },
      { projection }
    );
    expect(names.sort).toHaveBeenCalledExactlyOnceWith({ name: 1, _id: 1 });
    expect(linked.sort).toHaveBeenCalledExactlyOnceWith({ name: 1, _id: 1 });
    expect(linked.limit).toHaveBeenCalledExactlyOnceWith(2);
    expect(findUsers).toHaveBeenNthCalledWith(
      1,
      { $or: [{ username: match }, { discordUsername: match }], isBanned: { $ne: true } },
      { projection: { _id: 1 } }
    );
    expect(matchedAccounts.sort).toHaveBeenCalledExactlyOnceWith({ _id: 1 });
    expect(matchedAccounts.limit).toHaveBeenCalledExactlyOnceWith(100);
    expect(findUsers).toHaveBeenNthCalledWith(
      2,
      { _id: { $in: [nameAccount, bannedAccount, linkedAccount] } },
      {
        projection: {
          _id: 1,
          username: 1,
          discordUsername: 1,
          discordId: 1,
          discordAvatar: 1,
          isBanned: 1,
        },
      }
    );

    expect(await response.json()).toEqual({
      results: [
        {
          id: nameMatch._id.toString(),
          userId: nameAccount.toString(),
          name: "Ann Brown",
          username: "annd",
          discordUsername: null,
          party: "1",
          homeState: "TX",
          avatarUrl: "/ann.png",
          currentOffice: "Governor of TX",
        },
        {
          id: linkedMatch._id.toString(),
          userId: linkedAccount.toString(),
          name: "Ada West",
          username: "awest",
          discordUsername: "ann.gamer",
          party: "1",
          homeState: "TX",
          currentOffice: null,
        },
      ],
    });
  });

  it("keeps the combined result within the limit when both sources return matches", async () => {
    const userId = new ObjectId();
    const character = { _id: new ObjectId(), userId, name: "Ann Brown" };
    const linked = { _id: new ObjectId(), userId, name: "Ada West" };
    findCharacters.mockReturnValueOnce(cursor([character])).mockReturnValueOnce(cursor([linked]));
    findUsers.mockReturnValueOnce(cursor([{ _id: userId }]));

    const response = await search({ q: "ann", limit: "1" });
    expect(await response.json()).toMatchObject({ results: [{ id: character._id.toString() }] });
  });
});
