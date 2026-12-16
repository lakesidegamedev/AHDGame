/**
 * Ticket #1183 — the Actions-page crisis card offered every global-response
 * option as clickable, including ones the nation cannot meet the campaign
 * requirement for. Clicking one is a guaranteed refusal. The crisis detail page
 * already greys those out from `campaignBrief.optionAvailability`; this feed has
 * to carry the same verdict so both surfaces agree.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { CrisisLeaderResponse } from "@/lib/db/types/crisis";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));

let db: MockDb;

const crisisId = new ObjectId();
const characterId = new ObjectId();

const BLOC_OPTIONS = [
  {
    optionId: "allied_support",
    label: "Support the alliance line",
    description: "Contribute money, logistics, and diplomatic backing.",
    nextNodeId: null,
    effects: [],
    campaignRequirement: {
      allowedStages: ["posture", "mobilization", "operations"],
      minMilitaryReadiness: 42,
      minLogistics: 38,
    },
  },
  {
    optionId: "allied_mediation",
    label: "Demand negotiations",
    description: "Press the alliance toward talks.",
    nextNodeId: null,
    effects: [],
  },
];

const NODE = {
  nodeId: "response",
  type: "choice" as const,
  title: "Berlin Crisis: the alliance consults",
  description: "The alliance wants a common position.",
  requiredRoles: ["headOfState"],
  timeLimitMinutes: 1440,
  options: BLOC_OPTIONS,
  optionsByRole: { bloc: BLOC_OPTIONS },
};

function makeCrisis() {
  return {
    _id: crisisId,
    name: "Berlin Crisis",
    description: "Governments are called to respond.",
    scope: "global",
    countryIds: [],
    regionIds: [],
    status: "active",
    startTurn: 1,
    effects: [],
    interactionDefinition: { decisionTree: [NODE] },
    globalResponse: {
      conflictKey: "berlin",
      eventKey: "berlin_bloc",
      roleByCountry: { US: "bloc" },
      defaultOptionIdByRole: { bloc: "allied_mediation" },
      outcomes: [],
      defaultOutcomeId: "stalemate",
    },
  };
}

function makeInteraction() {
  const leaderResponses: CrisisLeaderResponse[] = [];
  return {
    _id: new ObjectId(),
    crisisId,
    decisionTree: [NODE],
    currentNodeId: "response",
    resolutionPath: [],
    contributors: [],
    collectiveCurrent: 0,
    collectiveTarget: null,
    decisionDeadline: null,
    resolvedAt: null,
    leaderResponses,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function mockInteractions(...interactions: unknown[]) {
  db.collectionMocks["crisisInteractions"]!.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(interactions),
  });
}

let GET: typeof import("./route").GET;

// Compile the route's full dependency graph before timing individual requests.
// A timed-out import can otherwise finish during the next test and reuse its DB.
beforeAll(async () => {
  ({ GET } = await import("./route"));
}, 60_000);

async function get() {
  return GET(new Request("http://localhost/api/crises/active-for-character"));
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  [
    "crises",
    "crisisInteractions",
    "livingConflicts",
    "federalBudget",
    "governmentApprovals",
    "militaryUnits",
  ].forEach((c) => db.collection(c));

  db.collectionMocks["crises"]!.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([makeCrisis()]),
  });
  mockInteractions(makeInteraction());
  db.collectionMocks["livingConflicts"]!.findOne.mockResolvedValue(null);
  db.collectionMocks["federalBudget"]!.findOne.mockResolvedValue({
    countryId: "US",
    gdp: 1_000_000_000_000,
    treasuryBalance: 50_000_000_000,
  });
  db.collectionMocks["governmentApprovals"]!.findOne.mockResolvedValue({ approvalRating: 60 });

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: {
      userId: new ObjectId().toString(),
      username: "leader",
      email: "leader@example.com",
      role: "user",
      isAdmin: false,
      hasCharacter: true,
      character: {
        _id: characterId,
        name: "Test Leader",
        countryId: "US",
        homeState: "US-NY",
        currentOffice: { type: "president" },
      },
    },
  } as unknown as Awaited<ReturnType<typeof requireAuthWithCharacter>>);
});

describe("GET /api/crises/active-for-character — option availability", () => {
  it("marks an option the nation cannot support as ineligible, with the reason", async () => {
    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        optionAvailability: Record<string, { eligible: boolean; reasons: string[] }> | null;
      }>;
    };

    const availability = body.crises[0]?.optionAvailability;
    expect(availability?.allied_support?.eligible).toBe(false);
    expect(availability?.allied_support?.reasons.join(" ")).toMatch(/military readiness 42/);
  });

  it("leaves an option with no campaign requirement eligible", async () => {
    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        optionAvailability: Record<string, { eligible: boolean; reasons: string[] }> | null;
      }>;
    };

    expect(body.crises[0]?.optionAvailability?.allied_mediation?.eligible).toBe(true);
  });
});

describe("GET /api/crises/active-for-character: domestic bank response", () => {
  it("shows the bank response choices to the seated finance minister in the affected country", async () => {
    const responseNode = {
      nodeId: "response",
      type: "choice" as const,
      title: "Domestic bank response",
      description: "Choose a funded response.",
      requiredRoles: ["headOfState", "financeMinister", "centralBankChair"],
      timeLimitMinutes: null,
      options: [
        {
          optionId: "recapitalize",
          label: "Recapitalize",
          description: "Funded recapitalization.",
          nextNodeId: "terminal",
          effects: [],
        },
      ],
    };
    const crisis = {
      ...makeCrisis(),
      name: "Domestic Bank Stress",
      scope: "country",
      countryIds: ["IE"],
      globalResponse: undefined,
      interactionDefinition: { decisionTree: [responseNode] },
    };
    const interaction = {
      ...makeInteraction(),
      decisionTree: [responseNode],
      currentNodeId: "response",
    };
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([crisis]),
    });
    mockInteractions(interaction);
    db.collection("cabinetMembers");
    db.collection("centralBanks");
    db.collection("governmentFormations");
    db.collection("electedOfficials");
    db.collection("politicalParties");
    db.collectionMocks["cabinetMembers"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["centralBanks"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["politicalParties"]!.findOne.mockResolvedValue(null);

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        username: "minister",
        email: "minister@example.com",
        role: "user",
        isAdmin: false,
        hasCharacter: true,
        character: {
          _id: characterId,
          name: "Finance Minister",
          countryId: "IE",
          homeState: "IE-D",
          currentOffice: { type: "parliamentaryCabinet", positionId: "minister_for_finance" },
        },
      },
    } as unknown as Awaited<ReturnType<typeof requireAuthWithCharacter>>);

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        canInteract: boolean;
        currentNode: { options: Array<{ optionId: string }> };
      }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]?.canInteract).toBe(true);
    expect(body.crises[0]?.currentNode.options.map((option) => option.optionId)).toEqual([
      "recapitalize",
    ]);
  });
});

describe("GET /api/crises/active-for-character — query volume", () => {
  it("batches distinct conflicts and reuses the nation's capability across actionable cards", async () => {
    const first = makeCrisis();
    const second = {
      ...first,
      _id: new ObjectId(),
      globalResponse: { ...first.globalResponse, campaign: { stage: "posture" } },
    };
    const third = {
      ...first,
      _id: new ObjectId(),
      globalResponse: { ...first.globalResponse, conflictKey: "vietnam" },
    };
    const crises = [first, second, third];
    mockInteractions(...crises.map((crisis) => ({ ...makeInteraction(), crisisId: crisis._id })));
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(crises),
    });
    const berlinState = { defKey: "berlin", campaign: { stage: "settlement" } };
    const conflicts = db.collectionMocks["livingConflicts"]!;
    conflicts.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([berlinState]) });
    conflicts.findOne.mockImplementation(async ({ defKey }) =>
      defKey === "berlin" ? berlinState : null
    );

    const res = await get();
    const body = (await res.json()) as { crises: import("./route").ActiveCrisisForCharacter[] };

    expect(body.crises).toHaveLength(3);
    const availability = body.crises.map((entry) => entry.optionAvailability);
    expect(availability).toEqual(
      crises.map(() =>
        expect.objectContaining({
          allied_support: expect.objectContaining({ eligible: false }),
          allied_mediation: expect.objectContaining({ eligible: true }),
        })
      )
    );
    for (const [index, crisis] of crises.entries()) {
      const entry = body.crises.find(({ crisis: card }) => String(card._id) === String(crisis._id));
      const reasons = entry?.optionAvailability?.allied_support?.reasons.join(" ");
      expect(reasons).toMatch(/military readiness 42/);
      expect(reasons?.includes("Available during")).toBe(index === 0);
    }
    expect(db.collectionMocks["federalBudget"]!.findOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks["governmentApprovals"]!.findOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks["militaryUnits"]!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks["crisisInteractions"]!.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks["crisisInteractions"]!.findOne).not.toHaveBeenCalled();
    expect(conflicts.find).toHaveBeenCalledTimes(1);
    expect(conflicts.find).toHaveBeenCalledWith({ defKey: { $in: ["berlin", "vietnam"] } });
    expect(conflicts.findOne).not.toHaveBeenCalled();
  });

  it("skips conflict reads when the global prompt is resolved", async () => {
    mockInteractions({ ...makeInteraction(), resolvedAt: new Date() });

    const res = await get();
    expect(await res.json()).toMatchObject({ crises: [] });
    expect(db.collectionMocks["livingConflicts"]!.find).not.toHaveBeenCalled();
    expect(db.collectionMocks["livingConflicts"]!.findOne).not.toHaveBeenCalled();
  });
});

describe("GET /api/crises/active-for-character — aid nodes", () => {
  const AID_NODE = {
    ...NODE,
    type: "aid" as const,
    requiredRoles: ["headOfState"],
    optionsByRole: undefined,
    options: [
      { optionId: "aid_skip", label: "No Aid", description: "No contribution.", effects: [] },
      { optionId: "aid_contribute", label: "Send Aid", description: "Contribute.", effects: [] },
    ],
  };

  function stubAidCrisis() {
    const crisis = {
      ...makeCrisis(),
      scope: "country",
      countryIds: ["US"],
      globalResponse: undefined,
      interactionDefinition: { decisionTree: [AID_NODE] },
    };
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([crisis]),
    });
    mockInteractions({
      ...makeInteraction(),
      decisionTree: [AID_NODE],
    });
  }

  it("offers the prompt", async () => {
    stubAidCrisis();

    const res = await get();
    const body = (await res.json()) as { crises: Array<{ canInteract: boolean }> };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.canInteract).toBe(true);
  });
});

/**
 * Players reported active recessions they never saw. `shouldShowCrisisOnActionsPage`
 * dropped any crisis whose prompt the character could not take, so a Recession —
 * whose only node is gated on `headOfState` — was invisible to everyone in the
 * country but its leader, and invisible to the leader too once they answered,
 * while it went on draining GDP, employment, confidence and approval for the rest
 * of its run. It must stay on the page as an effects-only card.
 */
