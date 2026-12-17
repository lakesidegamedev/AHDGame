// Collection-spy route fixtures isolate admission and session transport.
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: unknown, work: (db: unknown) => unknown) => work(db),
  fenceEconomicTurn: async () => null,
}));
vi.mock("@/lib/turn/withTurnValueSettlement", async (original) => ({
  ...(await original<typeof import("@/lib/turn/withTurnValueSettlement")>()),
  withTurnValueSettlement: (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  boundSession: () => undefined,
  withSessionDb: async (
    db: import("mongodb").Db,
    work: (tx: import("mongodb").Db) => Promise<unknown>
  ) => work(db),
}));
vi.mock("@/lib/corporations/foreignOperations/admission", () => ({
  foreignOperationBlocked: vi.fn().mockResolvedValue(false),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MongoServerError, ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
// Spread the real module so helpers the sector pipeline picks up later can't
// silently 500 the route; only the FX/currency seams are pinned to 1:1 USD.
vi.mock("@/lib/currency/corporationCapital", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: vi.fn().mockResolvedValue(1),
  getSectorHostFxRate: vi.fn().mockResolvedValue(1),
  corpLiquidCapitalToAnchor: vi.fn((value: number) => value),
  anchorToCorpLiquidCapital: vi.fn((value: number) => value),
  resolveCorpLiquidCurrencyCode: vi.fn(() => "USD"),
}));
vi.mock("@/lib/currency/corpEconomyFields", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corpEconomyFields")>()),
  writeCorpEconomicLocal: vi.fn((value: number) => value),
}));

let db: MockDb;

beforeEach(() => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("states");
  db.collection("corporateSectors");
  db.collection("corporations");
});

