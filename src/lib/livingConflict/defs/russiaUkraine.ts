import type { GlobalResponseOutcome } from "@/lib/db/types/crisis";
import { choiceNode, responseOpt } from "../authoring";
import { cfx } from "../effects";
import { UKRAINE_REFUGEE_RECEPTION } from "../rules/refugeeReception";
import { russiaUkraineResolutionTransitions } from "../rules/russiaUkraineOutcome";
import type {
  ConflictEvent,
  ConflictRole,
  EventResponseDefinition,
  LivingConflictDef,
  RoleContext,
  RoleDecisionTrees,
} from "../types";

// Historical anchors constrain the pressure window, not the result:
// UNGA 68/262: https://docs.un.org/A/RES/68/262
// Minsk package, endorsed by UNSC 2202: https://docs.un.org/S/RES/2202(2015)
// OSCE monitoring mandate: https://www.osce.org/special-monitoring-mission-to-ukraine/117729

function role(ctx: RoleContext): ConflictRole {
  if (ctx.belligerents.includes(ctx.countryId)) return "belligerent";
  if (ctx.countryId === ctx.backerA) return "backer_a";
  if (ctx.countryId === ctx.backerB) return "backer_b";
  if (ctx.strategicPartners?.includes(ctx.countryId)) return "strategic_partner";
  if (ctx.neighbors.includes(ctx.countryId)) return "neighbor";
  if (ctx.blocMembers.includes(ctx.countryId)) return "bloc";
  return "bystander";
}

function chinaStrategicNode(key: string) {
  return choiceNode(
    `${key}_china`,
    "Beijing weighs Moscow leverage and Pacific exposure",
    "China can cushion Moscow from sanctions, broker a settlement, or hedge for Indo-Pacific leverage.",
    [
      responseOpt(
        "cn_moscow_lifeline",
        "Supply dual-use and economic lifeline",
        "Offset Russian sanctions pressure and sustain Moscow endurance at the cost of higher Western tension.",
        { chinaLifeline: 5, sanctionsOffset: 4, coercion: 2 },
        [],
        0.002,
        {
          campaignCommitment: { kind: "covert", side: "a", scale: 8, covertExposureRisk: 30 },
          responseVisibility: "covert",
        }
      ),
      responseOpt(
        "cn_beijing_settlement",
        "Broker a Beijing peace framework",
        "Press Moscow toward reciprocal limits and a diplomatic off-ramp backed by Chinese mediation.",
        { chinaMediation: 5, diplomacy: 4, restraint: 2, reciprocalConsent: 1 }
      ),
      responseOpt(
        "cn_pacific_hedge",
        "Hedge non-aligned for Pacific leverage",
        "Limit European exposure, avoid sanctions entanglement, and preserve diplomatic leverage elsewhere.",
        { pacificHedge: 5, neutrality: 3, restraint: 2 }
      ),
    ]
  );
}

function historicalTrees(key: string): RoleDecisionTrees {
  return {
    belligerent: choiceNode(
      `${key}_ukraine`,
      "Ukraine chooses its security course",
      "Domestic legitimacy, territorial control, and external alignment pull in different directions.",
      [
        responseOpt(
          "uk_reform",
          "Reform and seek guarantees",
          "Strengthen institutions while seeking binding external guarantees.",
          { legitimacy: 4, diplomacy: 3, deterrence: 2 },
          [],
          0.004
        ),
        responseOpt(
          "uk_neutral",
          "Offer armed neutrality",
          "Trade formal non-alignment for monitored sovereignty guarantees.",
          { diplomacy: 4, neutrality: 4, sovereignConsent: 1 }
        ),
        responseOpt(
          "uk_mobilize",
          "Mobilize national defense",
          "Raise readiness and accept the fiscal and escalation cost.",
          { deterrence: 4, militaryAid: 2, escalation: 2 },
          [],
          0.012,
          {
            campaignRequirement: { minMilitaryReadiness: 30, minLogistics: 25 },
            campaignCommitment: { kind: "military", side: "b", scale: 12, warWearinessDelta: 3 },
          }
        ),
      ]
    ),
    backer_a: choiceNode(
      `${key}_russia`,
      "Russia tests the post-Soviet order",
      "Moscow can bargain over security, sustain proxies, or escalate direct coercion.",
      [
        responseOpt(
          "ru_bargain",
          "Negotiate reciprocal limits",
          "Offer de-escalation tied to neutrality and monitored force limits.",
          { diplomacy: 4, neutrality: 3, restraint: 2, reciprocalConsent: 1 },
          [],
          undefined,
          { campaignCommitment: { kind: "military", scale: -20, warWearinessDelta: -4 } }
        ),
        responseOpt(
          "ru_proxy",
          "Support separatist proxies",
          "Apply deniable military and political pressure.",
          { proxy: 4, coercion: 3, escalation: 2 },
          [],
          0.003,
          {
            campaignRequirement: { minMilitaryReadiness: 30, minLogistics: 30 },
            campaignCommitment: { kind: "covert", side: "a", scale: 10, warWearinessDelta: 2 },
            responseVisibility: "covert",
          }
        ),
        responseOpt(
          "ru_invade",
          "Prepare direct intervention",
          "Use overt force to impose a new territorial settlement.",
          { coercion: 5, escalation: 5 },
          [],
          0.012,
          {
            campaignRequirement: {
              minMilitaryReadiness: 50,
              minLogistics: 45,
              minDomesticSupport: 35,
            },
            campaignCommitment: { kind: "military", side: "a", scale: 20, warWearinessDelta: 6 },
          }
        ),
      ]
    ),
    backer_b: choiceNode(
      `${key}_us`,
      "The United States weighs deterrence",
      "Washington can combine aid, sanctions, alliance reassurance, and diplomacy.",
      [
        responseOpt(
          "us_aid",
          "Coordinate military aid",
          "Supply training, equipment, and intelligence without entering the war directly.",
          { militaryAid: 4, deterrence: 4 },
          [],
          0.006,
          {
            campaignRequirement: { minMilitaryReadiness: 35, minLogistics: 40 },
            campaignCommitment: { kind: "military", side: "b", scale: 8, warWearinessDelta: 2 },
          }
        ),
        responseOpt(
          "us_sanctions",
          "Prepare coordinated sanctions",
          "Threaten finance, technology, and trade restrictions.",
          { sanctions: 4, cohesion: 3 }
        ),
        responseOpt(
          "us_talks",
          "Open strategic talks",
          "Pursue force limits and security guarantees.",
          { diplomacy: 4, restraint: 2 }
        ),
      ]
    ),
    strategic_partner: chinaStrategicNode(key),
    neighbor: choiceNode(
      `${key}_neighbor`,
      "War risk reaches the frontier",
      "Neighbors face refugees, arms transfers, energy exposure, and spillover.",
      [
        responseOpt(
          "receive_refugees",
          "Receive refugees",
          "Fund shelter, services, and legal protection.",
          { aid: 4, cohesion: 2 },
          [],
          undefined,
          {
            refugeeReception: UKRAINE_REFUGEE_RECEPTION,
            campaignCommitment: {
              kind: "humanitarian",
              scale: 12,
              consequences: { civilianStrain: -3 },
            },
          }
        ),
        responseOpt(
          "transit_aid",
          "Become an aid corridor",
          "Move defensive assistance and relief across the frontier.",
          { militaryAid: 3, aid: 2, deterrence: 2 },
          [],
          0.003,
          {
            campaignRequirement: { minMilitaryReadiness: 25, minLogistics: 35 },
            campaignCommitment: { kind: "military", side: "b", scale: 5, warWearinessDelta: 1 },
          }
        ),
        responseOpt(
          "mediate",
          "Host negotiations",
          "Use regional access to sustain ceasefire diplomacy.",
          { diplomacy: 4, restraint: 2 }
        ),
      ]
    ),
    bloc: choiceNode(
      `${key}_europe`,
      "Europe seeks a common policy",
      "Governments balance sanctions, energy exposure, defense, and settlement diplomacy.",
      [
        responseOpt(
          "eu_sanctions",
          "Coordinate economic sanctions",
          "Share the cost of finance, trade, and energy restrictions.",
          { sanctions: 4, cohesion: 4 },
          [cfx("tick", "metric", "economy", "gdpGrowth", -0.002, "Sanctions spillover")]
        ),
        responseOpt(
          "eu_guarantees",
          "Offer security guarantees",
          "Back a monitored settlement with material guarantees.",
          { diplomacy: 3, deterrence: 3, cohesion: 2 }
        ),
        responseOpt(
          "eu_divide",
          "Protect national interests",
          "Limit common commitments and preserve bilateral options.",
          { restraint: 2, cohesion: -3 }
        ),
      ]
    ),
    bystander: choiceNode(
      `${key}_world`,
      "The conflict reshapes global diplomacy",
      "Other governments can uphold sovereignty, mediate, provide relief, or remain neutral.",
      [
        responseOpt(
          "un_mediation",
          "Back UN mediation",
          "Support sovereignty, monitoring, and negotiated settlement.",
          { diplomacy: 3, restraint: 2 }
        ),
        responseOpt(
          "relief",
          "Fund humanitarian relief",
          "Support displaced civilians and damaged communities.",
          { aid: 4 },
          [],
          0.001
        ),
        responseOpt(
          "nonaligned",
          "Remain non-aligned",
          "Avoid sanctions and military commitments.",
          { neutrality: 3 }
        ),
      ]
    ),
  };
}

