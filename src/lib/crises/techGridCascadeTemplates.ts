import type { CrisisEffect, CrisisTemplate } from "@/lib/db/types/crisis";
import { fx, gdpLoss, marginShock } from "@/lib/crises/templateHelpers";
import { HERO, option, type ModernOption } from "@/lib/crises/modernEnergyCrises";
import {
  TECH_GRID_CASCADE_FAMILY,
  TECH_GRID_CASCADE_FROM_YEAR,
  TECH_GRID_CASCADE_UNTIL_YEAR,
} from "@/lib/crises/rules/techGridCascade";

interface CascadeRungSpec {
  rung: number;
  name: string;
  heroImage: string;
  description: string;
  durationTurns: number;
  effects: CrisisEffect[];
  wireStart: string;
  wireEnd: string;
  prompt: { title: string; description: string };
  options: [ModernOption, ModernOption, ModernOption];
  fund: { title: string; description: string; target: number };
  outcome: { message: string; effects: CrisisEffect[] };
}

function cascadeRungTemplate(spec: CascadeRungSpec): CrisisTemplate {
  return {
    name: spec.name,
    heroImage: spec.heroImage,
    description: spec.description,
    fromYear: TECH_GRID_CASCADE_FROM_YEAR,
    untilYear: TECH_GRID_CASCADE_UNTIL_YEAR,
    scope: "global",
    countryIds: [],
    regionIds: [],
    durationTurns: spec.durationTurns,
    durationByScope: { country: spec.durationTurns, global: spec.durationTurns },
    chain: { family: TECH_GRID_CASCADE_FAMILY, rung: spec.rung },
    effects: spec.effects,
    wireMessageOnStart: spec.wireStart,
    wireMessageOnEnd: spec.wireEnd,
    interactionDefinition: {
      decisionTree: [
        {
          nodeId: "response",
          type: "choice",
          title: spec.prompt.title,
          description: spec.prompt.description,
          requiredRoles: ["headOfState"],
          timeLimitMinutes: null,
          options: spec.options.map(option),
        },
        {
          nodeId: "fund",
          type: "collective",
          title: spec.fund.title,
          description: spec.fund.description,
          collectiveTarget: spec.fund.target,
          collectiveCurrency: "USD",
          requiredRoles: ["headOfState", "cabinet"],
          timeLimitMinutes: 1440,
          options: [
            {
              optionId: "contribute_10m",
              label: "Contribute $1B",
              description: "Commit $1B to the emergency recovery fund.",
              collectiveContribution: 1_000_000_000,
              nextNodeId: "terminal",
              effects: [],
            },
            {
              optionId: "contribute_5m",
              label: "Contribute $500M",
              description: "Commit $500M to the emergency recovery fund.",
              collectiveContribution: 500_000_000,
              nextNodeId: "terminal",
              effects: [],
            },
            {
              optionId: "decline",
              label: "Decline",
              description: "No contribution.",
              collectiveContribution: 0,
              nextNodeId: "terminal",
              effects: [],
            },
          ],
        },
        {
          nodeId: "terminal",
          type: "terminal",
          title: "Stage response set",
          description: "The national response is locked in.",
          outcomeMessage: spec.outcome.message,
          outcomeEffects: spec.outcome.effects,
          requiredRoles: ["any"],
          timeLimitMinutes: null,
        },
      ],
      autoResolveOnExpiry: true,
    },
  };
}