describe("POST /api/corporations/[id]/sectors", () => {
  it("rejects approval if the submitted plant differs from the proposed target", async () => {
    const corpId = new ObjectId(),
      ceoId = new ObjectId(),
      userId = new ObjectId(),
      proposalId = new ObjectId().toHexString();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);
    const { requireCorporationActionsEnabled } =
      await import("@/lib/api/requireCorporationActions");
    vi.mocked(requireCorporationActionsEnabled).mockResolvedValue(null);
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        ceoId,
        userId,
        ceoType: "character",
        countryId: "US",
        type: "energy",
        liquidCapital: 1000,
        autopilot: {
          enabledTurn: 1,
          proposals: {
            found: {
              id: proposalId,
              kind: "found",
              issuedTurn: 1,
              ceoId: ceoId.toString(),
              userId: userId.toString(),
              stateId: "NY",
              countryId: "US",
              sectorType: "energy",
              maxCostLocal: 500,
            },
          },
        },
        operatorPolicy: { setTurn: 1, actions: { found: "ask" } },
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stateId: "TX",
          sectorType: "energy",
          autopilotProposalId: proposalId,
        }),
      }),
      { params: Promise.resolve({ id: "1" }) }
    );
    expect(response.status).toBe(409);
    expect(db.collectionMocks.corporateSectors.insertOne).not.toHaveBeenCalled();
  });

  it("quotes and approves an AI-generated founding proposal at the reviewed price", async () => {
    const { makeNppCorpDecision } = await import("@/lib/turn/npp/makeCorpDecision");
    const { candidate, candidatesByCountry, uniformDemandSignals } =
      await import("@/lib/turn/npp/__fixtures__/marketCandidates");
    const { ceoArchetypeModifiers } = await import("@/lib/npp/ceoArchetype");
    const { buildAutopilotProposalOps } = await import("@/lib/turn/npp/autopilotProposals");
    const { resolveOperatorPermissions } = await import("@/lib/corporations/rules/operatorPolicy");
    const corp = {
      _id: new ObjectId(),
      ceoId: new ObjectId(),
      userId: new ObjectId(),
      ceoType: "character",
      countryId: "US",
      type: "manufacturing",
      headquartersState: "NY",
      liquidCurrencyCode: "USD",
      liquidCapital: 1_000_000_000_000,
      logisticsStrength: 0,
      autopilot: { enabledTurn: 1 },
      operatorPolicy: { setTurn: 1, actions: { found: "ask" } },
    } as unknown as import("@/lib/db/types/corporation").Corporation;
    const sectors = ["technology", "energy", "agriculture"].map((sectorType) => ({
      _id: new ObjectId(),
      corporationId: corp._id,
      sectorType,
      countryId: "US",
      stateId: "NY",
      revenue: 2_000_000,
      realizedRevenue: 2_000_000,
      profitMargin: 30,
      effectiveProfitMargin: 30,
    })) as unknown as import("@/lib/db/types").CorporateSector[];
    const decision = makeNppCorpDecision(
      {
        corp,
        sectors,
        turn: 400,
        now: new Date(),
        modifiers: ceoArchetypeModifiers("cautious"),
        shortageEntryEligible: true,
        ordinaryEntryEligible: true,
        operator: {
          ...resolveOperatorPermissions(
            { autopilot: true, caretaker: false, ownedByParent: false },
            corp.operatorPolicy
          ),
          actions: {
            ...resolveOperatorPermissions(
              { autopilot: true, caretaker: false, ownedByParent: false },
              corp.operatorPolicy
            ).actions,
            found: "allow",
          },
        },
      },
      candidatesByCountry([candidate({ stateId: "CA", sectorType: "manufacturing" })]),
      new Set(),
      () => 1,
      {
        enabled: true,
        eraUnitScale: 1,
        year: 2019,
        preset: "2019-default",
        primeRateOf: () => 0,
        costOfLivingOf: () => null,
      },
      uniformDemandSignals(1_000_000)
    );
    expect(decision.newSectors).toHaveLength(1);
    const ops = buildAutopilotProposalOps(
      corp,
      resolveOperatorPermissions(
        { autopilot: true, caretaker: false, ownedByParent: false },
        corp.operatorPolicy
      ),
      decision,
      400
    );
    const proposal = ops[0].update.$set![
      "autopilot.proposals.found"
    ] as import("@/lib/db/types/corporation").CorpAutopilotProposal;
    expect(proposal.kind).toBe("found");
    if (proposal.kind !== "found") throw new Error("expected founding");
    corp.autopilot!.proposals = { found: proposal };
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: corp.userId!.toString() },
    } as never);
    const { requireCorporationActionsEnabled } =
      await import("@/lib/api/requireCorporationActions");
    vi.mocked(requireCorporationActionsEnabled).mockResolvedValue(null);
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: corp } as never);
    vi.mocked(requireCeo).mockReturnValue(null);
    db.collectionMocks.states.findOne.mockResolvedValue({
      _id: proposal.stateId,
      countryId: proposal.countryId,
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({ _id: "current", currentTurn: 400 });
    const { POST } = await import("./route");
    const body = {
      stateId: proposal.stateId,
      sectorType: proposal.sectorType,
      autopilotProposalId: proposal.id,
    };
    const call = (data: object) =>
      POST(
        new Request("http://localhost", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
        { params: Promise.resolve({ id: "1" }) }
      );
    const preview = await call({ ...body, preview: true });
    expect(preview.status).toBe(200);
    const quote = await preview.json();
    const stale = await call({
      ...body,
      maximumCostLocal: quote.totalCostLocal,
      quotedStarterUnits: quote.starterUnits + 1,
      quotedBuildTurns: quote.buildTurns,
    });
    expect(stale.status).toBe(409);
    expect(db.collectionMocks.corporateSectors.insertOne).not.toHaveBeenCalled();
    const approved = await call({
      ...body,
      maximumCostLocal: quote.totalCostLocal,
      quotedStarterUnits: quote.starterUnits,
      quotedBuildTurns: quote.buildTurns,
    });
    expect(approved.status).toBe(201);
    expect(db.collectionMocks.corporateSectors.insertOne).toHaveBeenCalledOnce();
  });

  it("uses the destination state's country for cross-border expansion rows", async () => {
    const corpId = new ObjectId();

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);

    const { requireCorporationActionsEnabled } =
      await import("@/lib/api/requireCorporationActions");
    vi.mocked(requireCorporationActionsEnabled).mockResolvedValue(null);

    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });

    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        countryId: "US",
        type: "energy",
        liquidCapital: 5_000_000,
        liquidCurrencyCode: "USD",
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);

    db.collectionMocks.states.findOne.mockResolvedValue({
      _id: "CA",
      name: "Cross-Border Test State",
      countryId: "UK",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);

    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/corporations/1/sectors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stateId: "CA" }),
    });

    const response = await POST(request, { params: Promise.resolve({ id: "1" }) });

    expect(response.status).toBe(201);
    const insertedSector = db.collectionMocks.corporateSectors.insertOne.mock.calls[0]?.[0] as {
      countryId: string;
      stateId: string;
      sectorType: string;
    };
    expect(insertedSector.stateId).toBe("CA");
    expect(insertedSector.sectorType).toBe("energy");
    expect(insertedSector.countryId).toBe("UK");
  });

  it("returns a friendly error when the unique sector index loses a race", async () => {
    const corpId = new ObjectId();

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);

    const { requireCorporationActionsEnabled } =
      await import("@/lib/api/requireCorporationActions");
    vi.mocked(requireCorporationActionsEnabled).mockResolvedValue(null);

    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });

    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        countryId: "US",
        type: "energy",
        liquidCapital: 5_000_000,
        liquidCurrencyCode: "USD",
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);

    db.collectionMocks.states.findOne.mockResolvedValue({
      _id: "CA",
      name: "Cross-Border Test State",
      countryId: "UK",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);
    db.collectionMocks.corporateSectors.insertOne.mockRejectedValue(
      new MongoServerError({
        message:
          "E11000 duplicate key error collection: corporateSectors index: corporateSectors_corporationId_stateId_sectorType dup key",
        code: 11000,
        keyPattern: { corporationId: 1, stateId: 1, sectorType: 1 },
      })
    );

    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/corporations/1/sectors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stateId: "CA" }),
    });

    const response = await POST(request, { params: Promise.resolve({ id: "1" }) });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: "You already operate here. Open that sector to order capacity.",
      code: "CONFLICT",
      ref: expect.any(String),
    });
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.financialTxLog?.insertOne.mock.calls ?? []).toHaveLength(0);
  });

  // ticket-1022: expand body used to reject every non-US id at the Zod layer
  // (`STATE_IDS` = US HOUSE_SEATS only), so UK mining founding never reached
  // the states lookup.
  it("accepts a UK region id such as Yorkshire (YHU)", async () => {
    const corpId = new ObjectId();

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);

    const { requireCorporationActionsEnabled } =
      await import("@/lib/api/requireCorporationActions");
    vi.mocked(requireCorporationActionsEnabled).mockResolvedValue(null);

    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });

    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        countryId: "UK",
        type: "extraction",
        liquidCapital: 5_000_000,
        liquidCurrencyCode: "GBP",
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);

    db.collectionMocks.states.findOne.mockResolvedValue({
      _id: "YHU",
      name: "Yorkshire & the Humber",
      countryId: "UK",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);

    const { POST } = await import("./route");
    const request = new Request("http://localhost/api/corporations/1/sectors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stateId: "YHU" }),
    });

    const response = await POST(request, { params: Promise.resolve({ id: "1" }) });
    expect(response.status).toBe(201);
    const insertedSector = db.collectionMocks.corporateSectors.insertOne.mock.calls[0]?.[0] as {
      countryId: string;
      stateId: string;
      sectorType: string;
    };
    expect(insertedSector).toMatchObject({
      stateId: "YHU",
      countryId: "UK",
      sectorType: "extraction",
    });
  });
});
