import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Election } from "@/lib/db/types/election";
import {
  buildNationalElectionNight,
  electionNightStyle,
  electionNightTitle,
  isElectionNightType,
  majorityThreshold,
  electionNightBoardState,
  pickElectionNightAnchor,
} from "./electionNight";

describe("electionNight helpers", () => {
  it("flags national multi-seat types for election night", () => {
    expect(isElectionNightType("commons")).toBe(true);
    expect(isElectionNightType("house")).toBe(true);
    expect(isElectionNightType("bundestag")).toBe(true);
    expect(isElectionNightType("governor")).toBe(false);
    expect(isElectionNightType("president")).toBe(false);
  });

  it("picks an active commons race over a completed house race", () => {
    const anchor = pickElectionNightAnchor([
      { id: "h1", electionType: "house", status: "completed" },
      { id: "c1", electionType: "commons", status: "active" },
      { id: "g1", electionType: "governor", status: "active" },
    ]);
    expect(anchor?.id).toBe("c1");
  });

  it("falls back to completed national races", () => {
    const anchor = pickElectionNightAnchor([
      { id: "c1", electionType: "commons", status: "completed" },
      { id: "g1", electionType: "governor", status: "active" },
    ]);
    expect(anchor?.id).toBe("c1");
  });

  it("titles and styles chambers correctly", () => {
    expect(electionNightTitle("commons")).toBe("Election Night · House of Commons");
    expect(electionNightTitle("house")).toBe("Election Night · House of Representatives");
    expect(electionNightStyle("commons")).toBe("westminster");
    expect(electionNightStyle("house")).toBe("generic");
    expect(majorityThreshold(650)).toBe(326);
  });
});