const SOLAR_SURGE = cascadeRungTemplate({
  rung: 1,
  name: "Geomagnetic and Orbital Surge",
  heroImage: HERO.grid,
  description:
    "An extreme geomagnetic storm collides with congested orbital lanes. Communications satellites tumble, timing signals drop out, and induced currents trip high-voltage transformers across interconnected grids. Over 6 turns power reliability falls sharply, logistics and tech margins drop, and warning signs point to deeper grid instability.",
  durationTurns: 6,
  effects: [
    fx("tick", "metric", "infrastructure", "power", -0.04, "Transformers tripped by solar surge"),
    fx("tick", "metric", "economy", "gdp", -0.01, "Satellite and timing outages"),
    marginShock(-3, "Comms and routing disruption", "financial"),
    fx("tick", "approval", "government", "overall", -0.015, "Public alarm over orbital outages"),
  ],
  wireStart:
    "Stage 1 of a tech grid cascade: a severe geomagnetic storm and orbital debris surge are knocking out satellites and high-voltage transformers worldwide.",
  wireEnd:
    "The geomagnetic surge is easing, but damaged transformers and lost orbital timing links are destabilizing interconnected regional grids.",
  prompt: {
    title: "Solar and orbital surge response",
    description:
      "Grid operators warn that overloaded substations could trigger a wider blackout. What do you order?",
  },
  options: [
    {
      id: "precautionary_shedding",
      label: "Order precautionary load shedding",
      description:
        "Disconnect vulnerable transmission corridors before the peak surge hits. Costs output now, saves transformers, and shortens this stage.",
      effects: [
        fx(
          "flat",
          "metric",
          "infrastructure",
          "power",
          0.03,
          "High-voltage transformers protected"
        ),
        fx("flat", "metric", "economy", "gdp", -0.004, "Planned shutdown output cost"),
      ],
      cutsTurns: 1,
    },
    {
      id: "deploy_spare_transformers",
      label: "Release strategic spare transformers",
      description:
        "Draw down national reserves to swap damaged units quickly and keep core corridors live.",
      effects: [
        fx("flat", "metric", "infrastructure", "power", 0.025, "Reserve spares speed restoration"),
        fx("flat", "metric", "infrastructure", "damage", -0.01, "Strategic reserve drawn down"),
      ],
    },
    {
      id: "leave_to_operators",
      label: "Leave triage to private grid operators",
      description: "Avoid emergency mandates and let utilities manage local outages on their own.",
      effects: [fx("flat", "approval", "government", "overall", -0.02, "Seen as slow to act")],
    },
  ],
  fund: {
    title: "Grid hardening and orbital replacement fund",
    description:
      "Governments can pool emergency capital for spare transformers and backup links. Full funding speeds recovery.",
    target: 2_500_000_000,
  },
  outcome: {
    message:
      "Crews are isolating fried transformers, but interconnected power and cloud systems remain on a knife edge.",
    effects: [
      fx("flat", "metric", "infrastructure", "power", 0.02, "Emergency grid shielding deployed"),
    ],
  },
});

const GRID_COLLAPSE = cascadeRungTemplate({
  rung: 2,
  name: "Cascading Grid and Cloud Failure",
  heroImage: HERO.cyber,
  description:
    "Weakened substations fail in sequence across major interconnects. Regional power blackouts take cloud data centers, payment rails, and automated factories offline at the same time. Over 8 turns power and transport reliability sink, industrial production drops, and households demand emergency action.",
  durationTurns: 8,
  effects: [
    fx("tick", "metric", "infrastructure", "power", -0.05, "Rolling substation failures"),
    fx(
      "tick",
      "metric",
      "infrastructure",
      "damage",
      0.03,
      "Grid and transit infrastructure strain"
    ),
    fx("tick", "metric", "economy", "gdp", -0.015, "Data centers and factories offline"),
    marginShock(-5, "Power and cloud blackout output loss", "physical"),
    fx("tick", "approval", "government", "overall", -0.025, "Anger at widespread blackouts"),
  ],
  wireStart:
    "Stage 2 of the cascade: cascading substation failures have triggered rolling blackouts and taken major cloud and payment systems offline.",
  wireEnd:
    "Emergency tie-lines are bringing core power back, but days of frozen payments and halted shipments have shaken lenders and supply chains.",
  prompt: {
    title: "Cascading grid failure response",
    description:
      "Hospitals, clearinghouses, and factories are competing for scarce megawatts. How does the government allocate power?",
  },
  options: [
    {
      id: "emergency_microgrid_rationing",
      label: "Enforce emergency microgrid rationing",
      description:
        "Prioritize hospitals, water, and core clearing systems while rotating industrial cuts. Protects the grid and cuts 2 turns, but angers voters.",
      effects: [
        fx("flat", "metric", "infrastructure", "power", 0.04, "Core grid stabilized"),
        fx("flat", "approval", "government", "overall", -0.025, "Frustration with rationing"),
      ],
      cutsTurns: 2,
    },
    {
      id: "federal_grid_backstop",
      label: "Activate federal emergency power dispatch",
      description:
        "Fund mobile generation, emergency fuel swaps, and 24-hour repair crews across regions. Expensive, but restores confidence and shortens the blackout.",
      effects: [
        fx("flat", "metric", "infrastructure", "power", 0.03, "Emergency generation dispatched"),
        fx("flat", "metric", "economy", "gdp", -0.006, "Emergency dispatch spending"),
      ],
      cutsTurns: 1,
    },
    {
      id: "utility_market_triage",
      label: "Let utilities ration by spot pricing",
      description:
        "Keep markets open and allow utilities to shed load without federal intervention.",
      effects: [
        fx(
          "flat",
          "approval",
          "government",
          "overall",
          -0.035,
          "Outrage over blackout surge bills"
        ),
      ],
    },
  ],
  fund: {
    title: "Emergency grid and cloud restoration fund",
    description:
      "Governments can pool funding for mobile substations, backup generation, and clearinghouse continuity.",
    target: 3_500_000_000,
  },
  outcome: {
    message:
      "Primary transmission lines are resynchronizing, though financial and freight bottlenecks are now rippling through the economy.",
    effects: [
      fx("flat", "metric", "infrastructure", "power", 0.025, "Interconnect relays rebuilt"),
      fx("flat", "metric", "infrastructure", "damage", -0.015, "Emergency repairs underway"),
    ],
  },
});

