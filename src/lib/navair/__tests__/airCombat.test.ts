import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";
import {
  airMissionCombatWeight,
  airbaseDefenceWeight,
  fleetAaWeight,
  resolveAirEngagement,
  resolveAirStrike,
  selectStrikeTargetRegion,
} from "../airCombat";
import * as R from "../config";
import { processNavairTurn } from "../turn";
import type { NavairUnit } from "../types";
import type { CountryId } from "@/lib/constants/countries";
import type { RegionCode } from "@/lib/military/types";

function makeUnit(over: Omit<Partial<NavairUnit>, "_id"> & { _id?: string } = {}): NavairUnit {
  return {
    _id: "u1",
    countryId: "US" as CountryId,
    domain: "air",
    branchId: "air",
    type: "Fighter Wing",
    name: "1st Fighter Wing",
    icon: "jet",
    posture: "standard",
    techTier: 1,
    personnel: 1800,
    readiness: 80,
    basePower: 88,
    upkeepBase: 100,
    vet: 1,
    xp: 0,
    equipment: { firepower: 1, protection: 1, support: 1 },
    drill: null,
    theaterId: "reserve",
    assignedGeneralId: null,
    createdTurn: 1,
    integrity: 100,
    supply: 100,
    mission: "CAP",
    station: "weu" as RegionCode,
    ...over,
  } as unknown as NavairUnit;
}