function broadWarTrees(key: string): RoleDecisionTrees {
  return {
    belligerent: choiceNode(
      `${key}_ukraine_2027`,
      "Kyiv balances attrition defense and diplomacy",
      "Sustained front-line defense, deep strikes, and ceasefire guarantee talks pull readiness and public endurance in opposing directions.",
      [
        responseOpt(
          "uk_attrition_defense",
          "Preserve reserves and hold the line",
          "Rotate brigades, harden air defense, and trade short-term territory for force preservation.",
          { deterrence: 4, legitimacy: 3, militaryAid: 2 },
          [],
          0.008,
          {
            campaignRequirement: { minMilitaryReadiness: 25, minLogistics: 25 },
            campaignCommitment: { kind: "military", side: "b", scale: 10, warWearinessDelta: 2 },
          }
        ),
        responseOpt(
          "uk_deep_strikes",
          "Expand deep infrastructure strikes",
          "Target fuel depots, rail hubs, and defense factories to raise Moscow costs at higher escalation risk.",
          { cyberStrike: 4, deterrence: 3, attritionPressure: 3, escalation: 4 },
          [],
          0.012,
          {
            campaignRequirement: { minMilitaryReadiness: 35, minLogistics: 30 },
            campaignCommitment: { kind: "military", side: "b", scale: 14, warWearinessDelta: 4 },
          }
        ),
        responseOpt(
          "uk_guarantee_ceasefire",
          "Table ceasefire and guarantee terms",
          "Seek a monitored pause tied to binding defense guarantees and future reconstruction pledges.",
          { diplomacy: 5, restraint: 2, sovereignConsent: 1 }
        ),
      ]
    ),
    backer_a: choiceNode(
      `${key}_russia_2027`,
      "Moscow chooses between attrition, escalation, and terms",
      "The Kremlin balances mobilization strain, energy and cyber leverage, and ceasefire conditions.",
      [
        responseOpt(
          "ru_attrition_mobilization",
          "Press attrition mobilization",
          "Expand manpower and wartime output to grind down Ukrainian reserves despite mounting weariness.",
          { coercion: 5, russianMobilization: 5, attritionPressure: 5, escalation: 3 },
          [],
          0.014,
          {
            campaignRequirement: {
              minMilitaryReadiness: 35,
              minLogistics: 30,
              minDomesticSupport: 30,
            },
            campaignCommitment: { kind: "military", side: "a", scale: 18, warWearinessDelta: 6 },
          }
        ),
        responseOpt(
          "ru_energy_cyber_warfare",
          "Weaponize energy exports and cyber strikes",
          "Disrupt power grids, maritime cables, and fuel markets to break European and Ukrainian resolve.",
          { energyWeaponization: 5, cyberStrike: 4, coercion: 4, escalation: 5 },
          [],
          0.008,
          {
            campaignRequirement: { minMilitaryReadiness: 30, minLogistics: 25 },
            campaignCommitment: { kind: "covert", side: "a", scale: 12, warWearinessDelta: 3 },
            responseVisibility: "covert",
          }
        ),
        responseOpt(
          "ru_ceasefire_terms",
          "Propose conditional ceasefire terms",
          "Offer an operational pause tied to territorial recognition and staged sanctions relief.",
          { diplomacy: 4, restraint: 3, reciprocalConsent: 1 },
          [],
          undefined,
          { campaignCommitment: { kind: "military", scale: -16, warWearinessDelta: -3 } }
        ),
      ]
    ),
    backer_b: choiceNode(
      `${key}_us_2027`,
      "Washington calibrates aid, sanctions, and diplomacy",
      "The United States decides whether to surge munitions, tighten financial enforcement, or back an off-ramp.",
      [
        responseOpt(
          "us_aid_surge",
          "Surge air defense and munitions aid",
          "Approve a multi-quarter defense package to stabilize the front and sustain deterrence.",
          { militaryAid: 6, deterrence: 4, cohesion: 3 },
          [],
          0.007,
          {
            campaignRequirement: { minMilitaryReadiness: 35, minLogistics: 35 },
            campaignCommitment: { kind: "military", side: "b", scale: 10, warWearinessDelta: 2 },
          }
        ),
        responseOpt(
          "us_sanctions_tighten",
          "Tighten secondary sanctions and evasion crackdowns",
          "Target shadow fleets, dual-use brokers, and wartime clearing channels.",
          { sanctions: 6, cohesion: 3, deterrence: 2 },
          [cfx("tick", "metric", "economy", "gdpGrowth", -0.001, "Sanctions enforcement")]
        ),
        responseOpt(
          "us_diplomatic_offramp",
          "Back a ceasefire and guarantee off-ramp",
          "Test reciprocal de-escalation channels while maintaining baseline deterrence.",
          { diplomacy: 5, restraint: 2, westernFatigue: 1 }
        ),
      ]
    ),
    strategic_partner: chinaStrategicNode(key),
    neighbor: choiceNode(
      `${key}_neighbor_2027`,
      "Frontline states absorb war strain",
      "Bordering governments manage air-defense corridors, refugee support, and ceasefire mediation.",
      [
        responseOpt(
          "neighbor_air_defense_corridor",
          "Expand transit and air-defense corridor",
          "Keep rail hubs open for Western materiel while guarding border airspace.",
          { militaryAid: 3, deterrence: 3, cohesion: 2 },
          [],
          0.004,
          {
            campaignRequirement: { minMilitaryReadiness: 25, minLogistics: 30 },
            campaignCommitment: { kind: "military", side: "b", scale: 6, warWearinessDelta: 1 },
          }
        ),
        responseOpt(
          "neighbor_refugee_relief",
          "Reinforce refugee and grid relief",
          "Sustain shelter, winterization aid, and cross-border power links.",
          { aid: 5, cohesion: 2 },
          [],
          undefined,
          {
            refugeeReception: UKRAINE_REFUGEE_RECEPTION,
            campaignCommitment: {
              kind: "humanitarian",
              scale: 12,
              consequences: { civilianStrain: -3 },
            },
          }
        ),
        responseOpt(
          "neighbor_ceasefire_broker",
          "Broker prisoner and ceasefire talks",
          "Use regional channels to widen negotiations and curb spillover.",
          { diplomacy: 4, restraint: 2 }
        ),
      ]
    ),
    bloc: choiceNode(
      `${key}_europe_2027`,
      "Europe weighs war fatigue against resolve",
      "Allied capitals balance sanctions enforcement, binding security guarantees, and rising domestic costs.",
      [
        responseOpt(
          "eu_sanctions_enforcement",
          "Enforce energy caps and evasion controls",
          "Close transit loopholes and fund European defense manufacturing despite economic drag.",
          { sanctions: 5, cohesion: 4, deterrence: 2 },
          [cfx("tick", "metric", "economy", "gdpGrowth", -0.002, "War sanctions drag")]
        ),
        responseOpt(
          "eu_security_guarantees",
          "Commit long-term security guarantees",
          "Tie bilateral defense compacts to a credible ceasefire and reconstruction track.",
          { diplomacy: 4, deterrence: 3, cohesion: 3 },
          [],
          0.003
        ),
        responseOpt(
          "eu_domestic_fatigue",
          "Scale back aid under domestic pressure",
          "Slow new outlays and push for rapid war termination to ease household and fiscal strain.",
          { westernFatigue: 5, restraint: 3, cohesion: -3 }
        ),
      ]
    ),
    bystander: choiceNode(
      `${key}_world_2027`,
      "Global capitals respond to protracted war",
      "Non-allied states balance humanitarian relief, diplomatic mediation, and trade exposure.",
      [
        responseOpt(
          "un_ceasefire_push",
          "Back multilateral ceasefire monitoring",
          "Press for an immediate pause and UN-backed inspection protocols.",
          { diplomacy: 4, restraint: 2 }
        ),
        responseOpt(
          "humanitarian_grid_aid",
          "Fund civilian grid and displacement relief",
          "Supply transformers, medicine, and emergency shelter funds.",
          { aid: 4 },
          [],
          0.001
        ),
        responseOpt(
          "trade_nonaligned",
          "Preserve non-aligned trade posture",
          "Keep energy and grain channels open while refusing military commitments.",
          { neutrality: 3, pacificHedge: 1 }
        ),
      ]
    ),
  };
}

