import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { gameConfig } from "@/lib/seeds/reference/gameConfig";
import { createCharacterSchema } from "@/lib/api/schemas/settings";
import { createCharacterForAccount } from "@/lib/auth/characterCreation";
import { handleRelocateWithCorp } from "@/lib/character/relocateWithCorp";
import { GET, POST } from "@/app/api/character/relocate/route";
import { claimCountryPlace, refreshCountryLimit } from "./countryLimit";

let activeDb: Db;
let mover: { userId: string; isAdmin: boolean; character: Record<string, unknown> };
const NOW = new Date("2027-01-20T00:00:00Z");
const ENABLED = ["US", "UK", "FR", "JP", "BR"];

vi.mock("@/lib/mongodb", () => ({ getDb: async () => activeDb }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({})) }));
vi.mock("@/lib/auth/characterGateCookie", () => ({ setCharacterGateCookie: vi.fn() }));
vi.mock("@/lib/countryAccess", () => ({
  getCountryAccess: async () => ({ enabledForPlayers: true }),
  getCountryAccessFromDb: async () => ({ enabledForPlayers: true }),
  getEnabledCountryIdsFromDb: async () => ENABLED,
}));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: async () => ({ currentTurn: 1000, effectiveNow: NOW, lastTurnProcessed: NOW }),
}));
vi.mock("@/lib/singleplayer", () => ({ isSingleplayer: () => false }));
vi.mock("@/lib/achievements", () => ({ awardAchievement: vi.fn(async () => true) }));
vi.mock("@/lib/mail/systemMail", () => ({ sendSystemMailOnce: vi.fn(async () => {}) }));
vi.mock("@/lib/analytics/intakeEvents", () => ({
  accountAgeBand: () => "existing",
  authProviderOf: () => "test",
  captureIntakeEvent: vi.fn(async () => {}),
}));
vi.mock("@/lib/analytics/characterActivation", () => ({ rememberCharacterActivation: vi.fn() }));
vi.mock("@/lib/analytics/officeTransitionAnalytics", () => ({ captureOfficeTransition: vi.fn() }));
vi.mock("@/lib/analytics/serverPosthog", () => ({ flushServerPosthog: vi.fn() }));
vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/corporations/ceoResidency", () => ({
  findActiveResidentCeoCorporation: async () => null,
}));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: async () => ({ ok: true, user: mover }),
}));

type Memory = ReturnType<typeof createTransactionalMemoryDb>["memory"];

/** One active resident per count, plus the regions people live in. */
function world(counts: Record<string, number>, regionMode: "rp" | "full" = "rp") {
  const { db, memory } = createTransactionalMemoryDb();
  activeDb = db;
  const users: Record<string, unknown>[] = [];
  const characters: Record<string, unknown>[] = [];
  for (const [countryId, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      const userId = new ObjectId();
      users.push({ _id: userId, lastActivity: NOW, createdAt: new Date(0) });
      characters.push(resident(userId, countryId));
    }
  }
  memory.seed("users", users);
  memory.seed("characters", characters);
  memory.seed("gameState", [
    { _id: "current", currentTurn: 1000, preset: "2027-default", regionMode, resetWorldId: "w" },
  ]);
  memory.seed("gameConfig", [
    {
      ...gameConfig,
      maintenanceMode: false,
      characterCreationEnabled: true,
      discordLinkRequiredForCharacter: false,
      secondProfileEnabled: true,
    },
  ]);
  memory.seed("states", [
    ...ENABLED.map((id) => ({ _id: `${id}_ALL`, countryId: id, name: id, population: 1 })),
    { _id: "FR_TWO", countryId: "FR", name: "Second region", population: 1 },
  ]);
  memory.seed("exchangeRates", [{ _id: "US", currencyCode: "USD", rate: 1, baseRate: 1 }]);
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "JP", characterId: null, seatsHeld: 40 },
    { _id: new ObjectId(), countryId: "BR", characterId: null },
    { _id: new ObjectId(), countryId: "US", characterId: new ObjectId(), seatsHeld: 900 },
  ]);
  return { db, memory };
}

function resident(userId: ObjectId, countryId: string) {
  return {
    _id: new ObjectId(),
    userId,
    countryId,
    homeState: `${countryId}_ALL`,
    party: "independent",
    name: "Resident",
    createdAt: new Date(0),
  };
}

function addAccount(memory: Memory, fields: Record<string, unknown> = {}) {
  const _id = new ObjectId();
  memory.collection("users").docs.push({
    _id,
    username: "Newcomer",
    activeCharacterCount: 0,
    lastActivity: NOW,
    createdAt: new Date(0),
    ...fields,
  });
  return _id;
}

const signUp = (userId: ObjectId, countryId: string) =>
  createCharacterForAccount(
    userId.toString(),
    createCharacterSchema.parse({
      name: "Synthetic Newcomer",
      homeState: `${countryId}_ALL`,
      countryId,
      party: "independent",
      policies: { economic: 0, social: 0 },
      demographics: { race: "other", gender: "nonbinary", education: "college", wealth: "middle" },
    })
  );

const livingIn = (memory: Memory, countryId: string) =>
  memory.collection("characters").docs.filter((c) => c.countryId === countryId).length;

