import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { createSystemNewsPostMock, logWireEventMock, nationalizeSectorMock } = vi.hoisted(() => ({
  createSystemNewsPostMock: vi.fn(),
  logWireEventMock: vi.fn(),
  nationalizeSectorMock: vi.fn(),
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));
vi.mock("@/lib/nationalization/ownershipTransition", () => ({
  nationalizeSector: (...args: unknown[]) => nationalizeSectorMock(...args),
}));

import { executeAntagonistAction } from "./act";
import { buildAntagonistBrief } from "./brief";

function seedPendingCnWorld(db: MockDb, evilKeirConfig: Record<string, unknown>) {
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentTurn: 1,
    currentYear: 2027,
    preset: "2027-default",
    nppForeignPolicyStage: "war",
    evilKeirConfig,
  });
  db.collection("countryGameStates").findOne.mockResolvedValue(null);
  db.collection("governmentFormations").findOne.mockResolvedValue({
    _id: "CN",
    countryId: "CN",
    status: "pending",
    presidentNppId: null,
    pmNppId: null,
    hosNppId: null,
  });
  db.collection("federalBudget").findOne.mockResolvedValue({
    gdp: 18_000_000,
    debtToGdpRatio: 80,
    surplus: 0,
    debt: { total: 14_400_000 },
    revenue: { income: 4_000 },
    spending: { defense: 4_000 },
  });
  db.collection("governmentApprovals").findOne.mockResolvedValue({ approvalRating: 58 });
  db.collection("tradeFlowSnapshots").findOne.mockResolvedValue({ commodities: {} });
  db.collection("politicalParties").findOne.mockResolvedValue(null);
  db.collection("electedOfficials").findOne.mockResolvedValue(null);
  db.collection("npps").findOne.mockResolvedValue(null);

  for (const name of [
    "militaryUnits",
    "conflicts",
    "livingConflicts",
    "crises",
    "crisisInteractions",
    "tradeEmbargoes",
    "tariffs",
    "bills",
    "peaceOffers",
    "organizationMemberships",
    "organizationLegislation",
    "organizationMembershipProposals",
    "organizationLeadershipElections",
    "newsPosts",
    "diplomaticThreads",
    "bilateralPacts",
    "bilateralStanding",
    "nppForeignPolicyDecisions",
    "electedOfficials",
    "countryGameStates",
    "countryAlignments",
  ]) {
    const mockFind = db.collection(name).find();
    mockFind.sort = vi.fn().mockReturnValue(mockFind);
    mockFind.limit = vi.fn().mockReturnValue(mockFind);
    mockFind.toArray.mockResolvedValue([]);
  }
  db.collection("nppForeignPolicyDecisions").insertOne.mockResolvedValue({
    insertedId: new ObjectId(),
  });
}