const CREDIT_FREEZE = cascadeRungTemplate({
  rung: 3,
  name: "Tech Credit and Supply-Chain Freeze",
  heroImage: HERO.bank,
  description:
    "Days of cloud and payment disruption trigger a run on tech lenders while automated ports and freight hubs sit backed up with stalled cargo. Credit freezes for mid-sized firms, shortages push up prices, and financial and industrial margins take heavy hits over 8 turns.",
  durationTurns: 8,
  effects: [
    fx(
      "tick",
      "metric",
      "economy",
      "investorConfidence",
      -0.04,
      "Run on tech lenders and credit freeze"
    ),
    fx(
      "tick",
      "metric",
      "economy",
      "consumerConfidence",
      -0.025,
      "Delayed payrolls and empty shelves"
    ),
    fx("tick", "metric", "economy", "inflation", 0.02, "Freight and chip supply bottlenecks"),
    marginShock(-5, "Tech credit losses and liquidity squeeze", "financial", "financial"),
    marginShock(-4, "Port and warehouse backlog", "physical"),
    fx(
      "tick",
      "approval",
      "government",
      "overall",
      -0.025,
      "Public anger over shortages and bailout talk"
    ),
  ],
  wireStart:
    "Stage 3 of the cascade: the grid blackout has spilled into a run on tech lenders and a nationwide freeze across automated ports and freight corridors.",
  wireEnd:
    "Emergency liquidity is thawing credit and clearing port backlogs, just as meteorologists warn of an extreme continental weather system forming over strained infrastructure.",
  prompt: {
    title: "Credit and freight freeze response",
    description:
      "Depositors are pulling funds from tech lenders while stalled cargo drives up prices. What does the government do?",
  },
  options: [
    {
      id: "backstop_deposits_and_freight",
      label: "Guarantee deposits and open emergency freight credit",
      description:
        "Halt the bank run immediately and underwrite port clearing. Cuts 2 turns off the freeze, at the cost of bailout backlash.",
      effects: [
        fx("flat", "metric", "economy", "investorConfidence", 0.045, "Bank run contained"),
        fx("flat", "approval", "government", "overall", -0.02, "Bailout criticism"),
      ],
      cutsTurns: 2,
    },
    {
      id: "targeted_bridge_facility",
      label: "Open a targeted bridge facility for solvent firms",
      description:
        "Resolve the worst-hit lenders in receivership while keeping payroll and freight credit moving. Cuts 1 turn.",
      effects: [
        fx("flat", "metric", "economy", "investorConfidence", 0.025, "Orderly credit resolution"),
        fx("flat", "metric", "economy", "consumerConfidence", 0.015, "Payrolls protected"),
      ],
      cutsTurns: 1,
    },
    {
      id: "let_markets_clear",
      label: "Refuse bailouts and let failing lenders fold",
      description:
        "Hold the line against moral hazard. Contagion spreads to healthy lenders and freight operators.",
      effects: [
        fx("flat", "metric", "economy", "investorConfidence", -0.03, "Credit contagion spreads"),
        fx("flat", "approval", "government", "overall", -0.025, "Small firms miss payroll"),
      ],
    },
  ],
  fund: {
    title: "Liquidity and supply-chain stabilization fund",
    description:
      "Governments can pool capital to backstop clearing banks and clear port and rail backlogs.",
    target: 4_000_000_000,
  },
  outcome: {
    message:
      "Clearinghouses are running and cargo is moving again, but national reserves are thin heading into extreme weather.",
    effects: [
      fx("flat", "metric", "economy", "investorConfidence", 0.025, "Liquidity standards tightened"),
    ],
  },
});

