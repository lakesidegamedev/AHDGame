import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, bulkOps } from "@/lib/test-utils/mockDb";
import type { NPP, Election, ElectionCandidate } from "@/lib/db/types";
import type { NPPContext } from "./context";
import {
  slateSuppressesIncumbentDefense,
  slateSuppressesAutoPick,
  slateProtectsCandidacy,
  reconcileSlateMoves,
  type SlateOverrideMaps,
} from "./slateOverride";

vi.mock("@/lib/elections/engine/tallyCleaner", () => ({
  removeWithdrawnCandidateFromTally: vi.fn().mockResolvedValue(undefined),
}));

const PARTY = "12";
const ELECTION_ID = new ObjectId();

function makeNPP(overrides: Partial<NPP> = {}): NPP {
  return {
    _id: new ObjectId(),
    name: "Test NPP",
    party: PARTY,
    personality: { loyalty: 80, ambition: 50, stubbornness: 20 },
    ...overrides,
  } as NPP;
}

function makeElection(id = ELECTION_ID): Election {
  return { _id: id, electionType: "governor", state: "TX" } as Election;
}

/** Chair is managing (PARTY, ELECTION_ID); npp is NOT on its slate. */
function chairManagedNoSlate(): SlateOverrideMaps {
  return {
    chairManagedByPartyElection: new Set([`${PARTY}:${ELECTION_ID.toString()}`]),
    slatedElectionIdsByNpp: new Map(),
  };
}

describe("slateSuppressesIncumbentDefense (#904)", () => {
  it("suppresses defense for a compliant incumbent the chair benched from a managed race", () => {
    expect(slateSuppressesIncumbentDefense(makeNPP(), makeElection(), chairManagedNoSlate())).toBe(
      true
    );
  });

  it("does NOT suppress when the incumbent IS on that race's slate (chair kept them)", () => {
    const npp = makeNPP();
    const maps = chairManagedNoSlate();
    maps.slatedElectionIdsByNpp.set(npp._id.toString(), new Set([ELECTION_ID.toString()]));
    expect(slateSuppressesIncumbentDefense(npp, makeElection(), maps)).toBe(false);
  });

  it("does NOT suppress a non-compliant (disloyal) incumbent — they still defend", () => {
    const disloyal = makeNPP({ personality: { loyalty: 20, ambition: 50, stubbornness: 20 } });
    expect(slateSuppressesIncumbentDefense(disloyal, makeElection(), chairManagedNoSlate())).toBe(
      false
    );
  });

  it("does NOT suppress a stubborn incumbent — they still defend", () => {
    const stubborn = makeNPP({ personality: { loyalty: 80, ambition: 50, stubbornness: 90 } });
    expect(slateSuppressesIncumbentDefense(stubborn, makeElection(), chairManagedNoSlate())).toBe(
      false
    );
  });

  it("does NOT suppress when no chair slate manages that race (full autonomy)", () => {
    const empty: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set(),
      slatedElectionIdsByNpp: new Map(),
    };
    expect(slateSuppressesIncumbentDefense(makeNPP(), makeElection(), empty)).toBe(false);
  });

  it("does NOT suppress when the managed slate belongs to a different party", () => {
    const maps: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set([`99:${ELECTION_ID.toString()}`]),
      slatedElectionIdsByNpp: new Map(),
    };
    expect(slateSuppressesIncumbentDefense(makeNPP(), makeElection(), maps)).toBe(false);
  });
});

describe("slateSuppressesAutoPick (#906)", () => {
  it("holds a compliant NPP with a chair-slate assignment out of generic auto-pick", () => {
    const npp = makeNPP();
    const maps: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set([`${PARTY}:${ELECTION_ID.toString()}`]),
      slatedElectionIdsByNpp: new Map([[npp._id.toString(), new Set([ELECTION_ID.toString()])]]),
    };
    expect(slateSuppressesAutoPick(npp, maps)).toBe(true);
  });

  it("does NOT hold out a non-compliant NPP even with a slate row", () => {
    const disloyal = makeNPP({ personality: { loyalty: 10, ambition: 50, stubbornness: 20 } });
    const maps: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set([`${PARTY}:${ELECTION_ID.toString()}`]),
      slatedElectionIdsByNpp: new Map([
        [disloyal._id.toString(), new Set([ELECTION_ID.toString()])],
      ]),
    };
    expect(slateSuppressesAutoPick(disloyal, maps)).toBe(false);
  });

  it("does NOT hold out a compliant NPP with no slate assignment", () => {
    const npp = makeNPP();
    const maps: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set([`${PARTY}:${ELECTION_ID.toString()}`]),
      slatedElectionIdsByNpp: new Map(),
    };
    expect(slateSuppressesAutoPick(npp, maps)).toBe(false);
  });
});