describe("buildNationalElectionNight", () => {
  const partyMap = new Map([
    ["A", { name: "Party A", abbreviation: "A", color: "#f00" }],
    ["B", { name: "Party B", abbreviation: "B", color: "#00f" }],
  ]);
  const clock = {
    currentTurn: 10,
    nextScheduledTurn: null,
    pausedAt: null,
    now: new Date("2026-07-07T12:00:00Z"),
  };

  function region(id: string, state: string, extra: Partial<Election> = {}): Election {
    return {
      _id: new ObjectId(id.padStart(24, "0")),
      countryId: "JP",
      electionType: "sangiin",
      cycle: 3,
      state,
      totalSeats: 63,
      status: "active",
      allocationMethod: "dhondt",
      ...extra,
    } as unknown as Election;
  }

  function tally(election: Election, a: number, b: number) {
    return {
      electionId: election._id,
      state: election.state,
      totalVotes: { ca: 100, cb: 80 },
      candidateParties: { ca: "A", cb: "B" },
      seatsEstimate: { ca: a, cb: b },
      finalized: true,
    };
  }

  it("counts only this class's regions and holds the class not up as decided seats", async () => {
    const db = createInMemoryDb();
    const classI = [region("1", "R1", { chamberClass: 1 }), region("2", "R2", { chamberClass: 1 })];
    const classII = [
      region("3", "R1", { chamberClass: 2 }),
      region("4", "R2", { chamberClass: 2 }),
    ];
    db.seed("elections", [...classI, ...classII] as never[]);
    db.seed("electionVoteTallies", [tally(classI[0], 40, 23), tally(classI[1], 33, 30)]);
    db.seed("states", [
      { _id: "R1", name: "Region 1" },
      { _id: "R2", name: "Region 2" },
    ]);
    db.seed("electedOfficials", [
      {
        countryId: "JP",
        officeType: "sangiin",
        chamberClass: 2,
        party: "A",
        characterId: "c1",
        seatsHeld: 70,
      },
      {
        countryId: "JP",
        officeType: "sangiin",
        chamberClass: 2,
        party: "B",
        characterId: "c2",
        seatsHeld: 52,
      },
      {
        countryId: "JP",
        officeType: "sangiin",
        chamberClass: 2,
        characterId: null,
        seatsHeld: 4,
      },
      // This class's sitting members are the ones being re-elected tonight.
      {
        countryId: "JP",
        officeType: "sangiin",
        chamberClass: 1,
        party: "A",
        characterId: "c3",
        seatsHeld: 60,
      },
      // Classless legacy rows retire as class elections fill seats.
      { countryId: "JP", officeType: "sangiin", party: "B", characterId: "c4", seatsHeld: 9 },
      { countryId: "JP", officeType: "shugiin", party: "B", characterId: "c5", seatsHeld: 200 },
    ]);

    const night = await buildNationalElectionNight(db as unknown as Db, classI[0], partyMap, clock);

    expect(night?.regions.map((r) => r.electionId)).toEqual(classI.map((e) => e._id.toString()));
    expect(night?.totalRegions).toBe(2);
    expect(night?.totalSeats).toBe(252);
    expect(night?.majorityThreshold).toBe(127);
    const seats = Object.fromEntries(
      (night?.parties ?? []).map((p) => [p.party, [p.projectedSeats, p.declaredSeats]])
    );
    expect(seats).toEqual({ A: [73 + 70, 70], B: [53 + 52, 52] });
    expect(night?.seatBalance).toEqual({ vacantSeats: 4, unallocatedSeats: 0, discrepancy: 0 });
    expect(
      night!.parties.reduce((sum, party) => sum + party.projectedSeats, 0) +
        night!.seatBalance!.vacantSeats
    ).toBe(night!.totalSeats);
  });

  it.each([
    ["UK", "snap_commons"],
    ["JP", "snap_shugiin"],
    ["DE", "bundestag"],
  ] as const)(
    "excludes cancelled %s races from seats, declarations and projections",
    async (countryId, electionType) => {
      const db = createInMemoryDb();
      const live = [
        region("21", "R1", { countryId, electionType, totalSeats: 41 }),
        region("22", "R2", { countryId, electionType, totalSeats: 53 }),
      ];
      const cancelled = region("23", "R1", {
        countryId,
        electionType,
        totalSeats: 41,
        status: "cancelled",
      });
      db.seed("elections", [...live, cancelled] as never[]);
      db.seed("electionVoteTallies", [
        tally(live[0], 21, 20),
        tally(live[1], 30, 23),
        tally(cancelled, 41, 0),
      ]);
      const night = await buildNationalElectionNight(db as unknown as Db, live[0], partyMap, clock);
      expect(night?.totalSeats).toBe(94);
      expect(night?.majorityThreshold).toBe(48);
      expect(night?.totalRegions).toBe(2);
      expect(night?.regionsDeclared).toBe(0);
      expect(night?.regions.map((r) => r.electionId)).toEqual(live.map((e) => e._id.toString()));
      expect(
        Object.fromEntries((night?.parties ?? []).map((p) => [p.party, p.projectedSeats]))
      ).toEqual({ A: 51, B: 43 });
    }
  );

  it("leaves chambers without classes unchanged", async () => {
    const db = createInMemoryDb();
    const seats = [
      region("5", "R1", {
        countryId: "UK",
        electionType: "commons",
        totalSeats: 10,
      } as Partial<Election>),
      region("6", "R2", {
        countryId: "UK",
        electionType: "commons",
        totalSeats: 10,
        status: "resolved",
      } as Partial<Election>),
    ];
    db.seed("elections", seats as never[]);
    db.seed("electionVoteTallies", [tally(seats[0], 6, 4), tally(seats[1], 3, 7)]);
    db.seed("electedOfficials", [
      { countryId: "UK", officeType: "commons", party: "A", characterId: "c1", seatsHeld: 5 },
    ]);
    const collection = vi.spyOn(db, "collection");

    const night = await buildNationalElectionNight(db as unknown as Db, seats[0], partyMap, clock);

    expect(collection).not.toHaveBeenCalledWith("electedOfficials");
    expect(night?.totalSeats).toBe(20);
    expect(night?.majorityThreshold).toBe(11);
    expect(night?.regionsDeclared).toBe(1);
    const byParty = Object.fromEntries(
      (night?.parties ?? []).map((p) => [p.party, [p.projectedSeats, p.declaredSeats]])
    );
    expect(byParty).toEqual({ A: [9, 3], B: [11, 7] });
  });

  it("uses each region's own window and keeps pending or future seats unallocated", async () => {
    const db = createInMemoryDb();
    const races = [
      region("10", "R1", { status: "resolved", startTurn: 1, endTurn: 8, totalSeats: 5 }),
      region("11", "R2", { startTurn: 7, endTurn: 11, totalSeats: 5 }),
      region("12", "R3", { startTurn: 9, endTurn: 15, totalSeats: 5 }),
      region("13", "R4", { status: "upcoming", startTurn: 12, endTurn: 18, totalSeats: 5 }),
      region("14", "R5", { status: "completed", startTurn: 1, endTurn: 10, totalSeats: 5 }),
      region("15", "R6", { startTurn: 7, endTurn: 11, totalSeats: 5 }),
    ];
    db.seed("elections", races as never[]);
    db.seed("electionVoteTallies", [
      { ...tally(races[0], 6, 0), totalVotes: {} },
      tally(races[1], 0, 5),
      tally(races[2], 0, 5),
      tally(races[3], 5, 0),
    ]);

    const scheduled = { ...clock, nextScheduledTurn: clock.now };
    const night = await buildNationalElectionNight(
      db as unknown as Db,
      races[0],
      partyMap,
      scheduled
    );
    expect(night?.regions.map((r) => r.declared)).toEqual([true, true, false, false, false, false]);
    expect(night?.regionsDeclared).toBe(2);
    expect(night?.regions[3].seatsByParty).toEqual({});
    expect(night?.parties).toMatchObject([
      { party: "B", declaredSeats: 5, projectedSeats: 10 },
      { party: "A", declaredSeats: 6, projectedSeats: 6 },
    ]);
    expect(night?.seatBalance).toEqual({ vacantSeats: 0, unallocatedSeats: 15, discrepancy: -1 });
    expect(16 + night!.seatBalance!.unallocatedSeats + night!.seatBalance!.discrepancy).toBe(
      night!.totalSeats
    );

    const paused = await buildNationalElectionNight(db as unknown as Db, races[1], partyMap, {
      ...scheduled,
      pausedAt: clock.now,
    });
    expect(paused?.regionsDeclared).toBe(1);
  });
});

describe("electionNightBoardState", () => {
  const frame = (status: string, votes: number, reporting: number, declared: number) => ({
    election: { status },
    summary: { totalVotes: votes, unitsReporting: reporting },
    national: { regionsDeclared: declared },
  });

  it("is idle for an active race with nothing counted", () => {
    expect(electionNightBoardState(frame("active", 0, 0, 0))).toBe("idle");
  });
  it("is live once anything is counted", () => {
    expect(electionNightBoardState(frame("active", 10, 0, 0))).toBe("live");
    expect(electionNightBoardState(frame("active", 0, 0, 2))).toBe("live");
  });
  it("keeps the last result of a finished race", () => {
    expect(electionNightBoardState(frame("completed", 0, 0, 0))).toBe("result");
  });
});
