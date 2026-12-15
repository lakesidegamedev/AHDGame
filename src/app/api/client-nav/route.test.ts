import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { CompactSign, SignJWT, jwtVerify } from "jose";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { GET } from "./route";

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
}));

vi.mock("@/lib/auth", async (importOriginal) => ({
  refreshSessionPreservingIssuedAt: (await importOriginal<typeof import("@/lib/auth")>())
    .refreshSessionPreservingIssuedAt,
  getAuthUser: vi.fn(),
  getJwtSecret: vi.fn(() => new TextEncoder().encode("test-secret")),
  getSessionCookieOptions: vi.fn(async () => ({
    httpOnly: true,
    secure: false,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 7,
    path: "/",
  })),
  clearAuthCookie: vi.fn(async () => {}),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db/collections", () => ({
  getGameStateCollection: vi.fn(),
}));

vi.mock("@/lib/freeAccess", () => ({ isFreeAccessOn: vi.fn(async () => false) }));

vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn(async () => true),
}));

vi.mock("@/lib/navigation/resolveMySubsidiaryGroupNav", () => ({
  resolveMySubsidiaryGroupNav: vi.fn(async () => false),
}));
import { resolveMySubsidiaryGroupNav } from "@/lib/navigation/resolveMySubsidiaryGroupNav";

