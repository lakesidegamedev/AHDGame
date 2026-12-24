import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { fx } from "./templateHelpers";

export const DISASTER_INTERACTIONS_PART_2: Record<
  string,
  NonNullable<CrisisTemplate["interactionDefinition"]>
> = {
  dust_storm: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Regional dust storm & soil erosion",
        description:
          "A towering wall of topsoil has turned midday into twilight across arid counties. Highways are closed due to zero visibility, solar arrays are coated in grit, and clinics are seeing a wave of respiratory emergencies.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "health_and_clearing",
            label: "Issue Respiratory Relief & Solar/Road Clearing",
            description:
              "Distribute air filters to clinics and schools, halt highway freight safely, and fund rapid dust-clearing crews. Costs 0.25% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.0025,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "environment",
                "airQuality",
                0.03,
                "Filtration and clearing ease exposure"
              ),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.025,
                "Public health response praised"
              ),
            ],
          },
          {
            optionId: "farm_stabilization",
            label: "Emergency Soil-Stabilization & Water Grants",
            description:
              "Fund emergency cover-cropping and irrigation misting to keep remaining topsoil from blowing away. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "economy", "foodPrices", -0.015, "Crops partially shielded"),
              fx("flat", "approval", "workers", "overall", 0.02, "Agricultural workers supported"),
            ],
          },
          {
            optionId: "shelter_advisory",
            label: "Issue Indoor Shelter Advisories",
            description:
              "Advise residents to stay indoors and wait for winds to die down without extra spending.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Residents frustrated by minimal aid"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Shelterbelts & arid land policy",
        description:
          "Agronomists warn that over-tilled fields and drained aquifers are turning seasonal windstorms into recurring dust-bowl events.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "shelterbelt_program",
            label: "Fund Windbreaks & No-Till Agriculture",
            description:
              "Pay farmers to plant tree shelterbelts and adopt soil-retaining tillage practices. Costs 0.25% of GDP.",
            treasuryCostPctGdp: 0.0025,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "environment", "airQuality", 0.03, "Long-term erosion curbed"),
              fx(
                "flat",
                "approval",
                "reformers",
                "overall",
                0.025,
                "Conservation groups back plan"
              ),
            ],
          },
          {
            optionId: "solar_wash_network",
            label: "Upgrade Grid Filtration & Solar Cleaning",
            description:
              "Invest in automated dry-cleaning rigs for solar farms and sealed substation filters. Costs 0.15% of GDP.",
            treasuryCostPctGdp: 0.0015,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "power",
                0.03,
                "Solar output recovers quickly"
              ),
            ],
          },
          {
            optionId: "status_quo_farming",
            label: "Keep Current Land-Use Rules",
            description: "Avoid farm mandates and let private operators manage soil conservation.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "business", "overall", 0.015, "Agribusiness avoids new rules"),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Skies clearing",
        description: "Winds have dropped and visibility is returning across the dry belt.",
        outcomeMessage:
          "Interstate highways have reopened, solar arrays have been cleared of fine grit, and respiratory admissions are tapering off.",
        outcomeEffects: [
          fx("flat", "metric", "environment", "airQuality", 0.03, "Dust settles"),
          fx("flat", "metric", "infrastructure", "damage", -0.02, "Roads and canals cleared"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  hailstorm: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Catastrophic hailstorm damage",
        description:
          "Golf-ball-sized hail has shredded orchards, shattered tens of thousands of vehicle windshields and roofs, and smashed commercial greenhouses and solar panels across the valley.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "crop_and_roof_relief",
            label: "Activate Emergency Crop & Roofing Relief",
            description:
              "Release emergency agricultural insurance advances and subsidize tarping and glass-repair supplies. Costs 0.3% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "economy", "foodPrices", -0.02, "Produce price spike cushioned"),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.025,
                "Fast relief for growers and homeowners"
              ),
            ],
          },
          {
            optionId: "solar_repair_bridge",
            label: "Fast-Track Solar & Greenhouse Replacement",
            description:
              "Offer zero-interest bridge loans to commercial growers and solar operators to replace shattered arrays. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "renewableShare",
                0.02,
                "Clean energy arrays restored"
              ),
              fx("flat", "approval", "business", "overall", 0.025, "Operators avoid insolvency"),
            ],
          },
          {
            optionId: "private_claims",
            label: "Rely on Private Insurance Claims",
            description:
              "Let private insurers and regional banks absorb the storm claims without federal outlays.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Underinsured families struggle"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Impact-resistant standards & insurance",
        description:
          "Insurers are raising regional deductibles sharply after back-to-back severe hail seasons.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "hail_resistant_rebates",
            label: "Subsidize Impact-Resistant Roofing & Netting",
            description:
              "Co-fund hail-rated shingles and orchard hail-netting to bring insurance premiums back down. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "housing",
                0.02,
                "Protected roofs hold property value"
              ),
              fx("flat", "metric", "economic", "costOfLiving", -0.015, "Premium spikes eased"),
            ],
          },
          {
            optionId: "price_gouging_crackdown",
            label: "Enforce Anti-Gouging Rules on Contractors",
            description:
              "Cap emergency roofing and glazing markups and prosecute unlicensed storm-chaser fraud.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.02,
                "Homeowners protected from scams"
              ),
            ],
          },
          {
            optionId: "no_mandates",
            label: "Allow Market Pricing for Repairs",
            description: "Let high repair rates attract out-of-state contractors quickly.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "economy", "unemployment", -0.005, "Repair crews flood in"),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Repair backlog clearing",
        description:
          "Temporary repairs are in place and regional supply of building materials has caught up.",
        outcomeMessage:
          "Orchards have salvaged surviving harvests, shattered roofs have been sealed, and auto and solar repair queues are clearing across the region.",
        outcomeEffects: [
          fx("flat", "metric", "economic", "costOfLiving", -0.015, "Produce prices ease"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.015, "Households recover"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  avalanche: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Mountain corridor avalanche",
        description:
          "Heavy snowpack slides have buried key alpine passes, isolated mountain towns, and cut regional rail and tourism links. Mountain rescue teams warn of unstable secondary slopes.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "alpine_rescue",
            label: "Deploy Helicopter Rescue & Heavy Snow-Clearing",
            description:
              "Airlift stranded travelers, trigger controlled snowpack releases, and run 24-hour rotary plows. Costs 0.25% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.0025,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.04,
                "Stranded towns reached swiftly"
              ),
              fx("flat", "approval", "government", "overall", 0.025, "Rescue operations acclaimed"),
            ],
          },
          {
            optionId: "rail_tunnel_priority",
            label: "Focus on Clearing Freight Rail & Pass Tunnels",
            description:
              "Concentrate engineers on reopening commercial pass arteries first. Costs 0.15% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.0015,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "business", "overall", 0.02, "Regional freight restored"),
            ],
          },
          {
            optionId: "local_rescue",
            label: "Support Local Mountain Patrols",
            description:
              "Let regional highway crews and ski patrols manage clearance within existing budgets.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Remote villages feel neglected"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Snow-sheds & alpine tourism support",
        description:
          "Mountain hospitality businesses lost peak winter bookings while highway engineers push for reinforced concrete snow-sheds over the worst avalanche chutes.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "build_snowsheds",
            label: "Construct Permanent Avalanche Galleries",
            description:
              "Fund reinforced concrete snow-sheds and automated radar triggers along the pass. Costs 0.3% of GDP.",
            treasuryCostPctGdp: 0.003,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.04,
                "All-weather pass protection"
              ),
              fx(
                "flat",
                "metric",
                "economy",
                "unemployment",
                -0.006,
                "Construction jobs in mountain towns"
              ),
            ],
          },
          {
            optionId: "tourism_relief",
            label: "Extend Seasonal Wage Support for Mountain Workers",
            description:
              "Cover furloughed hospitality staff until passes and resorts reopen. Costs 0.15% of GDP.",
            treasuryCostPctGdp: 0.0015,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "workers", "overall", 0.03, "Seasonal workers shielded"),
              fx("flat", "metric", "economy", "unemployment", -0.008, "Layoffs prevented"),
            ],
          },
          {
            optionId: "advisory_markers",
            label: "Tighten Seasonal Closure Rules Only",
            description:
              "Close passes earlier during heavy snowstorms without major capital construction.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "publicsafety", "confidence", 0.02, "Stricter pass safety"),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Mountain passes reopened",
        description: "Controlled blasts have stabilized the ridges and traffic is moving again.",
        outcomeMessage:
          "Rotary plows have cleared the buried highway galleries, supply trucks have reached isolated alpine communities, and winter transport is back on schedule.",
        outcomeEffects: [
          fx("flat", "metric", "economy", "unemployment", -0.008, "Tourism and freight resume"),
          fx("flat", "metric", "infrastructure", "damage", -0.025, "Passes certified safe"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  king_tide_flooding: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Sunny-day tidal inundation",
        description:
          "Unusually high king tides have pushed saltwater up through storm drains across low-lying coastal avenues. Underground electrical vaults are shorting out, commuter tunnels are flooded, and brackish water is corroding municipal pipes.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "mobile_pumps",
            label: "Deploy High-Volume Coastal Pumps & Backflow Valves",
            description:
              "Install emergency check-valves on outfalls and run mobile pump batteries through the tidal cycle. Costs 0.2% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.03,
                "Saltwater intrusion contained"
              ),
              fx(
                "flat",
                "approval",
                "urbanCommunities",
                "overall",
                0.025,
                "Coastal commutes kept open"
              ),
            ],
          },
          {
            optionId: "transit_reroute",
            label: "Elevate Transit & Protect Power Vaults",
            description:
              "Prioritize waterproofing subway entrances and electrical switchgear while closing waterfront roads. Costs 0.15% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.0015,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "infrastructure", "power", 0.03, "Underground vaults protected"),
            ],
          },
          {
            optionId: "tidal_warnings",
            label: "Issue Tidal Road Closures Only",
            description:
              "Post flood advisories during high tide and let municipalities clean up salt residue.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Coastal residents demand real fixes"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Seawalls vs coastal retreat",
        description:
          "Tidal gauges confirm that king-tide flooding is becoming a monthly reality. Waterfront developers want taxpayer-funded seawalls; fiscal hawks warn the costs will compound forever.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "seawall_program",
            label: "Build Raised Seawalls & Tidal Gates",
            description:
              "Invest in engineered floodgates and elevated coastal promenades to defend high-value districts. Costs 0.35% of GDP.",
            treasuryCostPctGdp: 0.0035,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "housing",
                0.025,
                "Waterfront property values stabilized"
              ),
              fx("flat", "metric", "infrastructure", "damage", -0.04, "Permanent tidal defenses"),
            ],
          },
          {
            optionId: "living_shorelines",
            label: "Restore Marshes & Tighten Coastal Zoning",
            description:
              "Rebuild natural oyster reefs and salt marshes while restricting new construction in low-lying zones. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "reformers",
                "overall",
                0.03,
                "Nature-based resilience praised"
              ),
              fx("flat", "approval", "business", "overall", -0.02, "Developers oppose zoning caps"),
            ],
          },
          {
            optionId: "local_levy",
            label: "Let Coastal Cities Fund Their Own Defenses",
            description:
              "Keep national taxpayers off the hook and let waterfront districts raise local assessment bonds.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "housing",
                -0.015,
                "Higher local levies weigh on values"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Tidal surge subsiding",
        description: "Water levels have receded and municipal crews are flushing salt from drains.",
        outcomeMessage:
          "Coastal avenues have dried out, backflow valves have been fitted on the worst outfalls, and utility crews have inspected corroded underground vaults.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "damage", -0.02, "Drainage systems flushed"),
          fx("flat", "metric", "economy", "housing", 0.01, "Coastal confidence steadies"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  landslide: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Hillside collapse & severed lifelines",
        description:
          "Saturated slopes have given way, burying a major valley highway, snapping regional water mains, and threatening hillside homes. Geologists warn the scarp is still creeping.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "emergency_excavation",
            label: "Mobilize Heavy Earthmovers & Slope Stabilization",
            description:
              "Deploy federal engineering crews around the clock to clear the highway, bypass water mains, and anchor unstable rock. Costs 0.3% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "infrastructure", "damage", -0.04, "Lifelines rapidly bypassed"),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.025,
                "Swift rescue and road clearing"
              ),
            ],
          },
          {
            optionId: "precautionary_evacuation",
            label: "Evacuate Adjacent Ridges First",
            description:
              "Prioritize evacuating threatened neighborhoods and housing displaced families before heavy excavation begins. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "publicsafety", "confidence", 0.04, "Zero secondary casualties"),
            ],
          },
          {
            optionId: "regional_crews",
            label: "Rely on County Road Crews",
            description:
              "Let local public-works teams clear the slide over time without federal emergency funds.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "workers",
                "overall",
                -0.025,
                "Isolated commuters lose shifts"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Slope zoning & retaining walls",
        description:
          "Investigators link the collapse to hillside clear-cutting and unlined drainage ditches above the highway.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "retaining_and_reforest",
            label: "Build Terraced Retaining Walls & Replant Slopes",
            description:
              "Install deep rock-anchors, engineered drainage, and root-stabilizing native forest cover. Costs 0.25% of GDP.",
            treasuryCostPctGdp: 0.0025,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.04,
                "Permanent slope stabilization"
              ),
              fx("flat", "metric", "economy", "unemployment", -0.006, "Stabilization crews hired"),
            ],
          },
          {
            optionId: "ban_steep_logging",
            label: "Enforce Steep-Slope Logging & Building Bans",
            description: "Halt hillside development and clear-cutting on high-risk grades.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "reformers", "overall", 0.03, "Environmental groups back ban"),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.025,
                "Timber and land developers object"
              ),
            ],
          },
          {
            optionId: "reroute_road",
            label: "Realign Highway Away From Scarp",
            description:
              "Shift the roadbed across the valley floor to avoid future slides. Costs 0.3% of GDP.",
            treasuryCostPctGdp: 0.003,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.02,
                "Reliable freight route secured"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Valley corridor restored",
        description:
          "Geologists have cleared the slope and traffic is flowing through the corridor.",
        outcomeMessage:
          "Earthmovers have cleared the buried highway, temporary water lines have been replaced with anchored mains, and slope sensors show the hillside has stabilized.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Corridor reopened"),
          fx("flat", "metric", "economy", "unemployment", -0.006, "Local businesses reopen"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  forest_pest_outbreak: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Bark beetle & timber infestation",
        description:
          "Warm winters have triggered an explosive forest pest outbreak across millions of hectares of timberland. Sawmills face a glut of salvage logs followed by a decade-long timber shortage, and dead standing trees are turning the region into a tinderbox.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "salvage_and_firebreaks",
            label: "Launch Emergency Salvage Logging & Containment Lines",
            description:
              "Cut wide containment corridors around infested stands, salvage usable timber, and clear dead fuel before fire season. Costs 0.25% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.0025,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "workers", "overall", 0.03, "Forestry crews kept employed"),
              fx("flat", "metric", "economy", "gdp", 0.005, "Salvage timber softens output hit"),
            ],
          },
          {
            optionId: "biological_containment",
            label: "Deploy Targeted Pheromone & Biological Controls",
            description:
              "Use targeted trapping and prescribed burns to break the pest cycle without clear-cutting healthy stands. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "environment", "airQuality", 0.025, "Canopy preserved"),
              fx(
                "flat",
                "approval",
                "reformers",
                "overall",
                0.03,
                "Ecologists back targeted response"
              ),
            ],
          },
          {
            optionId: "natural_cycle",
            label: "Let the Outbreak Burn Itself Out",
            description:
              "Avoid costly intervention and allow forests to regenerate naturally over time.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.03,
                "Timber mills face severe losses"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Reforestation & mill transition",
        description:
          "Forestry scientists urge replanting mixed, pest-resistant tree species rather than single-species timber monocultures.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "mixed_reforestation",
            label: "Fund Mixed-Species Reforestation Program",
            description:
              "Finance nursery stock and planting crews to rebuild resilient, multi-species watersheds. Costs 0.25% of GDP.",
            treasuryCostPctGdp: 0.0025,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "environment",
                "airQuality",
                0.03,
                "Watershed recovery launched"
              ),
              fx("flat", "metric", "economy", "unemployment", -0.006, "Reforestation jobs created"),
            ],
          },
          {
            optionId: "mill_retooling",
            label: "Subsidize Engineered-Wood Mill Retooling",
            description:
              "Help regional mills convert to smaller-diameter and composite timber products. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "business", "overall", 0.025, "Mills adapt to new stock"),
              fx("flat", "approval", "workers", "overall", 0.02, "Mill towns avoid closures"),
            ],
          },
          {
            optionId: "private_forestry",
            label: "Leave Replanting to Timber Companies",
            description:
              "Keep federal forestry budgets unchanged and rely on existing lease obligations.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.015,
                "Slow replanting draws criticism"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Infestation contained",
        description: "Containment buffers are holding and replanting crews are active.",
        outcomeMessage:
          "Forestry teams have halted the pest front along the containment lines, dead fuel has been cleared near towns, and nursery seedlings are going into the ground.",
        outcomeEffects: [
          fx("flat", "metric", "environment", "airQuality", 0.025, "Forest health stabilizing"),
          fx("flat", "metric", "economy", "gdp", 0.004, "Timber supply chain adapts"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },
};