const FRANCE_FULL = { FR: 4, US: 2, UK: 2, JP: 2 };

beforeEach(() => vi.clearAllMocks());

describe("signing up", () => {
  it("refuses a full country, names it and offers open ones", async () => {
    const { memory } = world(FRANCE_FULL);
    const userId = addAccount(memory);
    const response = await signUp(userId, "FR");
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("COUNTRY_FULL");
    expect(body.error).toContain("France is full for now");
    expect(body.error).toContain("Japan");
    expect(body.suggestedCountryIds[0]).toBe("JP");
    expect(livingIn(memory, "FR")).toBe(4);
    expect(memory.collection("users").docs.at(-1)?.activeCharacterCount).toBe(0);
  });

  it("accepts an open country, a Classic world and an administrator", async () => {
    const open = world(FRANCE_FULL);
    expect((await signUp(addAccount(open.memory), "BR")).status).toBe(201);
    const classic = world(FRANCE_FULL, "full");
    expect((await signUp(addAccount(classic.memory), "FR")).status).toBe(201);
    const admin = world(FRANCE_FULL);
    expect((await signUp(addAccount(admin.memory, { isAdmin: true }), "FR")).status).toBe(201);
  });

  it("refuses a second profile in a full country", async () => {
    const { memory } = world(FRANCE_FULL);
    const userId = addAccount(memory, { activeCharacterCount: 1 });
    memory.collection("characters").docs.push(resident(userId, "US"));
    const refused = await signUp(userId, "FR");
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe("COUNTRY_FULL");
  });

  it("lets only one of two simultaneous sign-ups take the last place", async () => {
    // 4 of 14 is open. One more makes 5 of 15, which is full.
    const { memory } = world({ FR: 4, US: 4, UK: 3, JP: 3 });
    const [a, b] = [addAccount(memory), addAccount(memory)];
    const replies = await Promise.all([signUp(a, "FR"), signUp(b, "FR")]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(livingIn(memory, "FR")).toBe(5);
  });
});

describe("moving", () => {
  const request = (countryId: string, stateId: string) =>
    new Request("http://localhost/api/character/relocate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetCountryId: countryId,
        targetStateId: stateId,
        paymentMethod: "cash",
        confirmPartyDeparture: true,
      }),
    });
  const useMover = (memory: Memory, countryId: string, isAdmin = false) => {
    const character = memory
      .collection("characters")
      .docs.find((c) => c.countryId === countryId) as Record<string, unknown>;
    mover = { userId: String(character.userId), isAdmin, character };
  };

  it.each([
    ["alone", POST],
    ["with a company", handleRelocateWithCorp],
  ])("refuses a move %s into a full country", async (_label, move) => {
    const { memory } = world(FRANCE_FULL);
    useMover(memory, "US");
    const response = await move(request("FR", "FR_ALL"));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("COUNTRY_FULL");
    expect(body.error).toContain("France is full for now");
    expect(livingIn(memory, "FR")).toBe(4);
    expect(livingIn(memory, "US")).toBe(2);
  });

  it("still lets residents move inside a full country", async () => {
    const { memory } = world(FRANCE_FULL);
    useMover(memory, "FR");
    expect((await POST(request("FR", "FR_TWO"))).status).toBe(200);
    expect(livingIn(memory, "FR")).toBe(4);
  });

  it("lets an administrator move into a full country", async () => {
    const { memory } = world(FRANCE_FULL);
    useMover(memory, "US", true);
    expect((await POST(request("FR", "FR_ALL"))).status).toBe(200);
  });

  it("tells the moving screen what is full and where there is room", async () => {
    const { memory } = world(FRANCE_FULL);
    useMover(memory, "US");
    const body = await (await GET()).json();
    expect(body.countryLimit.closed).toEqual([{ id: "FR", name: "France", sharePercent: 40 }]);
    expect(body.countryLimit.suggested).toHaveLength(3);
  });
});

describe("remembering closed countries", () => {
  it("reopens only below 27%, and forgets a country once it opens", async () => {
    const { db, memory } = world({ FR: 30, US: 25, UK: 25, JP: 20 });
    const state = () => memory.collection("gameState").docs[0].countryLimit as { closed: string[] };
    await refreshCountryLimit(db, NOW);
    expect(state().closed).toEqual(["FR"]);

    const stale = new Date(NOW.getTime() - 97 * 3_600_000);
    const french = new Set(
      memory
        .collection("characters")
        .docs.filter((c) => c.countryId === "FR")
        .map((c) => String(c.userId))
    );
    const goInactive = (n: number) => {
      let left = n;
      for (const user of memory.collection("users").docs) {
        if (left > 0 && french.has(String(user._id)) && user.lastActivity !== stale) {
          user.lastActivity = stale;
          left -= 1;
        }
      }
    };
    goInactive(3); // 27 of 97 is 27.8%
    await refreshCountryLimit(db, NOW);
    expect(state().closed).toEqual(["FR"]);
    goInactive(2); // 25 of 95 is 26.3%
    await refreshCountryLimit(db, NOW);
    expect(state().closed).toEqual([]);
  });

  it("refuses to run outside a transaction", async () => {
    const { db } = world(FRANCE_FULL);
    await expect(claimCountryPlace(db, "FR", NOW)).rejects.toThrow("requires a transaction");
  });
});