function armisticeReconstructionTrees(key: string): RoleDecisionTrees {
  return {
    belligerent: choiceNode(
      `${key}_ukraine_postwar`,
      "Ukraine secures recovery and deterrence",
      "Kyiv must lock in external guarantees, monitor the contact line, or brace for renewed aggression.",
      [
        responseOpt(
          "uk_rebuild_guarantees",
          "Prioritize reconstruction and guarantees",
          "Direct recovery funds into energy, rail, and housing backed by allied defense pledges.",
          { reconstruction: 5, diplomacy: 3, deterrence: 2, sovereignConsent: 1 },
          [],
          0.005
        ),
        responseOpt(
          "uk_ceasefire_monitoring",
          "Expand ceasefire monitoring",
          "Support joint verification missions and buffer-zone transparency to deter violations.",
          { diplomacy: 4, restraint: 3, deterrence: 2 }
        ),
        responseOpt(
          "uk_rearm_relapse",
          "Fortify lines and prepare contingency strikes",
          "Prioritize rapid rearmament over normalization, risking renewed escalation along the line.",
          { deterrence: 5, escalation: 4, relapsePressure: 3 },
          [],
          0.01,
          {
            campaignRequirement: { minMilitaryReadiness: 25, minLogistics: 25 },
            campaignCommitment: { kind: "military", side: "b", scale: 10, warWearinessDelta: 2 },
          }
        ),
      ]
    ),
    backer_a: choiceNode(
      `${key}_russia_postwar`,
      "Moscow weighs settlement compliance or relapse",
      "Russia decides whether to trade compliance for sanctions relief, hold frozen leverage, or test the ceasefire.",
      [
        responseOpt(
          "ru_abide_sanctions_unwind",
          "Comply to unlock staged sanctions unwind",
          "Respect monitoring lines and negotiate phased restoration of export access.",
          { diplomacy: 4, sanctionsUnwind: 5, restraint: 3, reciprocalConsent: 1 }
        ),
        responseOpt(
          "ru_frozen_leverage",
          "Hold frozen line for long-term leverage",
          "Avoid major attacks while keeping reserves staged and rejecting final border terms.",
          { coercion: 2, restraint: 2, escalation: 2 }
        ),
        responseOpt(
          "ru_relapse_pressure",
          "Test ceasefire with gray-zone pressure",
          "Stage probes, cyber intrusions, and troop build-ups to exploit allied fatigue.",
          { relapsePressure: 5, coercion: 4, escalation: 5 },
          [],
          0.008,
          {
            campaignRequirement: { minMilitaryReadiness: 30, minLogistics: 25 },
            campaignCommitment: { kind: "covert", side: "a", scale: 10, warWearinessDelta: 3 },
            responseVisibility: "covert",
          }
        ),
      ]
    ),
    backer_b: choiceNode(
      `${key}_us_postwar`,
      "Washington manages postwar guarantees and sanctions",
      "The United States chooses between binding enforcement, conditional sanctions unwind, or durable containment.",
      [
        responseOpt(
          "us_enforce_guarantees",
          "Enforce binding security guarantees",
          "Anchor postwar deterrence with rotational readiness, air defense, and monitoring tech.",
          { deterrence: 5, cohesion: 3, reconstruction: 3 },
          [],
          0.004
        ),
        responseOpt(
          "us_conditional_unwind",
          "Offer conditional sanctions unwind",
          "Exchange phased trade easing for verified Russian withdrawals and demilitarized zones.",
          { sanctionsUnwind: 5, diplomacy: 4, restraint: 2 }
        ),
        responseOpt(
          "us_maintain_containment",
          "Maintain long-term sanctions containment",
          "Keep financial and technology restrictions locked in until full sovereignty restoration.",
          { sanctions: 5, deterrence: 3, cohesion: 2 }
        ),
      ]
    ),
    strategic_partner: choiceNode(
      `${key}_china_postwar`,
      "Beijing positions for postwar Eurasia",
      "China can finance reconstruction, cushion Russian rearmament, or pivot attention back to the Pacific.",
      [
        responseOpt(
          "cn_reconstruction_finance",
          "Co-finance infrastructure reconstruction",
          "Offer commercial credit and transit agreements tied to stable rail and port corridors.",
          { reconstruction: 4, chinaMediation: 4, diplomacy: 3 },
          [],
          0.002
        ),
        responseOpt(
          "cn_moscow_rearm_cushion",
          "Keep dual-use lifeline open for Moscow",
          "Protect strategic depth with Russia while eroding Western sanctions leverage.",
          { chinaLifeline: 4, sanctionsOffset: 4, relapsePressure: 2 },
          [],
          0.002,
          {
            campaignCommitment: { kind: "covert", side: "a", scale: 6, covertExposureRisk: 25 },
            responseVisibility: "covert",
          }
        ),
        responseOpt(
          "cn_pivot_pacific",
          "Pivot diplomatic capital to the Pacific",
          "Scale back European entanglement while locking in energy discounts and strategic autonomy.",
          { pacificHedge: 5, neutrality: 3, restraint: 2 }
        ),
      ]
    ),
    neighbor: choiceNode(
      `${key}_neighbor_postwar`,
      "Neighbors oversee return and border security",
      "Frontier capitals coordinate displaced returns, border deterrence, and monitoring hubs.",
      [
        responseOpt(
          "neighbor_return_corridors",
          "Open voluntary return corridors",
          "Invest in customs, rail links, and housing support for returning families.",
          { reconstruction: 4, aid: 4, diplomacy: 2 },
          [],
          0.002
        ),
        responseOpt(
          "neighbor_border_deterrence",
          "Reinforce eastern border deterrence",
          "Maintain hardened defenses and munitions depots to deter a sudden relapse.",
          { deterrence: 4, cohesion: 2 },
          [],
          0.003
        ),
        responseOpt(
          "neighbor_monitoring_hub",
          "Host ceasefire verification headquarters",
          "Provide neutral logistics for aerial and ground observers along the line.",
          { diplomacy: 4, restraint: 2 }
        ),
      ]
    ),
    bloc: choiceNode(
      `${key}_europe_postwar`,
      "Europe funds recovery and sanctions posture",
      "Allied governments debate reconstruction bonds, holding sanctions leverage, or gradual normalization.",
      [
        responseOpt(
          "eu_reconstruction_facility",
          "Fund European reconstruction facility",
          "Mobilize long-term capital for power, housing, and industrial integration.",
          { reconstruction: 5, cohesion: 3, diplomacy: 2 },
          [],
          0.004
        ),
        responseOpt(
          "eu_sanctions_hold",
          "Hold sanctions until compliance is verified",
          "Preserve economic leverage and back joint European deterrence.",
          { sanctions: 4, deterrence: 3, cohesion: 3 }
        ),
        responseOpt(
          "eu_gradual_normalize",
          "Begin gradual commercial normalization",
          "Ease selected trade barriers to lower European energy and industrial costs.",
          { sanctionsUnwind: 4, diplomacy: 2, westernFatigue: 2 }
        ),
      ]
    ),
    bystander: choiceNode(
      `${key}_world_postwar`,
      "International partners sustain fragile peace",
      "Global capitals support monitoring, civilian return, or renewed non-aligned commerce.",
      [
        responseOpt(
          "un_peace_monitors",
          "Support UN peace monitors",
          "Contribute observers and technical verification funding.",
          { diplomacy: 4, restraint: 2 }
        ),
        responseOpt(
          "relief_return",
          "Fund demining and recovery relief",
          "Finance clearance, hospitals, and municipal restoration.",
          { aid: 4, reconstruction: 3 },
          [],
          0.001
        ),
        responseOpt(
          "postwar_nonaligned",
          "Resume non-aligned trade",
          "Expand commercial ties with all sides without security obligations.",
          { neutrality: 3 }
        ),
      ]
    ),
  };
}