const CONTINENTAL_SHOCK = cascadeRungTemplate({
  rung: 4,
  name: "Continental Compound Shock",
  heroImage: HERO.fire,
  description:
    "The finale hits an already strained continent: simultaneous extreme heat domes, megafires, and severe storm cells overwhelm weakened power grids, trigger mass insurer withdrawals, and disrupt harvests and shipping. Output drops immediately, food prices climb, public safety confidence falls, and governments face a defining 10-turn endurance test.",
  durationTurns: 10,
  effects: [
    gdpLoss(0.015, "Direct physical damage across strained regions"),
    fx("tick", "metric", "economy", "gdp", -0.015, "Compound weather shutdowns"),
    fx("tick", "metric", "economy", "foodPrices", 0.02, "Harvest and cold-chain losses"),
    fx("tick", "metric", "infrastructure", "power", -0.035, "Peak weather load on weakened grids"),
    fx("tick", "metric", "publicsafety", "confidence", -0.035, "Evacuations and insurer pullback"),
    marginShock(-4, "Continental logistics and facility disruptions", "physical"),
    fx(
      "tick",
      "approval",
      "government",
      "overall",
      -0.035,
      "Public anger over compounding disasters"
    ),
  ],
  wireStart:
    "Final stage: a continental compound shock of extreme heat, megafires, and storms has struck weakened grids and insurance markets across the world.",
  wireEnd:
    "The continental shock is finally breaking. Reconstruction begins across hardened grids, ports, and communities.",
  prompt: {
    title: "Continental shock mobilization",
    description:
      "Regions are calling for national mobilization, emergency food and power shields, and insurer backstops. How do you respond?",
  },
  options: [
    {
      id: "full_continental_mobilization",
      label: "Launch full national mobilization and relief shields",
      description:
        "Deploy emergency power, shelter, food stabilization, and public reinsurance. Heavy economic cost now, protects safety, and cuts 2 turns.",
      effects: [
        fx("flat", "metric", "publicsafety", "confidence", 0.06, "Coordinated national relief"),
        fx("flat", "metric", "infrastructure", "power", 0.03, "Emergency power restored"),
        fx("flat", "metric", "economy", "gdp", -0.008, "Mobilization cost"),
      ],
      cutsTurns: 2,
    },
    {
      id: "mutual_aid_and_rationing",
      label: "Coordinate regional mutual aid and energy sharing",
      description:
        "Pool regional crews, open strategic food and fuel reserves, and share grid capacity across borders. Cuts 1 turn.",
      effects: [
        fx(
          "flat",
          "metric",
          "publicsafety",
          "confidence",
          0.035,
          "Mutual aid reaches affected towns"
        ),
        fx("flat", "metric", "economy", "foodPrices", -0.015, "Reserves cushion food spikes"),
      ],
      cutsTurns: 1,
    },
    {
      id: "regional_self_reliance",
      label: "Leave recovery to local regions and private insurers",
      description:
        "Avoid new national liabilities and let local governments manage evacuations and rebuilding.",
      effects: [
        fx(
          "flat",
          "approval",
          "government",
          "overall",
          -0.04,
          "Seen as abandoning hard-hit regions"
        ),
      ],
    },
  ],
  fund: {
    title: "Continental resilience and reconstruction fund",
    description:
      "Governments can pool major reconstruction funding for underground grids, firebreaks, and public backstops. Full funding speeds recovery.",
    target: 5_000_000_000,
  },
  outcome: {
    message:
      "The cascade has run its course. Hardened grids, redundant communications, and continental disaster pacts emerge from the wreckage.",
    effects: [
      fx("flat", "metric", "infrastructure", "power", 0.04, "Hardened grid reconstruction"),
      fx("flat", "metric", "publicsafety", "confidence", 0.04, "National resilience pact enacted"),
      fx("flat", "metric", "economy", "unemployment", -0.015, "Reconstruction hiring wave"),
    ],
  },
});

export const TECH_GRID_CASCADE_TEMPLATES: Record<string, CrisisTemplate> = {
  tech_grid_cascade_solar_surge: SOLAR_SURGE,
  tech_grid_cascade_grid_collapse: GRID_COLLAPSE,
  tech_grid_cascade_credit_freeze: CREDIT_FREEZE,
  tech_grid_cascade_continental_shock: CONTINENTAL_SHOCK,
};