describe("antagonist CN pending-government head resolution", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  it("logs shadow-mode audit cleanly when CN formation is pending with no seated head", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "shadow",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });

    const outcome = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: { type: "wire_communique", headline: "Stability and Dialogue" },
      rationale: "Turn 1 calibrated posture.",
      modelUsed: "muse-spark-open",
      fallbackUsed: false,
      dryRun: true,
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({
      ok: true,
      executed: false,
      shadow: true,
      mode: "shadow",
    });
    expect(db.collection("nppForeignPolicyDecisions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "CN",
        source: "evil-keir",
        executionStatus: "planned",
        executed: false,
        headNppName: "China Pending Executive",
      })
    );
    expect(createSystemNewsPostMock).not.toHaveBeenCalled();
    expect(logWireEventMock).not.toHaveBeenCalled();
  });

  it("resolves seated executive official in electedOfficials when CN formation is pending (active)", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const seatedHeadId = new ObjectId();
    db.collection("electedOfficials")
      .find()
      .toArray.mockResolvedValue([{ officeType: "president", nppId: seatedHeadId }]);
    db.collection("npps").findOne.mockResolvedValue({
      _id: seatedHeadId,
      name: "Seated CN President",
      party: "1",
      personality: { ambition: 60 },
      policies: { economic: 0, domainPositions: { trade: 0, defense: 0 } },
    });

    const brief = await buildAntagonistBrief(db as unknown as Db, "CN");
    expect(brief.government.formed).toBe(false);
    expect(brief.government.headNppId).toBe(seatedHeadId.toString());
    expect(brief.government.headNppName).toBe("Seated CN President");

    const outcome = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: { type: "wire_communique", headline: "China Reaffirms Dialogue" },
      rationale: "Active turn with seated head fallback.",
      modelUsed: "muse-spark-open",
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: true, mode: "active" });
    expect(logWireEventMock).toHaveBeenCalledTimes(1);
    expect(db.collection("nppForeignPolicyDecisions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "CN",
        headNppId: seatedHeadId,
        headNppName: "Seated CN President",
        executed: true,
      })
    );
  });

  it("falls back to ruling party chairId NPP when no executive official is seated (active)", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const chairNppId = new ObjectId();
    db.collection("politicalParties").findOne.mockResolvedValue({
      chairId: chairNppId,
      sequentialId: 1,
    });
    db.collection("npps").findOne.mockResolvedValue({
      _id: chairNppId,
      name: "Ruling Party Chair",
      party: "1",
      personality: { ambition: 55 },
      policies: { economic: 0, domainPositions: { trade: 0, defense: 0 } },
    });

    const brief = await buildAntagonistBrief(db as unknown as Db, "CN");
    expect(brief.government.headNppId).toBe(chairNppId.toString());
    expect(brief.government.headNppName).toBe("Ruling Party Chair");

    const outcome = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: { type: "no_action" },
      rationale: "Hold position on Turn 1.",
      modelUsed: "muse-spark-open",
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: false, mode: "active" });
    expect(db.collection("nppForeignPolicyDecisions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "CN",
        headNppId: chairNppId,
        headNppName: "Ruling Party Chair",
      })
    );
  });

  it("fails closed with 409 in active mode when pending CN has no seated head anywhere", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });

    const outcome = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: { type: "wire_communique", headline: "Should Block" },
      rationale: "No seated head in active mode.",
      modelUsed: "muse-spark-open",
    });

    expect(outcome.status).toBe(409);
    expect(outcome.body).toMatchObject({ ok: false });
    expect(logWireEventMock).not.toHaveBeenCalled();
  });

  it("keeps nationalize_foreign_asset 100% side-effect free in dry-run/shadow mode", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "shadow",
      aggression: "hawkish",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const sectorId = new ObjectId();

    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: {
        type: "nationalize_foreign_asset",
        sectorId: sectorId.toString(),
        targetCountryId: "US",
        compensationTier: "discounted",
      },
      rationale: "Shadow rehearsal of asset seizure response.",
      modelUsed: "muse-spark-open",
      dryRun: true,
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: false, shadow: true });
    expect(nationalizeSectorMock).not.toHaveBeenCalled();
    expect(logWireEventMock).not.toHaveBeenCalled();
  });

  it("delegates active nationalize_foreign_asset to nationalizeSector and emits country_brief", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const headId = new ObjectId();
    const sectorId = new ObjectId();
    const ownerCorpId = new ObjectId();
    const natCorpId = new ObjectId();

    db.collection("electedOfficials")
      .find()
      .toArray.mockResolvedValue([{ officeType: "president", nppId: headId }]);
    db.collection("npps").findOne.mockResolvedValue({ _id: headId, name: "Seated RU President" });
    db.collection("corporateSectors").findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: ownerCorpId,
      countryId: "RU",
      sectorType: "energy",
    });
    db.collection("corporations").findOne.mockResolvedValue({
      _id: ownerCorpId,
      name: "Acme Oil",
      countryId: "US",
      countryOwnerId: null,
      isNationalized: false,
    });
    nationalizeSectorMock.mockResolvedValue({
      nationalCorporationId: natCorpId,
      compensationPaid: 500_000,
      resultingSectorId: sectorId,
    });

    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: {
        type: "nationalize_foreign_asset",
        sectorId: sectorId.toString(),
        targetCountryId: "US",
        compensationTier: "discounted",
      },
      rationale: "Counter-sanctions response targeting foreign energy asset.",
      modelUsed: "muse-spark-open",
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: true, executionStatus: "executed" });
    expect(nationalizeSectorMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        countryId: "RU",
        sectorId,
        tier: "discounted",
      })
    );
    expect(logWireEventMock).toHaveBeenCalledWith(
      "country_brief",
      expect.stringContaining("Acme Oil")
    );
  });

  it("rejects nationalize_foreign_asset when the target sector is domestically owned", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "hawkish",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const headId = new ObjectId();
    const sectorId = new ObjectId();
    const ownerCorpId = new ObjectId();

    db.collection("electedOfficials")
      .find()
      .toArray.mockResolvedValue([{ officeType: "president", nppId: headId }]);
    db.collection("npps").findOne.mockResolvedValue({ _id: headId, name: "Seated RU President" });
    db.collection("corporateSectors").findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: ownerCorpId,
      countryId: "RU",
      sectorType: "energy",
    });
    db.collection("corporations").findOne.mockResolvedValue({
      _id: ownerCorpId,
      name: "Domestic Energy",
      countryId: "RU",
      countryOwnerId: null,
      isNationalized: false,
    });

    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: {
        type: "nationalize_foreign_asset",
        sectorId: sectorId.toString(),
      },
      rationale: "Should fail domestic check.",
      modelUsed: "muse-spark-open",
    });

    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: false, executionStatus: "rejected" });
    expect(nationalizeSectorMock).not.toHaveBeenCalled();
  });

  it("persists coalition agenda directives via set_legislative_agenda and v2 tariff fallback", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU", "UK"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const headId = new ObjectId();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 10,
      currentYear: 2027,
      preset: "2027-default",
      resetWorldId: "w1",
      metricsSystemVersion: "v2",
      legislationSystemVersion: "v2",
      resetVersionSeeds: {
        metrics: {
          worldId: "w1",
          revision: 3,
          sourceTurn: 1,
          completedAt: "2027-01-01T00:00:00.000Z",
          verificationHash: "abc",
        },
        legislation: {
          worldId: "w1",
          revision: 6,
          sourceTurn: 1,
          completedAt: "2027-01-01T00:00:00.000Z",
          verificationHash: "def",
        },
      },
      nppForeignPolicyStage: "war",
      evilKeirConfig: {
        enabled: true,
        mode: "active",
        aggression: "opportunistic",
        countries: ["CN", "RU", "UK"],
        dailyActionCap: 4,
        nukeLockoutTurn: 48,
      },
    });
    db.collection("governmentFormations").findOne.mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      status: "formed",
      pmNppId: headId,
      governingAgenda: {
        items: [{ domain: "healthcare", direction: "raise", target: 65, priority: 0.7 }],
        computedTurn: 1,
      },
    });
    db.collection("npps").findOne.mockResolvedValue({ _id: headId, name: "UK PM" });

    const agendaRes = await executeAntagonistAction(db as unknown as Db, "UK", {
      action: {
        type: "set_legislative_agenda",
        items: [{ domain: "industrial_policy", direction: "raise", priority: 1, target: 80 }],
        overrideAutoproposals: true,
        durationTurns: 48,
      },
      rationale: "Prioritize semiconductor resilience.",
    });
    expect(agendaRes.status).toBe(200);
    expect(agendaRes.body).toMatchObject({ ok: true, executed: true, executionStatus: "executed" });
    expect(db.collection("governmentFormations").updateOne).toHaveBeenCalledWith(
      { _id: "UK" },
      expect.objectContaining({
        $set: expect.objectContaining({
          governingAgenda: expect.objectContaining({
            items: [{ domain: "industrial_policy", direction: "raise", target: 80, priority: 1 }],
            directive: expect.objectContaining({
              source: "evil-keir",
              overrideAutoproposals: true,
              expiresTurn: 58,
            }),
          }),
        }),
      })
    );

    const tariffRes = await executeAntagonistAction(db as unknown as Db, "UK", {
      action: { type: "raise_tariff", targetCountryId: "US" },
      rationale: "Reciprocal trade defense on v2.",
    });
    expect(tariffRes.status).toBe(200);
    expect(tariffRes.body).toMatchObject({
      ok: true,
      executed: true,
      executionStatus: "executed",
      agendaFallback: true,
    });
    expect(db.collection("bills").insertOne).not.toHaveBeenCalled();
  });

  it("persists strategic goals and delivers AI-to-AI diplomatic notes", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const headId = new ObjectId();
    db.collection("governmentFormations").findOne.mockResolvedValue({
      _id: "CN",
      status: "formed",
      presidentNppId: headId,
    });
    db.collection("npps").findOne.mockResolvedValue({ _id: headId, name: "CN President" });
    db.collection("countryGameStates").findOne.mockImplementation(
      async (query: { _id: string }) => ({
        _id: query._id,
        antagonistStrategicGoals: [],
        antagonistDiplomaticInbox: [],
        antagonistDiplomaticOutbox: [],
      })
    );

    const goalRes = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: {
        type: "set_strategic_goal",
        targetCountryId: "RU",
        kind: "coordinate_partner",
        priority: 5,
        status: "active",
        note: "Align energy and UN posture.",
      },
      rationale: "Multi-turn coordination arc.",
    });
    expect(goalRes.status).toBe(200);
    expect(goalRes.body).toMatchObject({ ok: true, executed: true, executionStatus: "executed" });

    const noteRes = await executeAntagonistAction(db as unknown as Db, "CN", {
      action: {
        type: "send_diplomatic_note",
        targetCountryId: "RU",
        kind: "un_coordination",
        subject: "UN Vote Coordination",
        message: "Propose aligned opposition to new sanctions resolution.",
        ttlTurns: 24,
      },
      rationale: "Coordinate with Moscow.",
    });
    expect(noteRes.status).toBe(200);
    expect(noteRes.body).toMatchObject({ ok: true, executed: true, executionStatus: "executed" });
    expect(db.collection("countryGameStates").updateOne).toHaveBeenCalledWith(
      { _id: "RU" },
      expect.objectContaining({
        $set: expect.objectContaining({
          antagonistDiplomaticInbox: [
            expect.objectContaining({
              fromCountryId: "CN",
              toCountryId: "RU",
              kind: "un_coordination",
              subject: "UN Vote Coordination",
            }),
          ],
        }),
      })
    );
  });

  it("auto-enables Evil Keir for NPP-governed US/CA and stands down for player-led head", async () => {
    seedPendingCnWorld(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
      autoIncludeNppGoverned: true,
    });
    const usHeadId = new ObjectId();
    const playerCharId = new ObjectId();

    // Case 1: NPP-led US gets Evil Keir automatically
    db.collection("governmentFormations").findOne.mockResolvedValue({
      _id: "US",
      status: "formed",
      presidentNppId: usHeadId,
      presidentCharacterId: null,
    });
    db.collection("npps").findOne.mockResolvedValue({
      _id: usHeadId,
      name: "NPP US President",
    });

    const nppBrief = await buildAntagonistBrief(db as unknown as Db, "US");
    expect(nppBrief.control).toMatchObject({
      isTargeted: true,
      isActiveForCountry: true,
      isNppGoverned: true,
      hasPlayerHead: false,
      skipReason: null,
    });
    const nppAct = await executeAntagonistAction(db as unknown as Db, "US", {
      action: { type: "wire_communique", headline: "US Reaffirms Deterrence" },
      rationale: "Auto AI leadership for NPP-led US.",
    });
    expect(nppAct.status).toBe(200);
    expect(nppAct.body).toMatchObject({ ok: true, executed: true });

    // Case 2: Player-led CA stands down cleanly
    db.collection("governmentFormations").findOne.mockResolvedValue({
      _id: "CA",
      status: "formed",
      pmCharacterId: playerCharId,
      pmNppId: null,
    });
    const playerBrief = await buildAntagonistBrief(db as unknown as Db, "CA");
    expect(playerBrief.control).toMatchObject({
      isTargeted: false,
      isActiveForCountry: false,
      isNppGoverned: false,
      hasPlayerHead: true,
      skipReason: "player-led",
    });
    const playerAct = await executeAntagonistAction(db as unknown as Db, "CA", {
      action: { type: "wire_communique", headline: "Should Stand Down" },
      rationale: "Player leads CA.",
    });
    expect(playerAct.status).toBe(409);
    expect(playerAct.body).toMatchObject({ ok: false, skipReason: "player-led" });
  });
});