const historicalOutcomes: GlobalResponseOutcome[] = [
  {
    outcomeId: "negotiated_neutrality",
    label: "Guaranteed accommodation",
    description: "Reciprocal limits and guarantees produce an armed-neutrality settlement.",
    priority: 80,
    conditions: [
      { axis: "diplomacy", min: 9 },
      { axis: "neutrality", min: 5 },
      { axis: "sovereignConsent", min: 1 },
      { axis: "reciprocalConsent", min: 1 },
    ],
    intensityDelta: -12,
    trackDeltas: {
      settlementMomentum: 20,
      escalationRisk: -18,
      coercivePressure: -10,
      territorialControl: 4,
      directIntervention: -100,
    },
    campaignDelta: { settlementMomentum: 18, civilianStrain: -6 },
    tensionDelta: -7,
    wireMessage:
      "Negotiators outline reciprocal security limits and monitored guarantees for Ukraine.",
  },
  {
    outcomeId: "deterrence_holds",
    label: "Deterrence holds",
    description: "Cohesive aid and readiness raise the cost of overt attack.",
    priority: 70,
    conditions: [
      { axis: "deterrence", min: 8 },
      { axis: "cohesion", min: 4 },
    ],
    intensityDelta: -6,
    trackDeltas: { deterrence: 16, allianceCohesion: 10, coercivePressure: -5, escalationRisk: -7 },
    campaignDelta: { regionalSpillover: -3 },
    tensionDelta: -3,
    wireMessage: "Coordinated readiness and assistance deter immediate escalation.",
  },
  {
    outcomeId: "sanctions_and_aid",
    label: "Sanctions and military aid",
    description:
      "Economic pressure and defensive aid constrain aggression but deepen confrontation.",
    priority: 60,
    conditions: [
      { axis: "sanctions", min: 6 },
      { axis: "militaryAid", min: 5 },
    ],
    intensityDelta: 2,
    trackDeltas: {
      sanctionsPressure: 15,
      westernAid: 14,
      deterrence: 8,
      escalationRisk: 4,
      warWeariness: 3,
    },
    campaignDelta: { regionalSpillover: 3 },
    tensionDelta: 5,
    wireMessage: "A coalition coordinates sanctions and defensive aid for Ukraine.",
  },
  {
    outcomeId: "proxy_conflict",
    label: "Proxy conflict",
    description:
      "Deniable support produces a durable territorial confrontation below full invasion.",
    priority: 65,
    conditions: [{ axis: "proxy", min: 4 }],
    intensityDelta: 8,
    trackDeltas: {
      separatistCapacity: 16,
      coercivePressure: 6,
      territorialControl: -10,
      displacement: 7,
      infrastructureDamage: 4,
      escalationRisk: 8,
      settlementMomentum: -5,
    },
    nextConflictStatus: "active",
    campaignDelta: { casualties: 4, refugees: 6, civilianStrain: 6 },
    tensionDelta: 5,
    wireMessage: "Proxy forces open a sustained territorial conflict in Ukraine.",
  },
  {
    outcomeId: "limited_incursion",
    label: "Limited direct fighting",
    description: "Direct forces enter a limited confrontation before broader mobilization.",
    priority: 39,
    conditions: [{ axis: "limitedOperations", min: 1 }],
    intensityDelta: 10,
    trackDeltas: {
      coercivePressure: 12,
      separatistCapacity: 10,
      directIntervention: 20,
      territorialControl: -8,
      displacement: 8,
      infrastructureDamage: 6,
      escalationRisk: 15,
      warWeariness: 5,
    },
    nextConflictStatus: "active",
    campaignDelta: { casualties: 5, refugees: 8, civilianStrain: 6, infrastructureDamage: 6 },
    tensionDelta: 6,
    wireMessage: "Limited direct fighting raises the risk of a wider European war.",
  },
  {
    outcomeId: "broad_invasion",
    label: "Broad invasion",
    description: "Direct intervention turns coercive pressure into interstate war.",
    priority: 66,
    conditions: [
      { axis: "coercion", min: 5 },
      { axis: "escalation", min: 5 },
    ],
    intensityDelta: 18,
    trackDeltas: {
      territorialControl: -18,
      coercivePressure: 12,
      separatistCapacity: 10,
      directIntervention: 20,
      displacement: 18,
      infrastructureDamage: 16,
      escalationRisk: 15,
      warWeariness: 8,
    },
    nextConflictStatus: "active",
    campaignDelta: {
      casualties: 12,
      refugees: 18,
      civilianStrain: 16,
      infrastructureDamage: 15,
      regionalSpillover: 10,
    },
    tensionDelta: 12,
    wireMessage: "Russian forces open a broad invasion of Ukraine.",
  },
  {
    outcomeId: "fragmented_response",
    label: "Fragmented response",
    description: "Mixed signals leave coercion, insecurity, and domestic pressure unresolved.",
    priority: 0,
    conditions: [],
    intensityDelta: 4,
    trackDeltas: {
      coercivePressure: 5,
      escalationRisk: 4,
      ukrainianLegitimacy: -3,
      settlementMomentum: -2,
    },
    campaignDelta: { civilianStrain: 2 },
    tensionDelta: 2,
    wireMessage: "International divisions leave the Russia-Ukraine crisis unresolved.",
  },
];