describe("GET /api/client-nav", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveMySubsidiaryGroupNav).mockResolvedValue(false);
  });

  it("returns guest data and clears the cookie when the session is revoked", async () => {
    const cookieStore = {
      get: vi.fn().mockReturnValue({ value: "stale.jwt.token" }),
      set: vi.fn(),
    };

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue(cookieStore as never);

    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue(null);

    const electionFindOne = vi.fn().mockResolvedValue(null);
    const gameStateFindOne = vi.fn().mockResolvedValue({ wikiDisabled: false });
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "elections") return { findOne: electionFindOne };
      return { findOne: vi.fn().mockResolvedValue(null) };
    });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue({ collection } as never);

    const { getGameStateCollection } = await import("@/lib/db/collections");
    vi.mocked(getGameStateCollection).mockResolvedValue({
      findOne: gameStateFindOne,
    } as never);

    const response = await GET();

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.user).toBeNull();
    expect(json.hasCharacter).toBe(false);
    expect(json.myCorporationHasGroup).toBe(false);
    expect(resolveMySubsidiaryGroupNav).not.toHaveBeenCalled();
    const { clearAuthCookie } = await import("@/lib/auth");
    expect(clearAuthCookie).toHaveBeenCalledWith(expect.stringContaining("client_nav:"));
    expect(collection).not.toHaveBeenCalledWith("characters");
    expect(electionFindOne).toHaveBeenCalledTimes(1);
    expect(gameStateFindOne).toHaveBeenCalledTimes(1);
  });

  it.each([
    { singleplayer: false, hasGroup: true, hasPresidentialElection: true },
    { singleplayer: true, hasGroup: true, hasPresidentialElection: false },
    { singleplayer: false, hasGroup: false, hasPresidentialElection: false },
  ])(
    "loads country, group and charter data (singleplayer $singleplayer, group $hasGroup, election $hasPresidentialElection)",
    async ({ singleplayer, hasGroup, hasPresidentialElection }) => {
      vi.mocked(resolveMySubsidiaryGroupNav).mockResolvedValue(hasGroup);
      vi.stubEnv("SINGLEPLAYER", singleplayer ? "1" : "0");
      vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/test");
      vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
      const cookieStore = {
        get: vi.fn().mockReturnValue(undefined),
        set: vi.fn(),
      };

      const { cookies } = await import("next/headers");
      vi.mocked(cookies).mockResolvedValue(cookieStore as never);

      const { getAuthUser } = await import("@/lib/auth");
      vi.mocked(getAuthUser).mockResolvedValue({
        userId: "507f1f77bcf86cd799439011",
        email: "uk@example.com",
        username: "uk-player",
        role: "player",
        isAdmin: false,
      } as never);

      const userId = new ObjectId("507f1f77bcf86cd799439011");
      const characterId = new ObjectId("507f191e810c19729de860ea");
      const electionId = new ObjectId();
      const ownedCharacterProject = vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([{ _id: characterId }]),
      });
      const charterCount = vi.fn().mockResolvedValue(1);
      const campaignFindOne = vi.fn().mockResolvedValue({ _id: new ObjectId() });

      const stateFindOne = vi.fn().mockResolvedValue({ _id: "WMI", name: "West Midlands" });

      const db = {
        collection: vi.fn().mockImplementation((name: string) => {
          if (name === "elections") {
            return {
              findOne: vi
                .fn()
                .mockResolvedValue(hasPresidentialElection ? { _id: electionId } : null),
              find: vi.fn().mockReturnValue({
                // Active-character scope lookup: one character means no scoping.
                limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
                project: vi.fn().mockReturnValue({
                  toArray: vi.fn().mockResolvedValue([]),
                }),
              }),
            };
          }

          if (name === "users") {
            return {
              findOne: vi.fn().mockResolvedValue({
                _id: userId,
                role: "player",
                isAdmin: false,
                experimentalFeatures: true,
                desktopNavigationLayout: "standard",
                activeCharacterId: null,
                activeCharacterType: "character",
                activeImperialCharacterId: null,
              }),
              updateOne: vi.fn().mockResolvedValue({}),
            };
          }

          if (name === "characters") {
            return {
              findOne: vi.fn().mockResolvedValue({
                _id: characterId,
                name: "Sheev Palpatine",
                homeState: "WMI",
                countryId: "UK",
                party: "1",
                displayCurrencyPreference: "JPY",
                demographics: { age: 42 },
                actions: 12,
                funds: 5000,
              }),
              find: vi.fn().mockReturnValue({
                // Active-character scope lookup: one character means no scoping.
                limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
                project: ownedCharacterProject,
              }),
            };
          }

          if (name === "corporations") {
            const memory = createInMemoryDb();
            memory.seed("corporations", [
              { _id: new ObjectId(), sequentialId: 99, ceoId: characterId, imfInstitution: true },
              {
                _id: new ObjectId("100000000000000000000001"),
                sequentialId: 42,
                ceoId: characterId,
              },
            ]);
            return memory.collection("corporations");
          }
          if (name === "states") {
            return {
              findOne: stateFindOne,
            };
          }

          if (name === "politicalParties") {
            return {
              findOne: vi.fn().mockResolvedValue({
                name: "Labour Party",
                sequentialId: 1,
                countryId: "UK",
              }),
            };
          }

          if (name === "notifications" || name === "playerMail") {
            return {
              countDocuments: vi.fn().mockResolvedValue(0),
            };
          }

          if (name === "partyCharters") {
            return { countDocuments: charterCount };
          }

          if (name === "campaigns") {
            return { findOne: campaignFindOne };
          }

          if (name === "electionCandidates" || name === "cabinetMembers") {
            return {
              findOne: vi.fn().mockResolvedValue(null),
            };
          }

          return {
            findOne: vi.fn().mockResolvedValue(null),
          };
        }),
      };

      const { getDb } = await import("@/lib/mongodb");
      vi.mocked(getDb).mockResolvedValue(db as never);

      const { getGameStateCollection } = await import("@/lib/db/collections");
      vi.mocked(getGameStateCollection).mockResolvedValue({
        findOne: vi.fn().mockResolvedValue({ wikiDisabled: false }),
      } as never);

      const response = await GET();
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(ownedCharacterProject).toHaveBeenCalledExactlyOnceWith({ _id: 1 });
      expect(charterCount).toHaveBeenCalledExactlyOnceWith({
        foundersCharacterIds: { $in: [characterId] },
        status: { $in: ["pending-signatures", "founder-replacement"] },
      });
      expect(json.pendingCharterCount).toBe(1);
      expect(json.user.canSeeCampaignManager).toBe(hasPresidentialElection);
      if (hasPresidentialElection) {
        expect(campaignFindOne).toHaveBeenCalledExactlyOnceWith(
          {
            electionId: { $in: [electionId] },
            $or: [{ managerId: userId }, { candidateId: { $in: [characterId] } }],
          },
          { projection: { _id: 1 } }
        );
      } else {
        expect(campaignFindOne).not.toHaveBeenCalled();
      }
      expect(json.currentParty).toEqual({
        id: "1",
        name: "Labour Party",
        countryId: "UK",
      });
      expect(stateFindOne).toHaveBeenCalledWith(
        { _id: "WMI", countryId: "UK" },
        { projection: { name: 1 } }
      );
      expect(json.homeState).toEqual({
        id: "WMI",
        name: "West Midlands",
        countryId: "UK",
      });
      expect(json.myCorporationHasGroup).toBe(hasGroup);
      expect(json.myCorporationId).toBe(42);
      expect(resolveMySubsidiaryGroupNav).toHaveBeenCalledWith(
        db,
        new ObjectId("100000000000000000000001")
      );
      expect(json.myCorporationType).toBeNull();
      expect(json.myCorporationCountryId).toBeNull();
      expect(json.user.experimentalFeatures).toBe(true);
      expect(json.user.desktopNavigationLayout).toBe("standard");
      expect(json.user.forexEnabled).toBe(true);
      expect(json.user.singleplayer).toBe(singleplayer);
      expect(json.user.isAdmin).toBe(false);
      expect(json.user.character).toEqual({
        id: characterId.toString(),
        name: "Sheev Palpatine",
        countryId: "UK",
        party: "1",
        displayCurrencyPreference: "JPY",
        avatarUrl: null,
        profileHeaderImageUrl: null,
        borderKey: null,
        tintColor: null,
        // Fixture character has no statsAllocated → grandfather flag is true.
        needsStatAllocation: true,
        needsWealthTierRepick: false,
      });
    }
  );

  it("surfaces the active imperial display preference for currency bootstrap consumers", async () => {
    const cookieStore = {
      get: vi.fn().mockReturnValue(undefined),
      set: vi.fn(),
    };

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue(cookieStore as never);

    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "507f1f77bcf86cd799439011",
      email: "emperor@example.com",
      username: "emperor",
      role: "player",
      isAdmin: false,
    } as never);

    const userId = new ObjectId("507f1f77bcf86cd799439011");
    const imperialId = new ObjectId("507f191e810c19729de860eb");

    const db = {
      collection: vi.fn().mockImplementation((name: string) => {
        if (name === "elections") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
            find: vi.fn().mockReturnValue({
              // Active-character scope lookup: one character means no scoping.
              limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
              project: vi.fn().mockReturnValue({
                toArray: vi.fn().mockResolvedValue([]),
              }),
            }),
          };
        }

        if (name === "users") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: userId,
              role: "player",
              isAdmin: false,
              activeCharacterId: null,
              activeCharacterType: "imperial",
              activeImperialCharacterId: imperialId,
            }),
            updateOne: vi.fn().mockResolvedValue({}),
          };
        }

        if (name === "characters") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: new ObjectId("507f191e810c19729de860ea"),
              name: "Fallback Character",
              countryId: "US",
              party: "1",
              demographics: { age: 42 },
              actions: 12,
              funds: 5000,
            }),
            // Phase 6 — see note in earlier test stub.
            find: vi.fn().mockReturnValue({
              // Active-character scope lookup: one character means no scoping.
              limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
              project: () => ({
                toArray: vi
                  .fn()
                  .mockResolvedValue([{ _id: new ObjectId("507f191e810c19729de860ea") }]),
              }),
            }),
          };
        }

        if (name === "imperialCharacters") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: imperialId,
              name: "Aurelia",
              countryId: "JP",
              displayCurrencyPreference: "EUR",
            }),
          };
        }

        if (name === "corporations") {
          return {
            findOne: vi.fn().mockResolvedValue({ sequentialId: 777 }),
          };
        }

        if (name === "notifications" || name === "playerMail") {
          return {
            countDocuments: vi.fn().mockResolvedValue(0),
          };
        }

        if (name === "partyCharters") {
          return {
            countDocuments: vi.fn().mockResolvedValue(0),
          };
        }

        if (name === "electionCandidates" || name === "cabinetMembers" || name === "campaigns") {
          return {
            findOne: vi.fn().mockResolvedValue(null),
          };
        }

        return {
          findOne: vi.fn().mockResolvedValue(null),
        };
      }),
    };

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { getGameStateCollection } = await import("@/lib/db/collections");
    vi.mocked(getGameStateCollection).mockResolvedValue({
      findOne: vi.fn().mockResolvedValue({ wikiDisabled: false }),
    } as never);

    const response = await GET();
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.characterCountryId).toBe("JP");
    expect(json.characterName).toBe("Aurelia");
    expect(json.myCorporationId).toBe(777);
    expect(json.myCorporationHasGroup).toBe(false);
    expect(json.myUnionId).toBeNull();
    expect(json.myCorporationType).toBeNull();
    expect(json.myCorporationCountryId).toBeNull();
    expect(json.user.imperialCharacter).toEqual({
      id: imperialId.toString(),
      name: "Aurelia",
      countryId: "JP",
      displayCurrencyPreference: "EUR",
      avatarUrl: null,
      profileHeaderImageUrl: null,
      borderKey: null,
      tintColor: null,
    });
  });

  it("silent refresh keeps the original iat and still denies a later cutoff", async () => {
    const secret = new TextEncoder().encode("test-secret");
    const userId = "507f1f77bcf86cd799439011";
    const nowSec = Math.floor(Date.now() / 1000);
    const signInIat = nowSec - 3600;
    const rawToken = await new SignJWT({
      userId,
      email: "uk@example.com",
      username: "uk-player",
      role: "player",
      isAdmin: false,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(signInIat)
      .setExpirationTime(nowSec + 1800)
      .sign(secret);

    const cookieStore = {
      get: vi.fn().mockReturnValue({ value: rawToken }),
      set: vi.fn(),
    };
    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue(cookieStore as never);

    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId,
      email: "uk@example.com",
      username: "uk-player",
      role: "player",
      isAdmin: false,
    } as never);

    await stubClientNavDb(new ObjectId(userId));

    const response = await GET();
    expect(response.status).toBe(200);

    expect(cookieStore.set).toHaveBeenCalledTimes(1);
    const [cookieName, freshToken] = cookieStore.set.mock.calls[0];
    expect(cookieName).toBe(AUTH_COOKIE_NAME);
    const { payload } = await jwtVerify(freshToken as string, secret, { algorithms: ["HS256"] });
    expect(payload.iat).toBe(signInIat);
    expect(typeof payload.exp).toBe("number");
    expect((payload.exp as number) - nowSec).toBeGreaterThan(6 * 24 * 60 * 60);

    const cutoffAfterSignIn = new Date((signInIat + 30) * 1000);
    expect(cutoffAfterSignIn.getTime() >= (payload.iat as number) * 1000).toBe(true);
    const cutoffBeforeSignIn = new Date((signInIat - 30) * 1000);
    expect(cutoffBeforeSignIn.getTime() >= (payload.iat as number) * 1000).toBe(false);
  });

  it("does not set a cookie when the current token has a malformed iat", async () => {
    const secret = new TextEncoder().encode("test-secret");
    const userId = "507f1f77bcf86cd799439011";
    const nowSec = Math.floor(Date.now() / 1000);
    const rawToken = await new CompactSign(
      new TextEncoder().encode(
        JSON.stringify({
          userId,
          email: "uk@example.com",
          username: "uk-player",
          role: "player",
          isAdmin: false,
          iat: "not-a-time",
          exp: nowSec + 1800,
        })
      )
    )
      .setProtectedHeader({ alg: "HS256" })
      .sign(secret);

    const cookieStore = {
      get: vi.fn().mockReturnValue({ value: rawToken }),
      set: vi.fn(),
    };
    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue(cookieStore as never);

    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId,
      email: "uk@example.com",
      username: "uk-player",
      role: "player",
      isAdmin: false,
    } as never);

    await stubClientNavDb(new ObjectId(userId));

    const response = await GET();
    expect(response.status).toBe(200);
    expect(cookieStore.set).not.toHaveBeenCalled();
  });
});

