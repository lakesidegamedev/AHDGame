import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setTurnLockFence } from "@/lib/turn/turnLockHolder";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { hashToUint32 } from "@/lib/events/substrate/rng";
import type { NPPContext } from "./context";
import { processNppPartySwitches } from "./partySwitching";

const turn = 100;
function world() {
  const { db, memory } = createTransactionalMemoryDb();
  const hex = Array.from({ length: 20000 }, (_, i) => i.toString(16).padStart(24, "0")).find(
    (id) => hashToUint32(`${id}:${turn}:npp-party-switch`) % 2048 === 0
  )!;
  const id = new ObjectId(hex);
  const person = {
    _id: id,
    countryId: "US",
    party: "1",
    homeState: "CA",
    retiredAt: null,
    currentOffice: null,
    personality: { loyalty: 20, ambition: 50, stubbornness: 50 },
    policies: { economic: -4, social: -4 },
    factionId: new ObjectId(),
  };
  const oldParty = {
    _id: new ObjectId(),
    countryId: "US",
    sequentialId: 1,
    economicPosition: 4,
    socialPosition: 4,
  };
  const newParty = {
    _id: new ObjectId(),
    countryId: "US",
    sequentialId: 2,
    economicPosition: -4,
    socialPosition: -4,
  };
  const org = { _id: "CA_2", countryId: "US", partyId: "2", stateId: "CA", organization: 10 };
  memory.seed("gameState", [
    {
      _id: "current",
      resetWorldId: "world",
      isProcessing: true,
      processingTargetTurn: turn,
      processingHolderId: "test-holder",
      processingAbandonedAt: null,
    },
  ]);
  memory.seed("npps", [person]);
  memory.seed("politicalParties", [oldParty, newParty]);
  memory.seed("statePartyOrg", [org]);
  memory.seed("states", [{ _id: "CA", countryId: "US" }]);
  memory.seed("caucusMemberships", [
    {
      _id: new ObjectId(),
      countryId: "US",
      partyId: "1",
      memberType: "npp",
      memberId: id,
      status: "active",
    },
  ]);
  const ctx = {
    db,
    now: new Date("2026-01-01Z"),
    currentTurn: turn,
    allNPPs: [person],
    nppMap: new Map([[hex, person]]),
    officialsByNPP: new Map(),
    nppCandidacies: new Set(),
    statePartyOrgs: new Map([[org._id, org]]),
    partyByCompositeKey: new Map([
      ["US:1", oldParty],
      ["US:2", newParty],
    ]),
    nppElectionEligiblePartyKeys: new Set(["US:1", "US:2"]),
  } as unknown as NPPContext;
  return { db, memory, id, person, ctx };
}