const broadWarOutcomes: GlobalResponseOutcome[] = [
  {
    outcomeId: "ceasefire_framework",
    label: "Ceasefire framework",
    description:
      "Reciprocal consent and diplomatic pressure build momentum toward a monitored pause.",
    priority: 85,
    conditions: [
      { axis: "diplomacy", min: 8 },
      { axis: "sovereignConsent", min: 1 },
      { axis: "reciprocalConsent", min: 1 },
    ],
    intensityDelta: -10,
    trackDeltas: {
      settlementMomentum: 20,
      escalationRisk: -14,
      coercivePressure: -10,
      warWeariness: -4,
    },
    campaignDelta: { settlementMomentum: 16, civilianStrain: -5 },
    tensionDelta: -6,
    wireMessage: "Talks produce a draft ceasefire framework with monitoring conditions.",
  },
  {
    outcomeId: "coalition_attrition_hold",
    label: "Coalition attrition hold",
    description:
      "Sustained Western aid and tighter sanctions squeeze Moscow's economy and hold the front.",
    priority: 75,
    conditions: [
      { axis: "militaryAid", min: 6 },
      { axis: "sanctions", min: 5 },
    ],
    intensityDelta: 2,
    trackDeltas: {
      westernAid: 10,
      sanctionsPressure: 12,
      deterrence: 10,
      warWeariness: 6,
      russianEconomicStrain: 8,
      coercivePressure: -6,
    },
    campaignDelta: { regionalSpillover: 2 },
    tensionDelta: 3,
    wireMessage: "Allied aid and tighter sanctions deepen attrition pressure on Moscow.",
  },
  {
    outcomeId: "energy_cyber_escalation",
    label: "Energy and cyber escalation",
    description: "Asymmetric strikes against grids, fuel, and cables widen escalation danger.",
    priority: 70,
    conditions: [{ axis: "energyWeaponization", min: 4 }],
    intensityDelta: 12,
    trackDeltas: {
      infrastructureDamage: 12,
      escalationRisk: 14,
      coercivePressure: 8,
      warWeariness: 6,
      displacement: 6,
    },
    nextConflictStatus: "active",
    campaignDelta: { infrastructureDamage: 12, civilianStrain: 10, regionalSpillover: 6 },
    tensionDelta: 7,
    wireMessage: "Energy and cyber strikes widen the war's strain across critical infrastructure.",
  },
  {
    outcomeId: "cyber_retaliation_escalation",
    label: "Critical infrastructure strike exchange",
    description: "Deep cyber and logistics strikes intensify attrition and red-line risks.",
    priority: 69,
    conditions: [{ axis: "cyberStrike", min: 4 }],
    intensityDelta: 10,
    trackDeltas: {
      infrastructureDamage: 10,
      escalationRisk: 12,
      coercivePressure: 6,
      warWeariness: 5,
    },
    nextConflictStatus: "active",
    campaignDelta: { infrastructureDamage: 10, civilianStrain: 8, regionalSpillover: 5 },
    tensionDelta: 6,
    wireMessage:
      "Deep strikes on logistics and infrastructure sharpen escalation risk along the front.",
  },
  {
    outcomeId: "attrition_offensive",
    label: "Attrition offensive",
    description: "Expanded mobilization pushes the front at steep human and economic cost.",
    priority: 65,
    conditions: [
      { axis: "coercion", min: 5 },
      { axis: "russianMobilization", min: 4 },
    ],
    intensityDelta: 10,
    trackDeltas: {
      coercivePressure: 10,
      warWeariness: 9,
      displacement: 8,
      territorialControl: -6,
      escalationRisk: 8,
      russianEconomicStrain: 6,
    },
    nextConflictStatus: "active",
    campaignDelta: { casualties: 10, refugees: 8, civilianStrain: 8 },
    tensionDelta: 6,
    wireMessage: "A renewed mobilization offensive grinds along the contact line.",
  },
  {
    outcomeId: "western_fatigue_drift",
    label: "Western fatigue drift",
    description: "Waning allied appetite erodes aid and cohesion, emboldening coercive leverage.",
    priority: 55,
    conditions: [{ axis: "westernFatigue", min: 4 }],
    intensityDelta: 2,
    trackDeltas: {
      westernAid: -12,
      allianceCohesion: -10,
      deterrence: -8,
      coercivePressure: 8,
      settlementMomentum: 4,
    },
    campaignDelta: { regionalSpillover: 4 },
    tensionDelta: 4,
    wireMessage: "Growing domestic fatigue slows Western support packages for Ukraine.",
  },
  {
    outcomeId: "protracted_stalemate",
    label: "Protracted stalemate",
    description: "Neither side achieves a decisive break while weariness and damage accumulate.",
    priority: 0,
    conditions: [],
    intensityDelta: 3,
    trackDeltas: {
      warWeariness: 5,
      displacement: 3,
      infrastructureDamage: 3,
      escalationRisk: 2,
    },
    campaignDelta: { casualties: 4, civilianStrain: 4 },
    tensionDelta: 1,
    wireMessage: "Heavy fighting holds in a costly stalemate across Ukraine.",
  },
];