async function stubClientNavDb(userId: ObjectId) {
  const characterId = new ObjectId("507f191e810c19729de860ea");
  const db = {
    collection: vi.fn().mockImplementation((name: string) => {
      if (name === "elections") {
        return {
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({
            // Active-character scope lookup: one character means no scoping.
            limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
            project: vi.fn().mockReturnValue({
              toArray: vi.fn().mockResolvedValue([]),
            }),
          }),
        };
      }
      if (name === "users") {
        return {
          findOne: vi.fn().mockResolvedValue({
            _id: userId,
            role: "player",
            isAdmin: false,
            activeCharacterId: null,
            activeCharacterType: "character",
            activeImperialCharacterId: null,
          }),
          updateOne: vi.fn().mockResolvedValue({}),
        };
      }
      if (name === "characters") {
        return {
          findOne: vi.fn().mockResolvedValue({
            _id: characterId,
            name: "Sheev Palpatine",
            homeState: "WMI",
            countryId: "UK",
            party: "1",
            demographics: { age: 42 },
            actions: 12,
            funds: 5000,
          }),
          find: vi.fn().mockReturnValue({
            // Active-character scope lookup: one character means no scoping.
            limit: () => ({ toArray: vi.fn().mockResolvedValue([]) }),
            project: () => ({
              toArray: vi.fn().mockResolvedValue([{ _id: characterId }]),
            }),
          }),
        };
      }
      if (name === "states") {
        return { findOne: vi.fn().mockResolvedValue({ _id: "WMI", name: "West Midlands" }) };
      }
      if (name === "politicalParties") {
        return {
          findOne: vi.fn().mockResolvedValue({
            name: "Labour Party",
            sequentialId: 1,
            countryId: "UK",
          }),
        };
      }
      if (name === "notifications" || name === "playerMail" || name === "partyCharters") {
        return { countDocuments: vi.fn().mockResolvedValue(0) };
      }
      if (name === "electionCandidates" || name === "cabinetMembers" || name === "campaigns") {
        return { findOne: vi.fn().mockResolvedValue(null) };
      }
      return { findOne: vi.fn().mockResolvedValue(null) };
    }),
  };
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getGameStateCollection } = await import("@/lib/db/collections");
  vi.mocked(getGameStateCollection).mockResolvedValue({
    findOne: vi.fn().mockResolvedValue({ wikiDisabled: false }),
  } as never);
}