describe("airCombat unit rules", () => {
  it("ranks mission combat weights so CAP dominates exposed support wings", () => {
    expect(airMissionCombatWeight("CAP")).toBe(1);
    expect(airMissionCombatWeight("PATROL")).toBe(0.5);
    expect(airMissionCombatWeight("CAS")).toBe(0.45);
    expect(airMissionCombatWeight("AIRLIFT")).toBe(0.15);
    expect(airMissionCombatWeight("STANDDOWN")).toBe(0);
    expect(airMissionCombatWeight("STRIKE_NAVAL")).toBe(0);
    expect(airMissionCombatWeight("STRIKE_AIRBASE")).toBe(0);
  });

  it("inflicts heavier proportional losses on CAS caught under enemy CAP", () => {
    const cap = makeUnit({
      _id: "a1",
      countryId: "UK" as CountryId,
      name: "RAF Wing",
      mission: "CAP",
    });
    const cas = makeUnit({
      _id: "b1",
      countryId: "DE" as CountryId,
      name: "CAS Wing",
      mission: "CAS",
    });

    const res = resolveAirEngagement("weu" as RegionCode, [cap], [cas]);
    expect(res).not.toBeNull();
    expect(res!.outcome.kind).toBe("air");
    expect(res!.outcome.winner).toEqual(["UK"]);
    expect(res!.outcome.loser).toEqual(["DE"]);
    expect(cap.engaged).toBe(true);
    expect(cas.engaged).toBe(true);
    expect(cas.integrity!).toBeLessThan(cap.integrity!);
    expect(cas.personnel).toBeLessThan(cap.personnel);
    expect(cap.readiness).toBe(80 - R.COMBAT_READINESS_DROP);
    expect(cas.readiness).toBe(80 - R.COMBAT_READINESS_DROP);
  });

  it("does not clash pure airlift wings, stood-down wings, or strike packages", () => {
    const liftA = makeUnit({
      _id: "a1",
      countryId: "US" as CountryId,
      type: "Airlift Wing",
      mission: "AIRLIFT",
    });
    const liftB = makeUnit({
      _id: "b1",
      countryId: "RU" as CountryId,
      type: "Airlift Wing",
      mission: "AIRLIFT",
    });
    expect(resolveAirEngagement("weu" as RegionCode, [liftA], [liftB])).toBeNull();

    const cap = makeUnit({ _id: "a2", countryId: "US" as CountryId, mission: "CAP" });
    const down = makeUnit({ _id: "b2", countryId: "RU" as CountryId, mission: "STANDDOWN" });
    expect(resolveAirEngagement("weu" as RegionCode, [cap], [down])).toBeNull();

    const bomber = makeUnit({
      _id: "b3",
      countryId: "RU" as CountryId,
      type: "Bomber Squadron",
      mission: "STRIKE_AIRBASE",
    });
    expect(resolveAirEngagement("weu" as RegionCode, [cap], [bomber])).toBeNull();
  });

  it("doubles ship anti-air contribution when on Escort", () => {
    const dd = makeUnit({
      domain: "naval",
      type: "Guided-Missile Destroyer",
      basePower: 64,
      personnel: 330,
      mission: "SEA_CONTROL",
    });
    const escort = makeUnit({
      domain: "naval",
      type: "Guided-Missile Destroyer",
      basePower: 64,
      personnel: 330,
      mission: "ESCORT",
    });
    expect(fleetAaWeight([escort])).toBeCloseTo(fleetAaWeight([dd]) * R.ESCORT_AA_BONUS, 6);
  });

  it("repulses anti-ship raids below edgeFloor without marking targets engaged", () => {
    const bomber = makeUnit({
      _id: "b1",
      countryId: "RU" as CountryId,
      type: "Bomber Squadron",
      basePower: 84,
      personnel: 900,
      mission: "STRIKE_NAVAL",
    });
    const d1 = makeUnit({
      _id: "n1",
      countryId: "US" as CountryId,
      domain: "naval",
      type: "Guided-Missile Destroyer",
      basePower: 64,
      personnel: 330,
      mission: "ESCORT",
    });
    const d2 = makeUnit({ ...d1, _id: "n2", name: "2nd Destroyer" });
    const cap = makeUnit({ _id: "c1", countryId: "US" as CountryId, mission: "CAP" });

    const res = resolveAirStrike("strike_naval", "natl" as RegionCode, [bomber], [d1, d2], [cap]);
    expect(res).not.toBeNull();
    expect(res!.outcome.kind).toBe("strike_naval");
    expect(res!.outcome.winner).toEqual(["US"]);
    expect(d1.integrity).toBe(100);
    expect(d1.engaged).toBeUndefined();
    expect(bomber.integrity!).toBeCloseTo(100 - R.STRIKE.maxStrikeLoss * 100, 1);
    expect(bomber.engaged).toBe(true);
  });

  it("scales airfield flak by the region air rating", () => {
    expect(airbaseDefenceWeight("noa" as RegionCode, [])).toBeGreaterThan(
      airbaseDefenceWeight("arc" as RegionCode, [])
    );
    const bomberNa = makeUnit({
      _id: "b-na",
      countryId: "RU" as CountryId,
      type: "Bomber Squadron",
      basePower: 84,
      personnel: 900,
      mission: "STRIKE_AIRBASE",
    });
    const targetNa = makeUnit({ _id: "t-na", countryId: "US" as CountryId, mission: "STANDDOWN" });
    const bomberArc = makeUnit({
      _id: "b-arc",
      countryId: "RU" as CountryId,
      type: "Bomber Squadron",
      basePower: 84,
      personnel: 900,
      mission: "STRIKE_AIRBASE",
    });
    const targetArc = makeUnit({
      _id: "t-arc",
      countryId: "US" as CountryId,
      mission: "STANDDOWN",
    });

    resolveAirStrike("strike_airbase", "noa" as RegionCode, [bomberNa], [targetNa], []);
    resolveAirStrike("strike_airbase", "arc" as RegionCode, [bomberArc], [targetArc], []);

    expect(targetArc.integrity!).toBeLessThan(targetNa.integrity!);
    expect(bomberNa.integrity!).toBeLessThan(bomberArc.integrity!);
  });

  it("cripples wings without deleting them and records names in sunk", () => {
    const bomber = makeUnit({
      _id: "b1",
      countryId: "US" as CountryId,
      type: "Bomber Squadron",
      basePower: 100,
      personnel: 900,
      mission: "STRIKE_AIRBASE",
    });
    const fragile = makeUnit({
      _id: "t1",
      countryId: "RU" as CountryId,
      name: "Battered Wing",
      integrity: 10,
      mission: "STANDDOWN",
    });
    const res = resolveAirStrike("strike_airbase", "arc" as RegionCode, [bomber], [fragile], []);
    expect(res!.crippled).toHaveLength(1);
    expect(fragile.integrity).toBe(0);
    expect(res!.outcome.sunk).toEqual(["Battered Wing"]);
  });

  it("honors explicit missionTarget and blocks undetected or out-of-range orders", () => {
    const bomber = makeUnit({
      station: "weu" as RegionCode,
      type: "Bomber Squadron",
      mission: "STRIKE_AIRBASE",
      missionTarget: "eeu" as RegionCode,
    });
    const candidates = new Set<RegionCode>(["weu", "eeu"] as RegionCode[]);
    expect(
      selectStrikeTargetRegion(
        bomber,
        candidates,
        new Map([
          ["weu" as RegionCode, 3],
          ["eeu" as RegionCode, 1],
        ])
      )
    ).toBeNull();
    expect(selectStrikeTargetRegion(bomber, candidates, new Map([["eeu" as RegionCode, 2]]))).toBe(
      "eeu"
    );

    const far = makeUnit({ ...bomber, _id: "b-far", missionTarget: "sea" as RegionCode });
    expect(
      selectStrikeTargetRegion(
        far,
        new Set<RegionCode>(["sea"] as RegionCode[]),
        new Map([["sea" as RegionCode, 4]])
      )
    ).toBeNull();
  });

  it("auto-targets nearest detected candidate when missionTarget is absent", () => {
    const bomber = makeUnit({
      station: "weu" as RegionCode,
      type: "Bomber Squadron",
      mission: "STRIKE_AIRBASE",
      missionTarget: null,
    });
    const candidates = new Set<RegionCode>(["eeu", "weu"] as RegionCode[]);
    const det = new Map<RegionCode, number>([
      ["weu" as RegionCode, 3],
      ["eeu" as RegionCode, 3],
    ]);
    expect(selectStrikeTargetRegion(bomber, candidates, det)).toBe("weu");
  });
});