describe("GET /api/crises/active-for-character — an active crisis the character cannot act on", () => {
  const STIMULUS_NODE = {
    nodeId: "stimulus",
    type: "choice" as const,
    title: "Recession response",
    description: "The economy is in recession. What is your fiscal response?",
    requiredRoles: ["headOfState"],
    timeLimitMinutes: null,
    options: [
      { optionId: "stimulus_austerity", label: "Austerity", description: "Cut.", effects: [] },
    ],
    optionsByRole: undefined,
  };

  const RECESSION_EFFECT = {
    effectType: "tick" as const,
    targetType: "metric" as const,
    metricCategory: "economic",
    metricField: "gdpGrowth",
    sectorType: null,
    strategyId: null,
    value: -0.66,
    label: "GDP contraction from recession",
  };

  function stubRecession(interactionOverrides: Record<string, unknown> = {}) {
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...makeCrisis(),
          name: "Recession",
          scope: "country",
          countryIds: ["US"],
          effects: [RECESSION_EFFECT],
          globalResponse: undefined,
          interactionDefinition: { decisionTree: [STIMULUS_NODE] },
        },
      ]),
    });
    mockInteractions({
      ...makeInteraction(),
      decisionTree: [STIMULUS_NODE],
      currentNodeId: "stimulus",
      ...interactionOverrides,
    });
  }

  /** Re-auth as an ordinary backbencher who holds no executive role. */
  async function authAsBackbencher() {
    ["governmentFormations", "electedOfficials"].forEach((c) => db.collection(c));
    db.collectionMocks["governmentFormations"]!.findOne.mockResolvedValue(null);
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        username: "backbencher",
        email: "backbencher@example.com",
        role: "user",
        isAdmin: false,
        hasCharacter: true,
        character: {
          _id: characterId,
          name: "Test Backbencher",
          countryId: "US",
          homeState: "US-NY",
          currentOffice: { type: "houseRep" },
        },
      },
    } as unknown as Awaited<ReturnType<typeof requireAuthWithCharacter>>);
  }

  it("shows the crisis to a player who cannot answer it, without the prompt", async () => {
    stubRecession();
    await authAsBackbencher();

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        crisis: { name: string; effects: unknown[] };
        currentNode: unknown;
        canInteract: boolean;
      }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.crisis.name).toBe("Recession");
    expect(body.crises[0]!.crisis.effects).toHaveLength(1);
    // The decision is not theirs, so it is stripped — but they still see the hit.
    expect(body.crises[0]!.canInteract).toBe(false);
    expect(body.crises[0]!.currentNode).toBeNull();
  });

  it("keeps the crisis on the leader's page after they have answered it", async () => {
    stubRecession({ resolvedAt: new Date(), currentNodeId: null });

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{ crisis: { name: string }; canInteract: boolean }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.crisis.name).toBe("Recession");
    expect(body.crises[0]!.canInteract).toBe(false);
  });

  it("still offers the prompt to the leader while it is unanswered", async () => {
    stubRecession();

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{ canInteract: boolean; currentNode: { nodeId: string } | null }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.canInteract).toBe(true);
    expect(body.crises[0]!.currentNode?.nodeId).toBe("stimulus");
  });
});