const armisticeReconstructionOutcomes: GlobalResponseOutcome[] = [
  {
    outcomeId: "guaranteed_reconstruction",
    label: "Guaranteed reconstruction",
    description: "Security pledges and joint financing accelerate recovery and ease tension.",
    priority: 85,
    conditions: [
      { axis: "reconstruction", min: 7 },
      { axis: "diplomacy", min: 6 },
    ],
    intensityDelta: -10,
    trackDeltas: {
      reconstruction: 16,
      displacement: -10,
      infrastructureDamage: -8,
      sanctionsPressure: -8,
      escalationRisk: -10,
      settlementMomentum: 10,
    },
    campaignDelta: { settlementMomentum: 14, civilianStrain: -8, regionalSpillover: -6 },
    tensionDelta: -5,
    wireMessage: "Security guarantees unlock a major reconstruction push across Ukraine.",
  },
  {
    outcomeId: "staged_sanctions_unwind",
    label: "Staged sanctions unwind",
    description: "Verified compliance opens phased trade relief while keeping monitoring intact.",
    priority: 75,
    conditions: [
      { axis: "sanctionsUnwind", min: 6 },
      { axis: "diplomacy", min: 4 },
    ],
    intensityDelta: -8,
    trackDeltas: {
      sanctionsPressure: -18,
      reconstruction: 10,
      settlementMomentum: 12,
      escalationRisk: -8,
      warWeariness: -6,
    },
    campaignDelta: { settlementMomentum: 10, civilianStrain: -5 },
    tensionDelta: -4,
    wireMessage: "Governments agree to staged sanctions relief tied to ceasefire verification.",
  },
  {
    outcomeId: "ceasefire_relapse_crisis",
    label: "Ceasefire relapse crisis",
    description: "Violations and gray-zone probes push the fragile armistice toward renewed war.",
    priority: 70,
    conditions: [
      { axis: "relapsePressure", min: 4 },
      { axis: "escalation", min: 4 },
    ],
    intensityDelta: 14,
    trackDeltas: {
      escalationRisk: 18,
      coercivePressure: 12,
      settlementMomentum: -12,
      warWeariness: 5,
    },
    campaignDelta: { regionalSpillover: 10, civilianStrain: 6 },
    tensionDelta: 8,
    wireMessage: "Ceasefire violations and troop movements threaten a relapse into open war.",
  },
  {
    outcomeId: "armed_containment",
    label: "Armed containment",
    description: "Deterrence and standing sanctions preserve the pause without normalization.",
    priority: 60,
    conditions: [
      { axis: "deterrence", min: 6 },
      { axis: "sanctions", min: 4 },
    ],
    intensityDelta: -2,
    trackDeltas: {
      deterrence: 10,
      sanctionsPressure: 6,
      allianceCohesion: 8,
      escalationRisk: -3,
    },
    campaignDelta: { regionalSpillover: -2 },
    tensionDelta: 1,
    wireMessage: "Allies sustain deterrence and sanctions to hold the postwar contact line.",
  },
  {
    outcomeId: "fragile_freeze",
    label: "Fragile freeze",
    description: "Recovery inches forward while unresolved terms keep relapse risk alive.",
    priority: 0,
    conditions: [],
    intensityDelta: 0,
    trackDeltas: {
      reconstruction: 4,
      escalationRisk: 2,
      warWeariness: -2,
    },
    campaignDelta: { civilianStrain: -1 },
    tensionDelta: 0,
    wireMessage: "The armistice holds uneasily as reconstruction proceeds in fits and starts.",
  },
];

