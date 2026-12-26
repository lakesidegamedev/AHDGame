vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
}));

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createSystemNewsPost } from "@/lib/news";
import {
  getCoalitionPactView,
  processCoalitionPactBillBreach,
  signCoalitionPact,
  withdrawCoalitionPact,
} from "./coalitionPact";
import { PACT_BREACH_CONFIDENCE_DROP, PACT_WITHDRAW_CONFIDENCE_DROP } from "../rules/pact";

describe("coalitionPact commands", () => {
  const pmId = new ObjectId();
  const partnerChairId = new ObjectId();
  const outsiderId = new ObjectId();

  function seedBase() {
    const memory = createInMemoryDb();
    memory.seed("gameState", [{ _id: "current", currentTurn: 120 }]);
    memory.seed("governmentFormations", [
      {
        _id: "UK",
        countryId: "UK",
        status: "formed",
        pmCharacterId: pmId,
        governingPartyId: "1",
        coalitionPartyIds: ["1", "2"],
        seatsByParty: { "1": 290, "2": 60, "3": 40 },
        confidenceGauge: 75,
        confidenceGaugeHistory: [],
        updatedAt: new Date(),
      },
    ]);
    memory.seed("politicalParties", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        sequentialId: 1,
        name: "Labour Party",
        abbreviation: "LAB",
        color: "#dc241f",
        chairId: pmId,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        sequentialId: 2,
        name: "Liberal Democrats",
        abbreviation: "LD",
        color: "#faa61a",
        chairId: partnerChairId,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        sequentialId: 3,
        name: "Green Party",
        abbreviation: "GRN",
        color: "#6ab023",
        chairId: new ObjectId(),
      },
    ]);
    memory.seed("cabinetMembers", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        positionId: "health",
        party: "2",
      },
    ]);
    return memory;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows the PM to sign a pact, validates partners, and reports cabinet quota compliance", async () => {
    const memory = seedBase();
    const db = memory as unknown as Db;

    await expect(
      signCoalitionPact(
        db,
        "UK",
        { _id: outsiderId, name: "Backbencher", party: "1" },
        { partnerPartyIds: ["2"], kind: "coalition" }
      )
    ).rejects.toThrow("Only the sitting Prime Minister");

    await expect(
      signCoalitionPact(
        db,
        "UK",
        { _id: pmId, name: "PM Starmer", party: "1" },
        { partnerPartyIds: ["99"], kind: "coalition" }
      )
    ).rejects.toThrow("not an eligible parliamentary partner");

    const signed = await signCoalitionPact(
      db,
      "UK",
      { _id: pmId, name: "PM Starmer", party: "1" },
      {
        partnerPartyIds: ["2"],
        kind: "confidence_and_supply",
        promisedCabinetSeatsByParty: { "2": 2 },
        redLineDomains: ["Healthcare", "Taxation"],
      }
    );

    expect(signed.pact.kind).toBe("confidence_and_supply");
    expect(signed.pact.status).toBe("active");
    expect(signed.pact.redLineDomains).toEqual(["healthcare", "taxation"]);
    expect(signed.quotaCompliance.compliant).toBe(false);
    expect(signed.quotaCompliance.deficits).toEqual([
      { partyId: "2", promised: 2, current: 1, deficit: 1 },
    ]);
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);

    const view = await getCoalitionPactView(db, "UK");
    expect(view.pact?.id).toBe(signed.pact.id);
    expect(view.partyInfoById["2"]?.abbreviation).toBe("LD");
  });

  it("allows a partner party chair or PM to withdraw, lowers confidence, and emits a wire story", async () => {
    const memory = seedBase();
    const db = memory as unknown as Db;

    await signCoalitionPact(
      db,
      "UK",
      { _id: pmId, name: "PM Starmer", party: "1" },
      { partnerPartyIds: ["2"], kind: "coalition" }
    );
    vi.clearAllMocks();

    await expect(
      withdrawCoalitionPact(db, "UK", { _id: outsiderId, name: "Nobody", party: "2" })
    ).rejects.toThrow("Only the sitting Prime Minister or a partner party chair");

    const partnerResult = await withdrawCoalitionPact(
      db,
      "UK",
      { _id: partnerChairId, name: "LD Leader", party: "2" },
      { reason: "Cabinet seats denied" }
    );
    expect(partnerResult.brokenBy).toBe("partner");
    expect(partnerResult.pact.status).toBe("broken");
    expect(partnerResult.confidenceGauge).toBe(75 - PACT_WITHDRAW_CONFIDENCE_DROP);
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);

    // PM withdrawal test on fresh pact
    await signCoalitionPact(
      db,
      "UK",
      { _id: pmId, name: "PM Starmer", party: "1" },
      { partnerPartyIds: ["2"], kind: "coalition" }
    );
    vi.clearAllMocks();

    const pmResult = await withdrawCoalitionPact(db, "UK", {
      _id: pmId,
      name: "PM Starmer",
      party: "1",
    });
    expect(pmResult.brokenBy).toBe("pm");
    expect(pmResult.pact.status).toBe("broken");
    expect(pmResult.pact.brokenBy).toBe("pm");
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);
  });

  it("detects red-line breaches on enacted bills, strains then breaks the pact, and lowers confidence", async () => {
    const memory = seedBase();
    const db = memory as unknown as Db;
    const govMpId = new ObjectId();
    const partnerMpId = new ObjectId();

    memory.seed("characters", [
      { _id: govMpId, party: "1" },
      { _id: partnerMpId, party: "2" },
    ]);
    memory.seed("legislationTypes", [{ _id: "nhs_bill", policyDomain: "healthcare" }]);

    await signCoalitionPact(
      db,
      "UK",
      { _id: pmId, name: "PM Starmer", party: "1" },
      { partnerPartyIds: ["2"], kind: "coalition", redLineDomains: ["healthcare"] }
    );
    vi.clearAllMocks();

    const first = await processCoalitionPactBillBreach(
      db,
      {
        _id: new ObjectId(),
        title: "NHS Charges Act",
        legislationTypeId: "nhs_bill",
        votes: {
          [govMpId.toString()]: "for",
          [partnerMpId.toString()]: "against",
        },
      },
      "UK",
      121
    );
    expect(first.breached).toBe(true);
    expect(first.status).toBe("strained");
    expect(createSystemNewsPost).toHaveBeenCalledTimes(1);

    const afterFirst = await getCoalitionPactView(db, "UK");
    expect(afterFirst.confidenceGauge).toBe(75 - PACT_BREACH_CONFIDENCE_DROP);
    expect(afterFirst.pact?.breaches).toHaveLength(1);

    const second = await processCoalitionPactBillBreach(
      db,
      {
        _id: new ObjectId(),
        title: "Hospital Fees Act",
        policyDomain: "healthcare",
        votes: {
          [govMpId.toString()]: "for",
          [partnerMpId.toString()]: "against",
        },
      },
      "UK",
      122
    );
    expect(second.breached).toBe(true);
    expect(second.status).toBe("broken");

    const afterSecond = await getCoalitionPactView(db, "UK");
    expect(afterSecond.pact?.status).toBe("broken");
    expect(afterSecond.pact?.brokenBy).toBe("pm");
    expect(afterSecond.confidenceGauge).toBe(75 - PACT_BREACH_CONFIDENCE_DROP * 2);

    // Non-parliamentary countries are ignored cleanly.
    const usResult = await processCoalitionPactBillBreach(
      db,
      { _id: new ObjectId(), title: "US Bill", policyDomain: "healthcare" },
      "US",
      123
    );
    expect(usResult.breached).toBe(false);
  });
});