/**
 * The feed carries the same interaction document the crisis page reads, so it
 * has to redact the same things — otherwise the Actions poll is the cheaper way
 * to read a ledger the crisis page deliberately hides — and it has to put a
 * decision the character can actually take above the ambient cards that now
 * accompany it.
 */
describe("GET /api/crises/active-for-character — redaction and ordering", () => {
  const OTHERS_COVERT = {
    countryId: "RU",
    characterId: new ObjectId(),
    characterName: "Other Leader",
    nodeId: "response",
    optionId: "allied_support",
    optionLabel: "Support the alliance line",
    visibility: "covert" as const,
    respondedAt: new Date(),
  };

  it("redacts another government's covert choice", async () => {
    mockInteractions({
      ...makeInteraction(),
      leaderResponses: [OTHERS_COVERT],
    });

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        interaction: { leaderResponses: Array<{ optionId: string; optionLabel: string }> } | null;
      }>;
    };

    const responses = body.crises[0]!.interaction!.leaderResponses;
    expect(responses[0]!.optionId).toBe("undisclosed");
    expect(responses[0]!.optionLabel).toBe("Undisclosed action");
  });

  it("sends no response ledger at all once the leader has answered", async () => {
    // Having answered, they can no longer act, so the entry survives only as an
    // ambient card and the whole interaction is stripped. The full ledger, with
    // their own covert choice legible, stays on the crisis page.
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...makeCrisis(),
          effects: [{ effectType: "tick", targetType: "metric", value: -0.2, label: "drag" }],
        },
      ]),
    });
    mockInteractions({
      ...makeInteraction(),
      leaderResponses: [{ ...OTHERS_COVERT, countryId: "US" }],
    });

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{
        crisis: { interactionDefinition?: unknown };
        interaction: unknown;
        canInteract: boolean;
        currentNode: unknown;
      }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.canInteract).toBe(false);
    expect(body.crises[0]!.interaction).toBeNull();
    expect(body.crises[0]!.currentNode).toBeNull();
    expect(body.crises[0]!.crisis.interactionDefinition).toBeUndefined();
  });

  it("puts the decision the leader can take above the ambient cards", async () => {
    const ambientId = new ObjectId();
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        // Ambient, and newer — it would sort first on recency alone.
        {
          ...makeCrisis(),
          _id: ambientId,
          name: "Trade War",
          scope: "global",
          startTurn: 99,
          effects: [{ effectType: "tick", targetType: "metric", value: -0.2, label: "drag" }],
          globalResponse: undefined,
          interactionDefinition: undefined,
        },
        { ...makeCrisis(), startTurn: 1 },
      ]),
    });
    mockInteractions(makeInteraction());

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{ crisis: { name: string }; canInteract: boolean }>;
    };

    expect(body.crises).toHaveLength(2);
    expect(body.crises[0]!.canInteract).toBe(true);
    expect(body.crises[0]!.crisis.name).toBe("Berlin Crisis");
    expect(body.crises[1]!.crisis.name).toBe("Trade War");
  });
});