function withTradeSanction(outcomes: GlobalResponseOutcome[]): GlobalResponseOutcome[] {
  // A country's chosen trade restriction survives another country's winning
  // military or diplomatic outcome. The shell requires actual consent and
  // creates expiring embargoes; unsubmitted defaults cannot impose sanctions.
  return outcomes.map((outcome): GlobalResponseOutcome => ({
    ...outcome,
    tradeSanction: {
      targetRole: "backer_a",
      participationAxis: "sanctions",
      commodity: "oil",
      durationTurns: 24,
    },
  }));
}

function event(phase: string): ConflictEvent {
  if (phase === "broad_war") {
    const response: EventResponseDefinition = {
      windowTurns: 24,
      decisionTrees: broadWarTrees(phase),
      defaultOptionIdByRole: {
        belligerent: "uk_attrition_defense",
        backer_a: "ru_ceasefire_terms",
        backer_b: "us_diplomatic_offramp",
        strategic_partner: "cn_pacific_hedge",
        neighbor: "neighbor_ceasefire_broker",
        bloc: "eu_security_guarantees",
        bystander: "trade_nonaligned",
      },
      outcomes: withTradeSanction(broadWarOutcomes),
      defaultOutcomeId: "protracted_stalemate",
    };
    return {
      key: `${phase}_response`,
      kind: "authored",
      severity: "critical",
      affects: "all",
      trigger: { onPhaseEnter: true, everyTurns: 24 },
      headline: "Attrition and diplomacy contest the Russia-Ukraine war",
      body: "Mobilization strain, energy and cyber strikes, sanctions, aid fatigue, and Beijing's posture determine how the war ends or widens.",
      response,
    };
  }
  if (phase === "armistice_reconstruction") {
    const response: EventResponseDefinition = {
      windowTurns: 24,
      decisionTrees: armisticeReconstructionTrees(phase),
      defaultOptionIdByRole: {
        belligerent: "uk_ceasefire_monitoring",
        backer_a: "ru_abide_sanctions_unwind",
        backer_b: "us_conditional_unwind",
        strategic_partner: "cn_pivot_pacific",
        neighbor: "neighbor_monitoring_hub",
        bloc: "eu_reconstruction_facility",
        bystander: "postwar_nonaligned",
      },
      outcomes: withTradeSanction(armisticeReconstructionOutcomes),
      defaultOutcomeId: "fragile_freeze",
    };
    return {
      key: `${phase}_response`,
      kind: "authored",
      severity: "major",
      affects: "all",
      trigger: { onPhaseEnter: true, everyTurns: 24 },
      headline: "Postwar guarantees and recovery face relapse pressure",
      body: "Security guarantees, sanctions leverage, reconstruction financing, and border monitoring shape whether peace endures or breaks down.",
      response,
    };
  }
  const response: EventResponseDefinition = {
    windowTurns: 24,
    decisionTrees: historicalTrees(phase),
    defaultOptionIdByRole: {
      belligerent: "uk_reform",
      backer_a: "ru_bargain",
      backer_b: "us_talks",
      strategic_partner: "cn_pacific_hedge",
      neighbor: "mediate",
      bloc: "eu_guarantees",
      bystander: "nonaligned",
    },
    outcomes: withTradeSanction(historicalOutcomes),
    defaultOutcomeId: "fragmented_response",
  };
  return {
    key: `${phase}_response`,
    kind: "authored",
    severity: "major",
    affects: "all",
    trigger: { onPhaseEnter: true, everyTurns: 24 },
    headline: "European security hangs on the Russia-Ukraine crisis",
    body: "Coercion, deterrence, domestic legitimacy, and diplomacy shape whether confrontation freezes, settles, or widens.",
    response,
  };
}

