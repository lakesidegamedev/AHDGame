import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { BattleSide } from "./battle";
import type { CombatUnit } from "./combat";
import { runWargameExercise } from "./wargame";

function sampleUnit(name: string, power: number): CombatUnit {
  return {
    _id: new ObjectId(),
    countryId: "US",
    branchId: "army",
    domain: "ground",
    name,
    type: "Mechanized Brigade",
    icon: "tank",
    basePower: power,
    personnel: 8000,
    upkeepBase: 20,
    posture: "standard",
    techTier: 2,
    vet: 1,
    xp: 0,
    readiness: 85,
    equipment: { firepower: 10, protection: 10, support: 10 },
    drill: null,
    theaterId: "reserve",
    assignedGeneralId: null,
    createdTurn: 0,
  };
}

describe("runWargameExercise", () => {
  it("runs deterministically through resolvePvpBattle without mutating live units", () => {
    const unit = sampleUnit("1st Armored Bde", 95);
    const side: BattleSide = {
      country: "US",
      units: [unit],
      assignments: [],
      generalsById: {},
      positions: {},
      natMods: {
        cvAll: 1,
        cvDom: {},
        cvTrait: {},
        upkeep: 1,
        supply: 0,
        xp: 1,
        ready: 0,
        deep: 0,
        joint: 1,
      },
      countryScale: 1,
    };

    const run1 = runWargameExercise({
      countryId: "US",
      currentTurn: 100,
      templateId: "peer_armored",
      attackerSide: side,
      playerTactic: "defense_in_depth",
      reconLevel: 2,
    });
    const run2 = runWargameExercise({
      countryId: "US",
      currentTurn: 100,
      templateId: "peer_armored",
      attackerSide: side,
      playerTactic: "defense_in_depth",
      reconLevel: 2,
    });

    expect(run1.oddsPct).toBe(run2.oddsPct);
    expect(run1.result.rounds.length).toBeGreaterThan(0);
    expect(run1.uncertaintyBandPct).toBe(4);
    expect(unit.theaterId).toBe("reserve");
    expect(unit.personnel).toBe(8000);
    expect(unit.readiness).toBe(85);
    expect(run1.tacticMatchup.attackerTactic).toBe("defense_in_depth");
  });
});