describe("GET /api/crises/active-for-character — a character with no country", () => {
  it("sends no response ledger at all", async () => {
    mockInteractions({
      ...makeInteraction(),
      leaderResponses: [
        {
          countryId: "RU",
          characterId: new ObjectId(),
          characterName: "Other Leader",
          nodeId: "response",
          optionId: "allied_support",
          optionLabel: "Support the alliance line",
          visibility: "covert" as const,
          respondedAt: new Date(),
        },
      ],
    });
    db.collectionMocks["crises"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...makeCrisis(),
          globalResponse: undefined,
          effects: [{ effectType: "tick", targetType: "metric", value: -0.2, label: "drag" }],
        },
      ]),
    });
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        username: "stateless",
        email: "stateless@example.com",
        role: "user",
        isAdmin: false,
        hasCharacter: true,
        character: {
          _id: characterId,
          name: "Stateless",
          countryId: undefined,
          homeState: undefined,
          currentOffice: { type: "president" },
        },
      },
    } as unknown as Awaited<ReturnType<typeof requireAuthWithCharacter>>);

    const res = await get();
    const body = (await res.json()) as {
      crises: Array<{ interaction: { leaderResponses: unknown[] } | null }>;
    };

    expect(body.crises).toHaveLength(1);
    expect(body.crises[0]!.interaction?.leaderResponses ?? []).toEqual([]);
  });
});
