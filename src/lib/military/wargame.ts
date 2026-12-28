import { ObjectId } from "mongodb";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCoreTables";
import {
  battleForecast,
  hashStr,
  resolvePvpBattle,
  type BattleSide,
  type PvpBattleResult,
} from "./battle";
import { capacityOfTerrain, type CombatUnit, type Front } from "./combat";
import {
  reconUncertaintyBand,
  resolveTacticMatchup,
  type CommanderTactic,
  type TacticMatchupResult,
} from "./rules/commanderTactics";

export type WargameTemplateId =
  "peer_armored" | "mountain_defense" | "littoral_amphib" | "air_heavy_blitz" | "insurgency_hold";

export interface WargameTemplate {
  id: WargameTemplateId;
  label: string;
  description: string;
  terrain: string;
  terrFactor: number;
  seaAccess: boolean;
  infra: number;
  enemyTactic: CommanderTactic;
  units: Array<{
    name: string;
    type: string;
    domain: "ground" | "air" | "naval" | "marine";
    branchId: string;
    basePower: number;
    personnel: number;
    readiness: number;
  }>;
}

export const WARGAME_COOLDOWN_TURNS = 24;
export const WARGAME_READINESS_PULSE = 3;
export const WARGAME_GENERAL_XP_PULSE = 15;

export const WARGAME_TEMPLATES: Record<WargameTemplateId, WargameTemplate> = {
  peer_armored: {
    id: "peer_armored",
    label: "Peer Armored Corps",
    description: "Open-plain high-intensity armored clash testing maneuver and supply throughput.",
    terrain: "Plain",
    terrFactor: 0.95,
    seaAccess: false,
    infra: 75,
    enemyTactic: "armored_breakthrough",
    units: [
      {
        name: "OPFOR Guards Tank Div",
        type: "Armored Division",
        domain: "ground",
        branchId: "army",
        basePower: 92,
        personnel: 14000,
        readiness: 88,
      },
      {
        name: "OPFOR Motor Rifle Bde",
        type: "Mechanized Brigade",
        domain: "ground",
        branchId: "army",
        basePower: 64,
        personnel: 5500,
        readiness: 85,
      },
      {
        name: "OPFOR Rocket Artillery",
        type: "Artillery Regiment",
        domain: "ground",
        branchId: "army",
        basePower: 52,
        personnel: 3200,
        readiness: 85,
      },
    ],
  },
  mountain_defense: {
    id: "mountain_defense",
    label: "Highland Defense",
    description:
      "Narrow mountain pass defensive hold testing artillery, frontage caps, and supply.",
    terrain: "Mountain",
    terrFactor: 1.25,
    seaAccess: false,
    infra: 45,
    enemyTactic: "defense_in_depth",
    units: [
      {
        name: "OPFOR Alpine Brigade",
        type: "Infantry Division",
        domain: "ground",
        branchId: "army",
        basePower: 56,
        personnel: 11000,
        readiness: 90,
      },
      {
        name: "OPFOR Mountain Battery",
        type: "Artillery Regiment",
        domain: "ground",
        branchId: "army",
        basePower: 48,
        personnel: 3000,
        readiness: 88,
      },
    ],
  },
  littoral_amphib: {
    id: "littoral_amphib",
    label: "Coastal Amphibious",
    description: "Littoral landing scenario testing marine sustainment and naval reach.",
    terrain: "Littoral",
    terrFactor: 1.15,
    seaAccess: true,
    infra: 65,
    enemyTactic: "elastic_withdrawal",
    units: [
      {
        name: "OPFOR Coastal Defense Bde",
        type: "Infantry Division",
        domain: "ground",
        branchId: "army",
        basePower: 52,
        personnel: 10000,
        readiness: 85,
      },
      {
        name: "OPFOR Patrol Flotilla",
        type: "Destroyer Flotilla",
        domain: "naval",
        branchId: "navy",
        basePower: 60,
        personnel: 2400,
        readiness: 82,
      },
    ],
  },
  air_heavy_blitz: {
    id: "air_heavy_blitz",
    label: "Air-Land Blitz",
    description:
      "Fast combined-arms air-ground assault testing air defense and counter-blitz tactics.",
    terrain: "Continental",
    terrFactor: 1.0,
    seaAccess: false,
    infra: 80,
    enemyTactic: "air_land_blitz",
    units: [
      {
        name: "OPFOR Tactical Air Wing",
        type: "Fighter Wing",
        domain: "air",
        branchId: "airforce",
        basePower: 84,
        personnel: 2800,
        readiness: 90,
      },
      {
        name: "OPFOR Airborne Bde",
        type: "Mechanized Brigade",
        domain: "ground",
        branchId: "army",
        basePower: 58,
        personnel: 6000,
        readiness: 88,
      },
    ],
  },
  insurgency_hold: {
    id: "insurgency_hold",
    label: "Protracted Insurgency",
    description:
      "Rough terrain irregular defense testing attrition patience and logistics discipline.",
    terrain: "Forest",
    terrFactor: 1.12,
    seaAccess: false,
    infra: 40,
    enemyTactic: "attrition_barrage",
    units: [
      {
        name: "OPFOR Partisan Column",
        type: "Infantry Division",
        domain: "ground",
        branchId: "army",
        basePower: 40,
        personnel: 8500,
        readiness: 80,
      },
      {
        name: "OPFOR Mortar Detachment",
        type: "Artillery Regiment",
        domain: "ground",
        branchId: "army",
        basePower: 34,
        personnel: 2000,
        readiness: 80,
      },
    ],
  },
};

