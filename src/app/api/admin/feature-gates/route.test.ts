import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));

function request(body: unknown) {
  return new Request("http://localhost/api/admin/feature-gates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin feature gates foreign policy mode", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { username: "tester" },
    } as never);
  });

  it("reports the active votes rollout when the fields are absent", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { GET } = await import("./route");

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      nppForeignPolicyMode: "active",
      nppForeignPolicyStage: "votes",
    });
  });

  it("activates the planner with an admin audit stamp", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      nppForeignPolicyMode: "active",
    });
    const { POST } = await import("./route");

    const response = await POST(request({ kind: "foreign-policy-mode", value: "active" }));

    expect(response.status).toBe(200);
    const [, update] = db.collection("gameState").updateOne.mock.calls[0];
    expect(update.$set).toMatchObject({
      nppForeignPolicyMode: "active",
      nppForeignPolicyModeBy: "tester",
    });
    expect(update.$set.nppForeignPolicyModeAt).toBeTruthy();
    await expect(response.json()).resolves.toMatchObject({ nppForeignPolicyMode: "active" });
  });

  it("rejects unknown rollout values", async () => {
    const { POST } = await import("./route");

    const response = await POST(request({ kind: "foreign-policy-mode", value: "unbounded" }));

    expect(response.status).toBe(400);
    expect(db.collection("gameState").updateOne).not.toHaveBeenCalled();
  });

  it("advances the active rollout stage with an admin audit stamp", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      nppForeignPolicyMode: "active",
      nppForeignPolicyStage: "trade",
    });
    const { POST } = await import("./route");

    const response = await POST(request({ kind: "foreign-policy-stage", value: "trade" }));

    expect(response.status).toBe(200);
    const [, update] = db.collection("gameState").updateOne.mock.calls[0];
    expect(update.$set).toMatchObject({
      nppForeignPolicyStage: "trade",
      nppForeignPolicyStageBy: "tester",
    });
    expect(update.$set.nppForeignPolicyStageAt).toBeTruthy();
  });

  it("defaults NPP entry viability to observe and allows explicit enforcement", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { GET, POST } = await import("./route");

    const getResponse = await GET();
    await expect(getResponse.json()).resolves.toMatchObject({
      nppEntryViabilityMode: "observe",
    });

    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      nppEntryViabilityMode: "enforce",
    });
    const postResponse = await POST(
      request({ kind: "npp-entry-viability-mode", value: "enforce" })
    );

    expect(postResponse.status).toBe(200);
    const [, update] = db.collection("gameState").updateOne.mock.calls[0];
    expect(update.$set).toMatchObject({
      nppEntryViabilityMode: "enforce",
      nppEntryViabilityModeBy: "tester",
    });
    expect(update.$set.nppEntryViabilityModeAt).toBeTruthy();
  });

  it("refuses the frontier-entry experiment gate: no admin path may arm it (#991)", async () => {
    const { POST } = await import("./route");

    const response = await POST(
      request({ kind: "boolean", key: "frontierEntryExperimentEnabled", value: true })
    );

    expect(response.status).toBe(400);
    expect(db.collection("gameState").updateOne).not.toHaveBeenCalled();
  });

  it("reports all reset-era versions as v1 on an existing world", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { GET } = await import("./route");

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      resetSystemVersions: {
        metrics: "v1",
        legislation: "v1",
        cabinet: "v1",
        demographics: "v1",
      },
      resetV2Ready: { metrics: true, legislation: true, cabinet: true },
    });
  });

  it("allows an admin to select the completed metrics v2 path for the next reset", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { POST } = await import("./route");

    const response = await POST(
      request({ kind: "reset-system-version", system: "metrics", value: "v2" })
    );

    expect(response.status).toBe(200);
    const [, update] = db.collection("gameState").updateOne.mock.calls[0];
    expect(update.$set).toMatchObject({
      "resetSystemSelections.metrics": "v2",
      "resetSystemSelectionsAudit.metrics": { by: "tester" },
    });
  });

  it("allows an admin to select v1 with an audit stamp", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { POST } = await import("./route");

    const response = await POST(
      request({ kind: "reset-system-version", system: "legislation", value: "v1" })
    );

    expect(response.status).toBe(200);
    const [, update] = db.collection("gameState").updateOne.mock.calls[0];
    expect(update.$set).toMatchObject({
      "resetSystemSelections.legislation": "v1",
      "resetSystemSelectionsAudit.legislation": { by: "tester" },
    });
    expect(update.$set["resetSystemSelectionsAudit.legislation"].at).toBeTruthy();
    expect(update.$set).not.toHaveProperty("metricsSystemVersion");
    expect(update.$set).not.toHaveProperty("cabinetSystemVersion");
  });

  it("rejects unknown versions and system names", async () => {
    const { POST } = await import("./route");

    expect(
      (await POST(request({ kind: "reset-system-version", system: "metrics", value: "v3" }))).status
    ).toBe(400);
    expect(
      (await POST(request({ kind: "reset-system-version", system: "treasury", value: "v1" })))
        .status
    ).toBe(400);
    expect(db.collection("gameState").updateOne).not.toHaveBeenCalled();
  });

  it("defaults appropriations switches off and toggles them with start-turn stamping and indexes", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 52 });
    const { GET, POST } = await import("./route");

    const initial = await GET();
    await expect(initial.json()).resolves.toMatchObject({
      booleans: {
        appropriationsEnabled: false,
        universalTaxesEnabled: false,
        annualAppropriationsEnforcementEnabled: false,
      },
    });

    db.collection("gameState")
      .findOne.mockResolvedValueOnce({ _id: "current", currentTurn: 52 })
      .mockResolvedValueOnce({
        _id: "current",
        currentTurn: 52,
        appropriationsEnabled: true,
        appropriationsStartTurn: 52,
      });
    const enabled = await POST(
      request({ kind: "boolean", key: "appropriationsEnabled", value: true })
    );
    expect(enabled.status).toBe(200);
    const [, enableUpdate] = db.collection("gameState").updateOne.mock.calls[0];
    expect(enableUpdate.$set).toMatchObject({
      appropriationsEnabled: true,
      appropriationsStartTurn: 52,
      appropriationsEnabledBy: "tester",
    });
    expect(db.collection("bills").createIndex).toHaveBeenCalled();
    expect(db.collection("stateBills").createIndex).toHaveBeenCalled();
    await expect(enabled.json()).resolves.toMatchObject({
      booleans: { appropriationsEnabled: true },
    });

    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 52,
      appropriationsEnabled: false,
    });
    const disabled = await POST(
      request({ kind: "boolean", key: "appropriationsEnabled", value: false })
    );
    expect(disabled.status).toBe(200);
    const [, disableUpdate] = db.collection("gameState").updateOne.mock.calls[1];
    expect(disableUpdate.$set).toMatchObject({ appropriationsEnabled: false });
    expect(disableUpdate.$unset).toMatchObject({
      appropriationsStartTurn: "",
      appropriationsEnabledBy: "",
      appropriationsEnabledAt: "",
    });

    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      annualAppropriationsEnforcementEnabled: true,
    });
    const enforced = await POST(
      request({ kind: "boolean", key: "annualAppropriationsEnforcementEnabled", value: true })
    );
    expect(enforced.status).toBe(200);
    const [, enforceUpdate] = db.collection("gameState").updateOne.mock.calls[2];
    expect(enforceUpdate.$set).toMatchObject({
      annualAppropriationsEnforcementEnabled: true,
      annualAppropriationsEnforcementEnabledBy: "tester",
    });
    vi.unstubAllEnvs();
  });

  it("defaults partyPurgeEnabled off and toggles it with admin audit stamps", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current" });
    const { GET, POST } = await import("./route");

    const initial = await GET();
    await expect(initial.json()).resolves.toMatchObject({
      booleans: { partyPurgeEnabled: false },
    });

    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      partyPurgeEnabled: true,
    });
    const enabled = await POST(request({ kind: "boolean", key: "partyPurgeEnabled", value: true }));
    expect(enabled.status).toBe(200);
    const [, enableUpdate] = db.collection("gameState").updateOne.mock.calls[0];
    expect(enableUpdate.$set).toMatchObject({
      partyPurgeEnabled: true,
      partyPurgeEnabledBy: "tester",
    });
    await expect(enabled.json()).resolves.toMatchObject({
      booleans: { partyPurgeEnabled: true },
    });

    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      partyPurgeEnabled: false,
    });
    const disabled = await POST(
      request({ kind: "boolean", key: "partyPurgeEnabled", value: false })
    );
    expect(disabled.status).toBe(200);
    const [, disableUpdate] = db.collection("gameState").updateOne.mock.calls[1];
    expect(disableUpdate.$set).toMatchObject({ partyPurgeEnabled: false });
    expect(disableUpdate.$unset).toMatchObject({
      partyPurgeEnabledBy: "",
      partyPurgeEnabledAt: "",
    });
  });
});