describe("autonomous party switch", () => {
  beforeEach(() => setTurnLockFence("test-holder"));
  afterEach(() => setTurnLockFence(null));
  it("moves once, closes caucus membership and updates the turn context", async () => {
    const w = world();
    expect(await processNppPartySwitches(w.ctx)).toBe(1);
    expect(w.memory.collection("npps").docs[0]).toMatchObject({
      party: "2",
      factionId: null,
      lastPartySwitchTurn: turn,
      partyAdmissionRevision: 1,
    });
    expect(w.memory.collection("caucusMemberships").docs[0].status).toBe("left");
    expect(w.person.factionId).toBeNull();
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
    expect(w.memory.collection("npps").docs[0].partyAdmissionRevision).toBe(1);
  });
  it.each(["office", "candidate", "slate"])(
    "does not switch with an authoritative %s",
    async (kind) => {
      const w = world();
      const electionId = new ObjectId();
      if (kind === "office")
        w.memory.seed("electedOfficials", [{ _id: new ObjectId(), nppId: w.id }]);
      if (kind === "candidate")
        w.memory.seed("electionCandidates", [
          { _id: new ObjectId(), nppId: w.id, status: "active", electionId },
        ]);
      if (kind === "slate")
        w.memory.seed("slateCandidates", [
          {
            _id: new ObjectId(),
            candidateId: w.id,
            candidateType: "npp",
            status: "accepted",
            electionId,
          },
        ]);
      w.memory.seed("elections", [{ _id: electionId, status: "active" }]);
      expect(await processNppPartySwitches(w.ctx)).toBe(0);
      expect(w.memory.collection("npps").docs[0].party).toBe("1");
    }
  );
  it("ignores a stale active candidate in a resolved election", async () => {
    const w = world();
    const electionId = new ObjectId();
    w.memory.seed("electionCandidates", [
      { _id: new ObjectId(), nppId: w.id, status: "active", electionId },
    ]);
    w.memory.seed("elections", [{ _id: electionId, status: "resolved" }]);
    w.ctx.nppCandidacies.add(w.id.toString());
    expect(await processNppPartySwitches(w.ctx)).toBe(1);
  });
  it("releases a filed slate from a resolved election", async () => {
    const w = world();
    const electionId = new ObjectId();
    w.memory.seed("slateCandidates", [
      { _id: new ObjectId(), candidateId: w.id, candidateType: "npp", status: "filed", electionId },
    ]);
    w.memory.seed("elections", [{ _id: electionId, status: "resolved" }]);
    expect(await processNppPartySwitches(w.ctx)).toBe(1);
  });
  it("keeps a completed but unresolved election commitment", async () => {
    const w = world();
    const electionId = new ObjectId();
    w.memory.seed("slateCandidates", [
      { _id: new ObjectId(), candidateId: w.id, candidateType: "npp", status: "filed", electionId },
    ]);
    w.memory.seed("elections", [{ _id: electionId, status: "completed" }]);
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
  });
  it("cannot enter a destination while its territory is held by another writer", async () => {
    const w = world();
    const party = w.memory
      .collection("politicalParties")
      .docs.find((row) => row.sequentialId === 2)!;
    party.territoryMutation = { token: "other", startedAt: new Date() };
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
    expect(w.memory.collection("npps").docs[0].party).toBe("1");
    expect(
      w.memory.collection("politicalParties").docs.find((row) => row.sequentialId === 1)
        ?.territoryMutation
    ).toBeUndefined();
    expect(
      w.memory.collection("politicalParties").docs.find((row) => row.sequentialId === 2)
        ?.territoryMutation
    ).toMatchObject({ token: "other" });
  });
  it("does not switch when no turn holder is registered", async () => {
    const w = world();
    setTurnLockFence(null);
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
    expect(w.memory.collection("npps").docs[0].party).toBe("1");
  });
  it("fails closed if the turn lock has been lost", async () => {
    const w = world();
    w.memory.collection("gameState").docs[0].isProcessing = false;
    await expect(processNppPartySwitches(w.ctx)).rejects.toThrow("lost its turn lock");
    expect(w.memory.collection("npps").docs[0].party).toBe("1");
  });
  it.each(["homeState", "countryId"])(
    "does not switch after a stale %s snapshot",
    async (field) => {
      const w = world();
      const snapshot = { ...w.person };
      w.ctx.allNPPs = [snapshot] as typeof w.ctx.allNPPs;
      w.ctx.nppMap = new Map([[w.id.toString(), snapshot]]) as typeof w.ctx.nppMap;
      w.memory.collection("npps").docs[0][field] = field === "homeState" ? "NY" : "UK";
      expect(await processNppPartySwitches(w.ctx)).toBe(0);
      expect(w.memory.collection("npps").docs[0].party).toBe("1");
    }
  );
  it("does not create a receipt or touch the turn when no candidates are planned", async () => {
    const w = world();
    w.ctx.allNPPs = [];
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
    expect(w.memory.collection("bankMoneyMoves").docs).toHaveLength(0);
    expect(w.memory.collection("gameState").docs[0].nppPartySwitchRevision).toBeUndefined();
    expect(
      w.memory
        .collection("politicalParties")
        .docs.every((row) => row.territoryMutation === undefined)
    ).toBe(true);
  });
  it("uses the in-flight turn when context still carries the preceding turn", async () => {
    const w = world();
    w.ctx.currentTurn = turn - 1;
    expect(await processNppPartySwitches(w.ctx, turn)).toBe(1);
  });
  it("replays a committed receipt into a stale context without a second change", async () => {
    const w = world();
    const stale = { ...w.person };
    expect(await processNppPartySwitches(w.ctx)).toBe(1);
    w.ctx.allNPPs = [stale] as typeof w.ctx.allNPPs;
    w.ctx.nppMap = new Map([[w.id.toString(), stale]]) as typeof w.ctx.nppMap;
    expect(await processNppPartySwitches(w.ctx)).toBe(1);
    expect(w.memory.collection("npps").docs[0].partyAdmissionRevision).toBe(1);
    expect(stale.party).toBe("2");
  });
  it("does not switch into a full destination", async () => {
    const w = world();
    w.memory.seed(
      "states",
      Array.from({ length: 10 }, (_, i) => ({ _id: `S${i}`, countryId: "US" }))
    );
    w.memory.seed("npps", [
      w.person,
      ...Array.from({ length: 2 }, () => ({
        _id: new ObjectId(),
        countryId: "US",
        party: "2",
        homeState: "CA",
        retiredAt: null,
      })),
    ]);
    expect(await processNppPartySwitches(w.ctx)).toBe(0);
  });
});
