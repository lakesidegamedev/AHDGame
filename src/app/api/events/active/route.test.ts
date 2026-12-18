import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/events/featureFlag", () => ({
  isPlayerRandomEventsEnabled: vi.fn(),
}));
vi.mock("@/lib/api/headOfGovernment", () => ({
  getHeadOfGovernmentCharacterId: vi.fn(),
}));

const characterId = new ObjectId();
let GET: typeof import("./route").GET;

describe("GET /api/events/active", () => {
  let db: MockDb;

  beforeAll(async () => {
    ({ GET } = await import("./route"));
  }, 30_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("eventInstances");
    db.collection("eventDefinitions");

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "user-1", character: { _id: characterId, countryId: "US" } },
    } as never);
  });

  it("returns event: null when the feature flag is off, without querying instances", async () => {
    const { isPlayerRandomEventsEnabled } = await import("@/lib/events/featureFlag");
    vi.mocked(isPlayerRandomEventsEnabled).mockResolvedValue(false);

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ event: null, lastResolved: null });
    expect(db.collectionMocks.eventInstances!.findOne).not.toHaveBeenCalled();
  });

  it("returns event: null when the flag is on but no instance is pending", async () => {
    const { isPlayerRandomEventsEnabled } = await import("@/lib/events/featureFlag");
    vi.mocked(isPlayerRandomEventsEnabled).mockResolvedValue(true);
    db.collectionMocks.eventInstances!.findOne.mockResolvedValue(null);

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ event: null, lastResolved: null });
  });

  it("routes a minister-decided country event to that cabinet holder without exposing it to the executive", async () => {
    const { getHeadOfGovernmentCharacterId } = await import("@/lib/api/headOfGovernment");
    const pmId = new ObjectId();
    vi.mocked(getHeadOfGovernmentCharacterId).mockResolvedValue(pmId);
    const { getEventHandler } = await import("@/lib/events/substrate/registry");
    const { registerEventHandler } = await import("@/lib/events/substrate/registry");
    const kind = "worldEvents.officeRoutingActiveTest";
    if (!getEventHandler(kind)) {
      registerEventHandler({
        kind,
        defaultOptionId: "ack",
        options: [
          {
            id: "ack",
            label: "Ack",
            description: "Ack",
            isDefault: true,
            outcomeTable: [{ minRoll: 1, maxRoll: 100, label: "ok", effects: [] }],
          },
        ],
      });
    }
    const { countryScopeId } = await import("@/lib/events/substrate/countryScopeId");
    const { createInMemoryDb } = await import("@/lib/test-utils/inMemoryDb");
    const { getDb } = await import("@/lib/mongodb");
    const memory = createInMemoryDb();
    memory.seed("cabinetMembers", [
      { countryId: "US", positionId: "secretary_of_state", characterId },
    ]);
    memory.seed("eventDefinitions", [
      { kind, title: "Foreign Brief", headline: "Desk", body: "Text", deciderRole: "foreign" },
    ]);
    memory.seed("eventInstances", [
      {
        _id: new ObjectId(),
        kind,
        scope: "country",
        scopeId: countryScopeId("US"),
        status: "pending",
        roll: 50,
        payload: { countryId: "US" },
        offeredAtTurn: 5,
        expiresAtRealtimeMs: Date.now() + 60_000,
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(memory as never);

    const ministerRes = await GET();
    const ministerBody = (await ministerRes.json()) as {
      event: { kind: string; deciderRole?: string } | null;
    };
    expect(ministerBody.event?.kind).toBe(kind);
    expect(ministerBody.event?.deciderRole).toBe("foreign");

    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "pm", character: { _id: pmId, countryId: "US" } },
    } as never);
    const pmRes = await GET();
    const pmBody = (await pmRes.json()) as { event: unknown };
    expect(pmBody.event).toBeNull();
  });
});
