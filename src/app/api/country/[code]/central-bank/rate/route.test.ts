import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (db: unknown, work: (transactionDb: unknown) => unknown) => work(db),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn().mockResolvedValue({ currentTurn: 100 }),
}));
vi.mock("@/lib/discordWebhooks", () => ({
  sendMultiCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { primeRateCut: 0x57f287, primeRateHike: 0xed4245 },
}));
// Only consulted on the government-controlled branch, which the US bank every
// other test in this file uses never reaches.
vi.mock("@/lib/extraction/contractIssuerAuth", () => ({
  isNationalIssuer: vi.fn().mockResolvedValue(true),
}));

let db: MockDb;

const chairCharacterId = new ObjectId();

function makeMockUser(overrides: Record<string, unknown> = {}) {
  // Fresh userId per call to avoid cross-test rate-limit accumulation.
  return {
    userId: new ObjectId().toString(),
    username: "testuser",
    isAdmin: false,
    character: {
      _id: chairCharacterId,
      name: "Jerome Powell",
    },
    ...overrides,
  };
}

function makeMockBank(overrides: Record<string, unknown> = {}) {
  return {
    _id: "US",
    countryId: "US",
    chairCharacterId,
    chairCharacterName: "Jerome Powell",
    primeRate: 2.0,
    rateHistory: [],
    chairControlsLocked: false,
    ...overrides,
  };
}

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/country/US/central-bank/rate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = () => ({ params: Promise.resolve({ code: "US" }) });

async function setup({
  bank = makeMockBank(),
  user = makeMockUser(),
}: {
  bank?: ReturnType<typeof makeMockBank>;
  user?: ReturnType<typeof makeMockUser>;
} = {}) {
  db = createMockDb();
  // Materialize the centralBanks collection mock and stub findOne to return our bank.
  db.collection("centralBanks").findOne.mockResolvedValue(bank);

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  const { requireAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuth).mockResolvedValue({ ok: true, user } as never);
}