describe("processNavairTurn air combat integration", () => {
  const unitDocs: Record<string, unknown>[] = [];
  const conflictDocs: Record<string, unknown>[] = [];
  const engagementDocs: Record<string, unknown>[] = [];
  const channelDocs: Record<string, unknown>[] = [];

  function mockDb(): Db {
    const col = (name: string) => {
      if (name === "conflicts") return { find: () => ({ toArray: async () => conflictDocs }) };
      if (name === "militaryUnits") {
        return {
          find: () => ({ toArray: async () => structuredClone(unitDocs) }),
          bulkWrite: async (
            ops: {
              updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } };
            }[]
          ) => {
            for (const op of ops) {
              const doc = unitDocs.find((d) => d._id === op.updateOne.filter._id);
              if (doc) Object.assign(doc, op.updateOne.update.$set);
            }
            return { modifiedCount: ops.length };
          },
        };
      }
      if (name === "navairEngagements") {
        return {
          insertMany: async (rows: Record<string, unknown>[]) => {
            engagementDocs.push(...structuredClone(rows));
            return { insertedCount: rows.length };
          },
        };
      }
      if (name === "navairChannels") {
        return {
          find: () => ({ toArray: async () => structuredClone(channelDocs) }),
          bulkWrite: async (
            ops: {
              updateOne: {
                filter: Record<string, unknown>;
                update: { $set: Record<string, unknown> };
              };
            }[]
          ) => {
            for (const op of ops)
              channelDocs.push(
                structuredClone({ ...op.updateOne.filter, ...op.updateOne.update.$set })
              );
            return { modifiedCount: ops.length };
          },
        };
      }
      const emptyCursor = { toArray: async () => [] };
      return {
        find: () => ({ ...emptyCursor, project: () => emptyCursor }),
        findOne: async () => null,
        bulkWrite: async () => ({ modifiedCount: 0 }),
        insertMany: async () => ({ insertedCount: 0 }),
      };
    };
    return { collection: vi.fn().mockImplementation(col) } as unknown as Db;
  }

  beforeEach(() => {
    unitDocs.length = 0;
    conflictDocs.length = 0;
    engagementDocs.length = 0;
    channelDocs.length = 0;
  });

  it("resolves hostile air clash once, blocks same-turn repair, and boosts winner airSuperiority", async () => {
    conflictDocs.push({
      _id: "war-1",
      status: "active",
      region: "weu",
      sideA: { countries: ["UK"] },
      sideB: { countries: ["DE"] },
    });
    unitDocs.push(
      {
        ...makeUnit({
          _id: "u-uk",
          countryId: "UK" as CountryId,
          name: "RAF CAP",
          mission: "CAP",
          station: "weu" as RegionCode,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "u-de",
          countryId: "DE" as CountryId,
          name: "Luft CAS",
          mission: "CAS",
          station: "weu" as RegionCode,
        }),
        stationSetByPlayer: true,
      }
    );

    const res = await processNavairTurn(mockDb(), 50);
    expect(res.engagementsFought).toBe(1);
    expect(engagementDocs).toHaveLength(1);
    expect(engagementDocs[0].kind).toBe("air");
    expect(engagementDocs[0].winner).toEqual(["UK"]);

    const uk = unitDocs.find((d) => d._id === "u-uk")!;
    const de = unitDocs.find((d) => d._id === "u-de")!;
    expect(Number(de.integrity)).toBeLessThan(Number(uk.integrity));
    expect(Number(uk.integrity)).toBeLessThan(100);
    expect(res.formationsRepaired).toBe(0);

    const ukChan = channelDocs.find((c) => c.countryId === "UK" && c.region === "weu");
    expect(Number(ukChan?.airSuperiority ?? 0)).toBeGreaterThan(R.EMBARGO.buildPerTurn);
  });

  it("combines allied bombers into one strike package and records strike_airbase", async () => {
    conflictDocs.push({
      _id: "war-1",
      status: "active",
      region: "eeu",
      sideA: { countries: ["UK", "FR"] },
      sideB: { countries: ["RU"] },
    });
    unitDocs.push(
      {
        ...makeUnit({
          _id: "b-uk",
          countryId: "UK" as CountryId,
          type: "Bomber Squadron",
          name: "UK Bombers",
          mission: "STRIKE_AIRBASE",
          station: "weu" as RegionCode,
          personnel: 900,
          basePower: 84,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "b-fr",
          countryId: "FR" as CountryId,
          type: "Bomber Squadron",
          name: "FR Bombers",
          mission: "STRIKE_AIRBASE",
          station: "weu" as RegionCode,
          personnel: 900,
          basePower: 84,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "spotter",
          countryId: "UK" as CountryId,
          type: "Fighter Wing",
          name: "Spotter",
          mission: "PATROL",
          station: "eeu" as RegionCode,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "t-ru",
          countryId: "RU" as CountryId,
          type: "Fighter Wing",
          name: "Parked RU",
          mission: "STANDDOWN",
          station: "eeu" as RegionCode,
        }),
        stationSetByPlayer: true,
      }
    );

    await processNavairTurn(mockDb(), 51);
    const strikes = engagementDocs.filter((e) => e.kind === "strike_airbase");
    expect(strikes).toHaveLength(1);
    expect(strikes[0].region).toBe("eeu");
    expect((strikes[0].winner as string[]).sort()).toEqual(["FR", "UK"]);
    const ru = unitDocs.find((d) => d._id === "t-ru")!;
    expect(Number(ru.integrity)).toBeLessThan(100);
  });

  it("aborts strike_airbase when target region detection is below minDetection", async () => {
    conflictDocs.push({
      _id: "war-1",
      status: "active",
      region: "eeu",
      sideA: { countries: ["UK"] },
      sideB: { countries: ["RU"] },
    });
    unitDocs.push(
      {
        ...makeUnit({
          _id: "b-uk",
          countryId: "UK" as CountryId,
          type: "Bomber Squadron",
          name: "UK Bombers",
          mission: "STRIKE_AIRBASE",
          missionTarget: "eeu" as RegionCode,
          station: "weu" as RegionCode,
          personnel: 900,
          basePower: 84,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "t-ru",
          countryId: "RU" as CountryId,
          type: "Fighter Wing",
          name: "Hidden RU",
          mission: "STANDDOWN",
          station: "eeu" as RegionCode,
        }),
        stationSetByPlayer: true,
      }
    );

    await processNavairTurn(mockDb(), 52);
    expect(engagementDocs.filter((e) => e.kind === "strike_airbase")).toHaveLength(0);
    expect(unitDocs.find((d) => d._id === "t-ru")!.integrity).toBe(100);
  });

  it("decays persisted detection across elapsed turns before authorizing strikes", async () => {
    conflictDocs.push({
      _id: "war-1",
      status: "active",
      region: "eeu",
      sideA: { countries: ["UK"] },
      sideB: { countries: ["RU"] },
    });
    unitDocs.push(
      {
        ...makeUnit({
          _id: "b-uk",
          countryId: "UK" as CountryId,
          type: "Bomber Squadron",
          name: "UK Bombers",
          mission: "STRIKE_AIRBASE",
          missionTarget: "eeu" as RegionCode,
          station: "weu" as RegionCode,
          personnel: 900,
          basePower: 84,
        }),
        stationSetByPlayer: true,
      },
      {
        ...makeUnit({
          _id: "t-ru",
          countryId: "RU" as CountryId,
          type: "Fighter Wing",
          name: "Russian Wing",
          mission: "STANDDOWN",
          station: "eeu" as RegionCode,
        }),
        stationSetByPlayer: true,
      }
    );

    // Stale contact from 5 turns ago decays to 0 -> strike must abort.
    channelDocs.push({
      countryId: "UK",
      region: "eeu",
      airSuperiority: 0,
      seaControl: 0,
      detection: 3,
      updatedTurn: 47,
    });
    await processNavairTurn(mockDb(), 52);
    expect(engagementDocs.filter((e) => e.kind === "strike_airbase")).toHaveLength(0);

    // Fresh contact from last turn (detection 3 -> decayed to 2 >= minDetection) -> strike fires.
    channelDocs.length = 0;
    channelDocs.push({
      countryId: "UK",
      region: "eeu",
      airSuperiority: 0,
      seaControl: 0,
      detection: 3,
      updatedTurn: 52,
    });
    await processNavairTurn(mockDb(), 53);
    expect(engagementDocs.filter((e) => e.kind === "strike_airbase")).toHaveLength(1);
    expect(Number(unitDocs.find((d) => d._id === "t-ru")!.integrity)).toBeLessThan(100);
  });
});