describe("slateProtectsCandidacy (engine 6.4 consolidation)", () => {
  const nppId = new ObjectId().toString();
  const electionId = ELECTION_ID.toString();
  const empty: SlateOverrideMaps = {
    chairManagedByPartyElection: new Set(),
    slatedElectionIdsByNpp: new Map(),
  };

  it("protects an NPP the chair slated to this race", () => {
    const maps: SlateOverrideMaps = {
      ...empty,
      slatedElectionIdsByNpp: new Map([[nppId, new Set([electionId])]]),
    };
    expect(slateProtectsCandidacy(nppId, PARTY, electionId, maps)).toBe(true);
  });

  it("protects every NPP of the party in a chair-managed race", () => {
    expect(slateProtectsCandidacy(nppId, PARTY, electionId, chairManagedNoSlate())).toBe(true);
  });

  it("leaves unslated NPPs in unmanaged races to consolidation", () => {
    const maps: SlateOverrideMaps = {
      ...empty,
      slatedElectionIdsByNpp: new Map([[nppId, new Set([new ObjectId().toString()])]]),
    };
    expect(slateProtectsCandidacy(nppId, PARTY, electionId, maps)).toBe(false);
    expect(slateProtectsCandidacy(nppId, "99", electionId, chairManagedNoSlate())).toBe(false);
  });
});

describe("reconcileSlateMoves", () => {
  it("batches withdrawals and campaign archives for displaced compliant NPPs", async () => {
    const db = createMockDb();
    const now = new Date("2026-06-01T00:00:00Z");
    const nppA = makeNPP({ _id: new ObjectId(), name: "Alpha" });
    const nppB = makeNPP({ _id: new ObjectId(), name: "Beta" });
    const slatedElection = new ObjectId();
    const oldRaceA = new ObjectId();
    const oldRaceB = new ObjectId();
    const candA = {
      _id: new ObjectId(),
      electionId: oldRaceA,
      characterId: nppA._id,
      nppId: nppA._id,
      status: "active",
    } as unknown as ElectionCandidate;
    const candB = {
      _id: new ObjectId(),
      electionId: oldRaceB,
      characterId: nppB._id,
      nppId: nppB._id,
      status: "active",
    } as unknown as ElectionCandidate;

    db.collection("electionCandidates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([candA, candB]),
    } as never);

    const nppById = new Map([
      [nppA._id.toString(), nppA],
      [nppB._id.toString(), nppB],
    ]);
    const maps: SlateOverrideMaps = {
      chairManagedByPartyElection: new Set([
        `${PARTY}:${oldRaceA.toString()}`,
        `${PARTY}:${oldRaceB.toString()}`,
      ]),
      slatedElectionIdsByNpp: new Map([
        [nppA._id.toString(), new Set([slatedElection.toString()])],
        [nppB._id.toString(), new Set([slatedElection.toString()])],
      ]),
    };
    const ctx = {
      db: db as unknown as Db,
      now,
      nppCandidacies: new Set([nppA._id.toString(), nppB._id.toString()]),
    } as unknown as NPPContext;

    const withdrawn = await reconcileSlateMoves(ctx, maps, nppById);
    expect(withdrawn).toBe(2);
    expect(ctx.nppCandidacies.size).toBe(0);
    expect(db.collection("electionCandidates").updateOne).not.toHaveBeenCalled();
    expect(db.collection("electionCandidates").bulkWrite).toHaveBeenCalledTimes(1);
    expect(bulkOps(db.collection("electionCandidates").bulkWrite)).toHaveLength(2);
    expect(db.collection("campaigns").updateOne).not.toHaveBeenCalled();
    expect(db.collection("campaigns").bulkWrite).toHaveBeenCalledTimes(1);
    expect(bulkOps(db.collection("campaigns").bulkWrite)).toHaveLength(2);
  });
});