describe("POST /api/country/[code]/central-bank/rate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fires the rate-change webhook on a successful rate cut", async () => {
    await setup();
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 1.75 }), ctx());

    expect(res.status).toBe(200);
    expect(sendMultiCountryGameEvent).toHaveBeenCalledTimes(1);
    const [recipients, embed] = vi.mocked(sendMultiCountryGameEvent).mock.calls[0]!;
    expect(recipients).toEqual(["US"]);
    expect(embed.title).toBe("Federal Reserve — Rate Cut");
    expect(embed.description).toContain("lowered from 2.00% to 1.75%");
    expect(embed.description).toContain("(-25 bps)");
  });

  it("fires the rate-change webhook on a successful rate hike with reason", async () => {
    await setup();
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.5, reason: "Combat inflation." }), ctx());

    expect(res.status).toBe(200);
    expect(sendMultiCountryGameEvent).toHaveBeenCalledTimes(1);
    const [, embed] = vi.mocked(sendMultiCountryGameEvent).mock.calls[0]!;
    expect(embed.title).toBe("Federal Reserve — Rate Hike");
    expect(embed.fields?.find((f) => f.name === "Reason")?.value).toBe("Combat inflation.");
  });

  describe("hike cap when inflation runs far over target", () => {
    const withInflation = (inflationRate: number | null) =>
      db
        .collection("federalBudget")
        .findOne.mockResolvedValue(
          inflationRate === null ? null : { economicFactors: { inflationRate } }
        );

    it("lets the chair hike by up to 3 points when inflation is 5+ points over target", async () => {
      await setup();
      withInflation(12);
      const { POST } = await import("./route");

      const res = await POST(makeRequest({ rate: 5 }), ctx());

      expect(res.status).toBe(200);
      const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
      expect(set.primeRate).toBe(5);
      // Hikes carry no scrutiny.
      expect(set.chairInfamy).toBeUndefined();
    });

    it("still refuses a hike beyond the widened cap", async () => {
      await setup();
      withInflation(12);
      const { POST } = await import("./route");

      const res = await POST(makeRequest({ rate: 5.25 }), ctx());

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/limited to \+3\.00%/);
      expect(db.collectionMocks.centralBanks.updateOne).not.toHaveBeenCalled();
    });

    it.each([3, null])("keeps the 0.75 cap when inflation is %s", async (inflation) => {
      await setup();
      withInflation(inflation);
      const { POST } = await import("./route");

      const res = await POST(makeRequest({ rate: 3 }), ctx());

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/limited to \+0\.75%/);
    });
  });

  describe("cut cap and cooldown during deep deflation and restrictive unwinds", () => {
    it("allows a 12pp scrutiny-free cut after 2 turns in deep realized deflation even with positive lagging expectations", async () => {
      await setup({
        bank: makeMockBank({
          _id: "CA",
          countryId: "CA",
          primeRate: 29,
          chairInfamy: 50,
          lastRateChangeTurn: 98,
        }),
      });
      db.collection("federalBudget").findOne.mockResolvedValue({
        economicFactors: { inflationRate: -5.88, expectedInflation: 4.14 },
      });
      db.collection("gameConfig").findOne.mockResolvedValue({
        consumerInflationExpectationsEnabled: true,
      });
      const { POST } = await import("./route");
      const caCtx = () => ({ params: Promise.resolve({ code: "CA" }) });

      const res = await POST(
        new Request("http://localhost/api/country/CA/central-bank/rate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rate: 17 }),
        }),
        caCtx()
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.primeRate).toBe(17);
      expect(body.scrutinyApplied).toBe(false);
      const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
      expect(set.primeRate).toBe(17);
      expect(set.chairInfamy).toBeUndefined();
    });

    it("refuses cuts beyond the widened 12pp deflation cap", async () => {
      await setup({
        bank: makeMockBank({
          _id: "CA",
          countryId: "CA",
          primeRate: 29,
          lastRateChangeTurn: 98,
        }),
      });
      db.collection("federalBudget").findOne.mockResolvedValue({
        economicFactors: { inflationRate: -5.88, expectedInflation: 4.14 },
      });
      db.collection("gameConfig").findOne.mockResolvedValue({
        consumerInflationExpectationsEnabled: true,
      });
      const { POST } = await import("./route");
      const caCtx = () => ({ params: Promise.resolve({ code: "CA" }) });

      const res = await POST(
        new Request("http://localhost/api/country/CA/central-bank/rate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rate: 16.75 }),
        }),
        caCtx()
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/limited to -12\.00%/);
      expect(db.collectionMocks.centralBanks.updateOne).not.toHaveBeenCalled();
    });
  });

  it("labels admin overrides in the Chair field via existing changedByName", async () => {
    const adminUser = makeMockUser({
      isAdmin: true,
      character: { _id: new ObjectId(), name: "Site Admin" },
    });
    await setup({ user: adminUser });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.5 }), ctx());

    expect(res.status).toBe(200);
    const [, embed] = vi.mocked(sendMultiCountryGameEvent).mock.calls[0]!;
    expect(embed.fields?.find((f) => f.name === "Chair")?.value).toBe("Site Admin (admin)");
  });

  it("does not fire webhook on validation failure (out-of-range rate)", async () => {
    await setup();
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 99 }), ctx());

    expect(res.status).toBe(400);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("does not fire webhook when new rate equals current rate", async () => {
    await setup({ bank: makeMockBank({ primeRate: 2.0 }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.0 }), ctx());

    expect(res.status).toBe(400);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("does not fire webhook when permission is denied (chair locked, not admin)", async () => {
    await setup({ bank: makeMockBank({ chairControlsLocked: true }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.5 }), ctx());

    expect(res.status).toBe(403);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("rejects chair rate hikes exceeding the 0.75% delta cap", async () => {
    await setup({ bank: makeMockBank({ primeRate: 2.0 }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 3.0 }), ctx());

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/0\.75%/);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("allows aggressive cut (>0.75pp) up to 1.75pp and applies scrutiny", async () => {
    await setup({ bank: makeMockBank({ primeRate: 4.0, chairInfamy: 5 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), ctx()); // -1.75 cut

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.scrutinyApplied).toBe(true);
    // Verify chairInfamy update was written: db.collection().updateOne should have been called
    // with the new infamy value (5 + 10 = 15).
    const updateOneCall = db.collection("centralBanks").updateOne.mock.calls[0]!;
    expect(updateOneCall[1].$set.chairInfamy).toBe(15);
  });

  it("does not apply scrutiny for a normal cut within 0.75pp", async () => {
    await setup({ bank: makeMockBank({ primeRate: 3.0, chairInfamy: 5 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), ctx()); // -0.75 cut (exactly at threshold)

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.scrutinyApplied).toBe(false);
    const updateOneCall = db.collection("centralBanks").updateOne.mock.calls[0]!;
    expect(updateOneCall[1].$set.chairInfamy).toBeUndefined();
  });

  it("rejects cut exceeding 1.75pp", async () => {
    await setup({ bank: makeMockBank({ primeRate: 4.0 }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.0 }), ctx()); // -2.0 cut

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/1\.75%/);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("caps scrutiny at 100 even if existing infamy is near the ceiling", async () => {
    await setup({ bank: makeMockBank({ primeRate: 4.0, chairInfamy: 95 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), ctx()); // -1.75 cut

    expect(res.status).toBe(200);
    const updateOneCall = db.collection("centralBanks").updateOne.mock.calls[0]!;
    expect(updateOneCall[1].$set.chairInfamy).toBe(100); // capped
  });

  it("allows admin rate changes that exceed the 0.75% delta cap", async () => {
    const adminUser = makeMockUser({
      isAdmin: true,
      character: { _id: new ObjectId(), name: "Site Admin" },
    });
    await setup({ user: adminUser, bank: makeMockBank({ primeRate: 2.0 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 5.0 }), ctx());

    expect(res.status).toBe(200);
  });

  it("refuses a chair's direct rate change when a committee is seated", async () => {
    await setup({
      bank: makeMockBank({
        fomcBoard: [{ seatId: "seat-1", isChair: true }, { seatId: "seat-2" }],
      }),
    });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 1.75 }), ctx());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(
      expect.objectContaining({ error: expect.stringMatching(/committee vote/i) })
    );
    expect(db.collectionMocks.centralBanks.updateOne).not.toHaveBeenCalled();
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("lets the government set the rate on a government-controlled bank carrying a board", async () => {
    // A government-controlled bank's committee is dormant — fomcMeetingTurn
    // already skips it — so a leftover board doc must not send the Chancellor to
    // a committee tab the UI hides for exactly these banks (#1250).
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({
      currentTurn: 100,
      startingYear: 1953,
    } as never);
    await setup({
      bank: makeMockBank({
        _id: "UK",
        countryId: "UK",
        chairCharacterId: null,
        fomcBoard: [{ seatId: "seat-1", isChair: true }, { seatId: "seat-2" }],
      }),
    });
    const { POST } = await import("./route");

    const res = await POST(
      new Request("http://localhost/api/country/UK/central-bank/rate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate: 1.75 }),
      }),
      { params: Promise.resolve({ code: "UK" }) }
    );

    expect(res.status).toBe(200);
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 100 } as never);
  });

  it("lets the chair set the rate directly when no governors are seated", async () => {
    // Ticket #1238 prod shape: all committee seats are vacant, so rate
    // authority returns to the chair.
    await setup({
      bank: makeMockBank({
        fomcBoard: [
          {
            seatId: "seat-1",
            isChair: true,
            occupantType: "vacant",
            characterId: null,
          },
          { seatId: "seat-2", occupantType: "vacant" },
          { seatId: "seat-3", occupantType: "vacant" },
          { seatId: "seat-4", occupantType: "vacant" },
          { seatId: "seat-5", occupantType: "vacant" },
          { seatId: "seat-6", occupantType: "vacant" },
          { seatId: "seat-7", occupantType: "vacant" },
        ],
      }),
    });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 1.75 }), ctx());

    expect(res.status).toBe(200);
    const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
    expect(set.primeRate).toBe(1.75);
    // The emergency chair set spends one of the term's moves so the restored
    // committee is not handed free changes later in the term.
    expect(set.rateChangesThisTerm).toBe(1);
  });

  it("lets an admin override a seated committee, spending one of the term's moves", async () => {
    const adminUser = makeMockUser({
      isAdmin: true,
      character: { _id: new ObjectId(), name: "Site Admin" },
    });
    await setup({
      user: adminUser,
      bank: makeMockBank({ fomcBoard: [{ seatId: "seat-1" }], rateChangesThisTerm: 3 }),
    });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 1.75 }), ctx());

    expect(res.status).toBe(200);
    const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
    expect(set.primeRate).toBe(1.75);
    expect(set.rateChangesThisTerm).toBe(4);
  });

  it("leaves the term counter alone on a bank with no committee", async () => {
    await setup();
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 1.75 }), ctx());

    expect(res.status).toBe(200);
    const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
    expect(set.rateChangesThisTerm).toBeUndefined();
  });

  it("rejects chair rate changes while on the 6-turn cooldown", async () => {
    await setup({ bank: makeMockBank({ primeRate: 2.0, lastRateChangeTurn: 97 }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const res = await POST(makeRequest({ rate: 2.25 }), ctx());

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/cooldown|every 6 turns|6 turns/i);
    expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
  });

  it("accepts a valid on-grid action on a bank with an off-grid stored rate", async () => {
    // A continuous writer once stored raw Taylor-rule values; stepping by
    // 0.25 from an off-grid base is still off-grid, so the next human action
    // must validate against the snapped base, not the raw stored value.
    await setup({ bank: makeMockBank({ primeRate: 4.1 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 4.25 }), ctx());

    expect(res.status).toBe(200);
    const set = db.collectionMocks.centralBanks.updateOne.mock.calls[0][1].$set;
    expect(set.primeRate).toBe(4.25);
  });

  it("allows chair rate changes once the 6-turn cooldown elapses", async () => {
    await setup({ bank: makeMockBank({ primeRate: 2.0, lastRateChangeTurn: 94 }) });
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), ctx());

    expect(res.status).toBe(200);
  });

  it("fans the rate-change webhook to shared-bank members (ECB → DE)", async () => {
    // ECB is DE's shared euro bank. IE has its own Central Bank of Ireland.
    await setup({ bank: makeMockBank({ _id: "ECB", countryId: "DE", primeRate: 2.0 }) });
    const { POST } = await import("./route");
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

    const deCtx = { params: Promise.resolve({ code: "DE" }) };
    const req = new Request("http://localhost/api/country/DE/central-bank/rate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rate: 1.75 }),
    });

    const res = await POST(req, deCtx);

    expect(res.status).toBe(200);
    expect(sendMultiCountryGameEvent).toHaveBeenCalledTimes(1);
    const [recipients] = vi.mocked(sendMultiCountryGameEvent).mock.calls[0]!;
    expect([...recipients].sort()).toEqual(["DE"]);
  });

  it("returns 200 even if webhook rejects — failure is fire-and-forget", async () => {
    await setup();
    const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");
    vi.mocked(sendMultiCountryGameEvent).mockRejectedValueOnce(new Error("Discord 503"));

    const { POST } = await import("./route");
    const res = await POST(makeRequest({ rate: 2.25 }), ctx());

    expect(res.status).toBe(200);
    expect(sendMultiCountryGameEvent).toHaveBeenCalledTimes(1);
  });

  it.each(["SCO", "WAL"])(
    "enforces the UK FX commitment through the %s viewpoint",
    async (code) => {
      await setup({
        bank: makeMockBank({ _id: "UK", countryId: "UK", governmentControlled: false }),
      });
      db.collection("exchangeRates").findOne.mockImplementation(
        async (filter: { countryId: string }) =>
          filter.countryId === "UK" ? { fxRegime: "peg", capitalControls: false } : null
      );
      const { POST } = await import("./route");
      const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");

      const res = await POST(makeRequest({ rate: 2.25 }), { params: Promise.resolve({ code }) });

      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/pegged/);
      expect(db.collection("centralBanks").updateOne).not.toHaveBeenCalled();
      expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
    }
  );

  it("enforces an anchor intervention band without an explicit FX regime", async () => {
    await setup({
      bank: makeMockBank({ _id: "UK", countryId: "UK", governmentControlled: false }),
    });
    db.collection("exchangeRates").findOne.mockImplementation(
      async (filter: { countryId: string }) =>
        filter.countryId === "UK" ? { interventionPolicy: { floor: 0.7, ceiling: 0.8 } } : null
    );
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), {
      params: Promise.resolve({ code: "SCO" }),
    });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/intervention band/);
    expect(db.collection("centralBanks").updateOne).not.toHaveBeenCalled();
  });

  it("allows a shared-bank rate change when the anchor peg has capital controls", async () => {
    await setup({
      bank: makeMockBank({ _id: "UK", countryId: "UK", governmentControlled: false }),
    });
    db.collection("exchangeRates").findOne.mockImplementation(
      async (filter: { countryId: string }) =>
        filter.countryId === "UK"
          ? { fxRegime: "peg", capitalControls: true }
          : { fxRegime: "peg", capitalControls: false }
    );
    const { POST } = await import("./route");

    const res = await POST(makeRequest({ rate: 2.25 }), {
      params: Promise.resolve({ code: "SCO" }),
    });

    expect(res.status).toBe(200);
    expect(db.collection("centralBanks").updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "UK" }),
      expect.objectContaining({ $set: expect.objectContaining({ primeRate: 2.25 }) })
    );
  });

  it.each([
    { anchorLevel: 10, memberLevel: 100, status: 409 },
    { anchorLevel: 100, memberLevel: 10, status: 200 },
  ])(
    "uses the anchor marketization level $anchorLevel when the member level is $memberLevel",
    async ({ anchorLevel, memberLevel, status }) => {
      await setup({
        bank: makeMockBank({ _id: "UK", countryId: "UK", governmentControlled: false }),
      });
      db.collection("gameConfig").findOne.mockResolvedValue({ commandEconomyEnabled: true });
      db.collection("federalBudget").findOne.mockImplementation(
        async (filter: { _id: string }) => ({
          economicFactors: {
            marketizationLevel: filter._id === "UK" ? anchorLevel : memberLevel,
          },
        })
      );
      const { POST } = await import("./route");

      const res = await POST(makeRequest({ rate: 2.25 }), {
        params: Promise.resolve({ code: "SCO" }),
      });

      expect(res.status).toBe(status);
      if (status === 409) {
        expect((await res.json()).error).toMatch(/command economy/);
        expect(db.collection("centralBanks").updateOne).not.toHaveBeenCalled();
      }
    }
  );

  it.each([
    { enabled: true, persistedLevel: undefined, isAdmin: false, status: 409 },
    { enabled: true, persistedLevel: undefined, isAdmin: true, status: 409 },
    { enabled: true, persistedLevel: 100, isAdmin: false, status: 200 },
    { enabled: false, persistedLevel: 10, isAdmin: false, status: 200 },
  ])(
    "preserves command-economy behavior for $enabled/$persistedLevel/admin=$isAdmin",
    async ({ enabled, persistedLevel, isAdmin, status }) => {
      await setup({
        bank: makeMockBank({ _id: "RU", countryId: "RU", governmentControlled: false }),
        user: makeMockUser({ isAdmin }),
      });
      const { getGameState } = await import("@/lib/gameState");
      vi.mocked(getGameState).mockResolvedValueOnce({
        currentTurn: 100,
        currentYear: 1953,
      } as never);
      db.collection("gameConfig").findOne.mockResolvedValue({ commandEconomyEnabled: enabled });
      db.collection("federalBudget").findOne.mockResolvedValue({
        economicFactors: { marketizationLevel: persistedLevel },
      });
      const { POST } = await import("./route");

      const res = await POST(makeRequest({ rate: 2.25 }), {
        params: Promise.resolve({ code: "RU" }),
      });

      expect(res.status).toBe(status);
      if (status === 409) expect(db.collection("centralBanks").updateOne).not.toHaveBeenCalled();
    }
  );
});

it("returns a conflict and suppresses the webhook when the observed rate history changes", async () => {
  const rateHistory = [{ newRate: 2 }];
  await setup({ bank: makeMockBank({ rateHistory }) });
  db.collection("centralBanks").updateOne.mockResolvedValue({ matchedCount: 0 });
  const { POST } = await import("./route");
  const { sendMultiCountryGameEvent } = await import("@/lib/discordWebhooks");
  vi.mocked(sendMultiCountryGameEvent).mockClear();

  expect((await POST(makeRequest({ rate: 2.25 }), ctx())).status).toBe(409);
  expect(db.collection("centralBanks").updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ chairCharacterId, primeRate: 2, rateHistory }),
    expect.anything()
  );
  expect(sendMultiCountryGameEvent).not.toHaveBeenCalled();
});