export const RUSSIA_UKRAINE_DEF: LivingConflictDef = {
  key: "russia_ukraine_security",
  type: "geopolitical",
  name: "Russia-Ukraine Security Crisis",
  fromYear: 2013,
  untilYear: 2027,
  presetOpeningWindows: [
    { preset: "2027-default", disposition: "inherited", fromYear: 2027, untilYear: 2045 },
  ],
  autoOpen: true,
  hostCountry: "UKR",
  participants: {
    belligerents: ["UKR"],
    backerA: "RU",
    backerB: "US",
    strategicPartners: ["CN"],
    neighbors: ["PL", "RO", "HU", "TR"],
    blocMembers: ["UK", "DE", "FR", "IT"],
    bystanders: ["IN", "BR", "NG", "JP", "IE", "SE", "FI"],
  },
  participantFallbacks: { UKR: ["RU", "PL", "RO"], RU: ["CN"], US: ["UK", "FR"], PL: ["DE", "RO"] },
  roleResolver: role,
  tracks: {
    ukrainianLegitimacy: { initial: 48 },
    territorialControl: { initial: 100 },
    coercivePressure: { initial: 35 },
    directIntervention: { initial: 0 },
    separatistCapacity: { initial: 8 },
    deterrence: { initial: 30 },
    allianceCohesion: { initial: 45 },
    sanctionsPressure: { initial: 0 },
    westernAid: { initial: 0 },
    displacement: { initial: 0 },
    infrastructureDamage: { initial: 0 },
    escalationRisk: { initial: 25 },
    warWeariness: { initial: 0 },
    settlementMomentum: { initial: 12 },
    reconstruction: { initial: 0 },
    russianEconomicStrain: { initial: 0 },
    natoSpillover: { initial: 0 },
  },
  scheduledPressures: [
    {
      key: "alignment_pressure",
      fromYear: 2013,
      untilYear: 2015,
      everyTurns: 12,
      phaseKeys: ["alignment_crisis", "territorial_confrontation"],
      trackDeltas: { coercivePressure: 4, ukrainianLegitimacy: -2, escalationRisk: 3 },
    },
    {
      key: "contact_line_pressure",
      fromYear: 2015,
      everyTurns: 12,
      phaseKeys: ["proxy_conflict", "mobilization"],
      trackDeltas: { warWeariness: 2, displacement: 2, settlementMomentum: -1 },
    },
    {
      key: "war_damage",
      everyTurns: 12,
      phaseKeys: ["broad_war"],
      trackDeltas: { displacement: 5, infrastructureDamage: 4, warWeariness: 4, escalationRisk: 2 },
    },
    {
      key: "recovery",
      everyTurns: 12,
      phaseKeys: ["armistice_reconstruction"],
      trackDeltas: {
        reconstruction: 4,
        displacement: -2,
        infrastructureDamage: -2,
        warWeariness: -2,
      },
    },
  ],
  transitions: [
    ...["alignment_crisis", "territorial_confrontation"].map((fromPhase) => ({
      key: `early_deterrence_${fromPhase}`,
      fromPhase,
      toPhase: "armistice_reconstruction",
      toStatus: "ceasefire" as const,
      priority: 95,
      conditions: [
        { track: "deterrence", min: 70 },
        { track: "allianceCohesion", min: 60 },
        { track: "escalationRisk", max: 45 },
      ],
    })),
    {
      key: "territorial_crisis",
      fromPhase: "alignment_crisis",
      toPhase: "territorial_confrontation",
      conditions: [
        { track: "coercivePressure", min: 48 },
        { track: "ukrainianLegitimacy", max: 48 },
      ],
    },
    {
      key: "early_accommodation",
      fromPhase: "alignment_crisis",
      toPhase: "armistice_reconstruction",
      toStatus: "settled",
      priority: 90,
      conditions: [
        { track: "settlementMomentum", min: 60 },
        { track: "escalationRisk", max: 30 },
      ],
    },
    {
      key: "proxy_war",
      fromPhase: "territorial_confrontation",
      toPhase: "proxy_conflict",
      conditions: [{ track: "separatistCapacity", min: 35 }],
    },
    {
      key: "negotiated_accommodation",
      fromPhase: "territorial_confrontation",
      toPhase: "armistice_reconstruction",
      toStatus: "settled",
      priority: 90,
      conditions: [
        { track: "settlementMomentum", min: 65 },
        { track: "coercivePressure", max: 40 },
      ],
    },
    {
      key: "mobilize",
      fromPhase: "proxy_conflict",
      toPhase: "mobilization",
      conditions: [
        { track: "escalationRisk", min: 58 },
        { track: "coercivePressure", min: 55 },
        { track: "directIntervention", min: 1 },
      ],
    },
    {
      key: "frozen_conflict",
      fromPhase: "proxy_conflict",
      toPhase: "armistice_reconstruction",
      toStatus: "ceasefire",
      priority: 80,
      conditions: [
        { track: "settlementMomentum", min: 58 },
        { track: "escalationRisk", max: 42 },
      ],
    },
    {
      key: "invasion",
      fromPhase: "mobilization",
      toPhase: "broad_war",
      conditions: [
        { track: "escalationRisk", min: 78 },
        { track: "deterrence", max: 55 },
        { track: "directIntervention", min: 1 },
      ],
    },
    {
      key: "deterrence_success",
      fromPhase: "mobilization",
      toPhase: "proxy_conflict",
      toStatus: "ceasefire",
      priority: 90,
      conditions: [
        { track: "deterrence", min: 70 },
        { track: "allianceCohesion", min: 60 },
      ],
    },
    ...russiaUkraineResolutionTransitions(),
    {
      key: "renewed_war",
      fromPhase: "armistice_reconstruction",
      toPhase: "broad_war",
      toStatus: "active",
      priority: 100,
      conditions: [{ track: "escalationRisk", min: 82 }],
    },
  ],
  phases: [
    {
      level: 1,
      key: "alignment_crisis",
      label: "Alignment and legitimacy crisis",
      summary:
        "Ukraine's domestic legitimacy and external alignment become a regional security contest.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("alignment_crisis")],
    },
    {
      level: 2,
      key: "territorial_confrontation",
      label: "Territorial confrontation",
      summary:
        "Sovereignty, borders, protest, and coercion collide without predetermining annexation.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("territorial_confrontation")],
    },
    {
      level: 3,
      key: "proxy_conflict",
      label: "Proxy or frozen conflict",
      summary:
        "Armed proxies and an unstable contact line sustain displacement and escalation risk.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("proxy_conflict")],
    },
    {
      level: 4,
      key: "mobilization",
      label: "Mobilization and deterrence",
      summary:
        "Force concentrations and alliance choices create a final opportunity for deterrence or settlement.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("mobilization")],
    },
    {
      level: 5,
      key: "broad_war",
      label: "Broad interstate war",
      summary:
        "Direct war drives casualties, infrastructure damage, displacement, and escalation danger.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("broad_war")],
    },
    {
      level: 6,
      key: "armistice_reconstruction",
      label: "Armistice and reconstruction",
      summary:
        "A settlement, frozen ceasefire, or negotiated neutrality must survive recovery and relapse risk.",
      advancePressure: 999,
      decisionTrees: {},
      events: [event("armistice_reconstruction")],
    },
  ],
};
