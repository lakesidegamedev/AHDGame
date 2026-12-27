import { describe, expect, it } from "vitest";
import {
  MAX_DIPLOMATIC_NOTES_IN_INBOX,
  MAX_STRATEGIC_GOALS_PER_COUNTRY,
  appendDiplomaticNote,
  buildAiCoordinationSummary,
  computeAlignmentSimilarity,
  deriveBilateralPostures,
  filterActiveDiplomaticNotes,
  summarizeEmergingTheaters,
  summarizePlayerAmbitions,
  upsertStrategicGoal,
  type AntagonistDiplomaticNote,
  type AntagonistStrategicGoal,
} from "./diplomacy";

describe("antagonist diplomacy pure rules", () => {
  it("upserts, updates in place, and bounds strategic goals deterministically", () => {
    let goals: AntagonistStrategicGoal[] = [];
    const targets = ["US", "UK", "DE", "JP", "FR", "BR", "IN"];
    for (let i = 0; i < targets.length; i += 1) {
      const res = upsertStrategicGoal(
        goals,
        {
          targetCountryId: targets[i],
          kind: i % 2 === 0 ? "deter" : "build_coalition",
          priority: i === 6 ? 5 : 2,
          status: "active",
          note: `Arc ${i}`,
        },
        10 + i,
        `goal-${i}`
      );
      goals = res.goals;
      expect(res.replaced).toBe(false);
    }

    expect(goals).toHaveLength(MAX_STRATEGIC_GOALS_PER_COUNTRY);
    expect(goals[0].targetCountryId).toBe("IN");

    const updated = upsertStrategicGoal(
      goals,
      {
        targetCountryId: "IN",
        kind: "deter",
        priority: 4,
        status: "achieved",
        note: "Deterrence held.",
      },
      25,
      "unused-id"
    );
    expect(updated.replaced).toBe(true);
    expect(updated.saved.status).toBe("achieved");
    expect(updated.goals[updated.goals.length - 1].targetCountryId).toBe("IN");
  });

  it("derives bilateral postures from existing truth without duplicating relations", () => {
    expect(
      computeAlignmentSimilarity(
        { entityId: "CN", eraKey: "post", shares: { multipolar: 80, west: 20 }, nonAligned: 0 },
        { entityId: "RU", eraKey: "post", shares: { multipolar: 70, west: 10 }, nonAligned: 20 }
      )
    ).toBeCloseTo(0.8, 3);

    const postures = deriveBilateralPostures({
      selfCountryId: "CN",
      alignments: [
        { entityId: "CN", eraKey: "post", shares: { multipolar: 80, west: 20 }, nonAligned: 0 },
        { entityId: "RU", eraKey: "post", shares: { multipolar: 75, west: 5 }, nonAligned: 20 },
        { entityId: "US", eraKey: "post", shares: { multipolar: 10, west: 90 }, nonAligned: 0 },
      ],
      embargoes: [{ sourceCountry: "US", targetCountry: "CN" }],
      tariffs: [{ countryId: "US", targetOriginCountryId: "CN", rate: 25 }],
      conflicts: [],
      orgStatements: [
        { proposingCountryId: "RU", subjectCountryId: "CN", stance: "endorse" },
        { proposingCountryId: "US", subjectCountryId: "CN", stance: "condemn" },
      ],
      strategicGoals: [
        {
          id: "g1",
          targetCountryId: "RU",
          kind: "coordinate_partner",
          priority: 5,
          status: "active",
          note: "Coordinate UN votes",
          createdTurn: 1,
          updatedTurn: 2,
        },
      ],
      recentNotePeers: ["RU"],
      playerCountryIds: ["US"],
    });

    const ru = postures.find((p) => p.targetCountryId === "RU");
    const us = postures.find((p) => p.targetCountryId === "US");
    expect(ru?.stance).toBe("cooperative");
    expect(ru?.activeGoalKinds).toEqual(["coordinate_partner"]);
    expect(us?.stance).toBe("adversarial");
    expect(us?.activeEmbargoDirection).toBe("inbound");
    expect(us?.activeTariffInRate).toBe(25);
  });

  it("filters expired notes and enforces inbox bounds", () => {
    const expired: AntagonistDiplomaticNote = {
      id: "old",
      fromCountryId: "RU",
      toCountryId: "CN",
      kind: "proposal",
      subject: "Expired",
      message: "Old note",
      createdTurn: 1,
      expiresTurn: 5,
    };
    let inbox: AntagonistDiplomaticNote[] = [expired];
    for (let i = 0; i < MAX_DIPLOMATIC_NOTES_IN_INBOX + 3; i += 1) {
      inbox = appendDiplomaticNote(
        inbox,
        {
          id: `n-${i}`,
          fromCountryId: "RU",
          toCountryId: "CN",
          kind: "un_coordination",
          subject: `Vote ${i}`,
          message: "Coordinate vote",
          createdTurn: 10 + i,
          expiresTurn: 40 + i,
        },
        10 + i,
        MAX_DIPLOMATIC_NOTES_IN_INBOX
      );
    }

    expect(inbox).toHaveLength(MAX_DIPLOMATIC_NOTES_IN_INBOX);
    expect(inbox.some((n) => n.id === "old")).toBe(false);
    expect(filterActiveDiplomaticNotes(inbox, 100)).toEqual([]);
  });

  it("summarizes player ambitions, AI coordination, and emerging 2027 theaters", () => {
    const ambitions = summarizePlayerAmbitions({
      selfCountryId: "CN",
      playerCountryIds: ["US", "CN"],
      bills: [
        { id: "b1", countryId: "US", title: "Chip Act", status: "active", category: "trade" },
      ],
      conflicts: [{ id: "pacific", sideA: ["CN"], sideB: ["US"] }],
      tariffs: [{ countryId: "US", targetOriginCountryId: "CN", rate: 30 }],
      embargoes: [{ sourceCountry: "US", targetCountry: "RU" }],
      pendingOrgProposals: [
        { id: "p1", organizationId: "un", proposingCountryId: "US", type: "sanctions" },
      ],
    });
    expect(ambitions).toHaveLength(1);
    expect(ambitions[0]).toMatchObject({
      countryId: "US",
      activeWarIds: ["pacific"],
      outboundTariffTargets: ["CN"],
      outboundEmbargoTargets: ["RU"],
    });

    const coord = buildAiCoordinationSummary({
      inboundNotes: [],
      outboundNotes: [],
      strategicGoals: [
        {
          id: "g1",
          targetCountryId: "RU",
          kind: "coordinate_partner",
          priority: 4,
          status: "active",
          note: "Joint posture",
          createdTurn: 1,
          updatedTurn: 1,
        },
        {
          id: "g2",
          targetCountryId: "US",
          kind: "counter_ambition",
          priority: 5,
          status: "active",
          note: "Counter tariffs",
          createdTurn: 1,
          updatedTurn: 1,
        },
      ],
      currentTurn: 10,
    });
    expect(coord.partnerTargets).toEqual(["RU"]);
    expect(coord.rivalTargets).toEqual(["US"]);

    const theaters = summarizeEmergingTheaters([
      {
        defKey: "critical_minerals_squeeze",
        status: "active",
        phaseLevel: 1,
        intensity: 45,
        tracks: { pressure: 38, "member:US": 1 },
      },
    ]);
    const minerals = theaters.find((t) => t.defKey === "critical_minerals_squeeze");
    const arctic = theaters.find((t) => t.defKey === "arctic_opening");
    expect(minerals).toMatchObject({
      status: "active",
      phaseLevel: 1,
      tracks: { pressure: 38 },
    });
    expect(arctic).toMatchObject({ status: "dormant", phaseLevel: 0, watchlisted: true });
  });
});