export function isWargameTemplateId(value: unknown): value is WargameTemplateId {
  return typeof value === "string" && Object.hasOwn(WARGAME_TEMPLATES, value);
}

const NEUTRAL_NAT_MODS = {
  cvAll: 1,
  cvDom: {},
  cvTrait: {},
  upkeep: 1,
  supply: 0,
  xp: 1,
  ready: 0,
  deep: 0,
  joint: 1,
};

export interface WargameExerciseResult {
  template: WargameTemplateId;
  templateLabel: string;
  terrain: string;
  oddsPct: number;
  uncertaintyBandPct: number;
  ownSupply: { level: number; state: string; demand: number; throughput: number };
  tacticMatchup: TacticMatchupResult;
  result: PvpBattleResult;
}

/**
 * Run a zero-side-effect simulated exercise using live `resolvePvpBattle` math.
 * Returns odds, supply diagnostics, tactic matchup notes, and 5-round replay.
 */
export function runWargameExercise(args: {
  countryId: string;
  currentTurn: number;
  templateId: WargameTemplateId;
  attackerSide: BattleSide;
  playerTactic?: CommanderTactic;
  reconLevel?: 0 | 1 | 2;
}): WargameExerciseResult {
  const tpl = WARGAME_TEMPLATES[args.templateId];
  const exerciseId = `wargame_${args.countryId}_${args.templateId}`;
  const front: Front = {
    id: exerciseId,
    name: `Exercise: ${tpl.label}`,
    region: "noa",
    terrain: tpl.terrain,
    contested: true,
    terr: tpl.terrFactor,
    infra: tpl.infra,
    seaAccess: tpl.seaAccess,
    capacity: capacityOfTerrain(tpl.terrain),
    sev: "MEDIUM",
    west: args.countryId,
    east: "OPFOR",
    enemyBase: 100,
    enemyMix: ["mech", "infantry"],
  };

  // Clone own units onto the synthetic exercise theater without mutating caller docs.
  const ownSide: BattleSide = {
    ...args.attackerSide,
    side: "A",
    fronts: { [exerciseId]: front },
    assignments: args.attackerSide.assignments.map((a) => ({
      ...a,
      theaterId: exerciseId,
    })),
    units: args.attackerSide.units.map((u) => ({
      ...u,
      theaterId: exerciseId,
    })),
  };

  // Use a real non-player CountryId placeholder so CombatUnit stays strictly typed
  // without casts; exerciseId isolates the dry-run theater and never touches Mongo.
  const opforCountryId: CountryId =
    COUNTRY_ORDER.find((c) => c !== args.countryId) ?? COUNTRY_ORDER[0];
  const opforUnits: CombatUnit[] = tpl.units.map((u) => ({
    _id: new ObjectId(),
    countryId: opforCountryId,
    branchId: u.branchId,
    domain: u.domain,
    name: u.name,
    type: u.type,
    icon: u.domain === "air" ? "jet" : u.domain === "naval" ? "ship" : "tank",
    basePower: u.basePower,
    personnel: u.personnel,
    upkeepBase: 0,
    posture: "standard",
    techTier: 1,
    vet: 1,
    xp: 0,
    readiness: u.readiness,
    equipment: { firepower: 0, protection: 0, support: 0 },
    drill: null,
    theaterId: exerciseId,
    assignedGeneralId: null,
    createdTurn: 0,
  }));

  const opforSide: BattleSide = {
    country: opforCountryId,
    side: "B",
    units: opforUnits,
    assignments: [],
    generalsById: {},
    positions: {},
    natMods: NEUTRAL_NAT_MODS,
    countryScale: 1,
    fronts: { [exerciseId]: front },
  };

  const matchup = resolveTacticMatchup(
    args.playerTactic ?? "standard",
    tpl.enemyTactic,
    args.reconLevel ?? 1,
    1
  );
  const mods = { attackerMult: matchup.attackerMult, defenderMult: matchup.defenderMult };
  const fc = battleForecast([ownSide], [opforSide], exerciseId, undefined, undefined, mods);
  const seed = hashStr(`${args.countryId}:wargame:${args.currentTurn}:${args.templateId}`);
  const result = resolvePvpBattle(
    [ownSide],
    [opforSide],
    exerciseId,
    seed,
    undefined,
    undefined,
    undefined,
    mods
  );

  return {
    template: tpl.id,
    templateLabel: tpl.label,
    terrain: tpl.terrain,
    oddsPct: fc.oddsPct,
    uncertaintyBandPct: reconUncertaintyBand(args.reconLevel ?? 1),
    ownSupply: {
      level: fc.attackerProfile.sup.level,
      state: fc.attackerProfile.sup.state.l,
      demand: fc.attackerProfile.sup.demand,
      throughput: fc.attackerProfile.sup.throughput,
    },
    tacticMatchup: matchup,
    result,
  };
}
