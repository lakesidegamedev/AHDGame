import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { fx } from "./templateHelpers";

/**
 * Rich two-stage interactive decision trees for the 13 regional disaster
 * templates (`tornado`, `flood`, `volcanic_eruption`, `winter_storm`,
 * `bridge_collapse`, `port_closure`, `industrial_accident`, `dust_storm`,
 * `hailstorm`, `avalanche`, `king_tide_flooding`, `landslide`,
 * `forest_pest_outbreak`).
 *
 * Kept in its own module so `templates.ts` stays concise while giving every
 * regional disaster real agency, multi-stage tradeoffs, and a vivid outcome.
 */
export const DISASTER_INTERACTIONS: Record<
  string,
  NonNullable<CrisisTemplate["interactionDefinition"]>
> = {
  tornado: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Tornado emergency mobilization",
        description:
          "Multiple supercell funnels have torn through residential towns, substations, and grain silos. Local shelters are overflowing and county dispatchers are calling for federal rescue teams before nightfall.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "federal_surge",
            label: "Deploy National Guard & Federal Relief",
            description:
              "Mobilize search-and-rescue brigades, mobile hospitals, and emergency shelter grants. Costs 0.4% of GDP and cuts recovery duration by 2 turns.",
            treasuryCostPctGdp: 0.004,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "government", "overall", 0.03, "Rapid disaster relief"),
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.04,
                "Rescue operations reassure residents"
              ),
            ],
          },
          {
            optionId: "utility_priority",
            label: "Prioritize Power Grid & Logistics Corridors",
            description:
              "Focus federal crews on restoring transmission lines, rail spurs, and regional warehouses first so businesses can reopen. Costs 0.25% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.0025,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "infrastructure", "power", 0.04, "Rapid grid restoration"),
              fx("flat", "approval", "business", "overall", 0.03, "Commercial corridor recovery"),
              fx("flat", "approval", "workers", "overall", -0.02, "Residential delays draw anger"),
            ],
          },
          {
            optionId: "local_lead",
            label: "Coordinate Through State & County Agencies",
            description:
              "Keep federal spending minimal and let regional authorities manage shelters and debris clearance with existing reserves.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.03,
                "Slow federal presence criticized"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Rebuilding codes & storm shelters",
        description:
          "With debris being cleared, insurers and town councils are clashing over whether to mandate hardened storm rooms and underground power lines before issuing rebuilding permits.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "hardened_rebuild",
            label: "Mandate Storm-Hardened Building Codes",
            description:
              "Co-fund reinforced shelters and buried distribution lines across the corridor. Costs 0.3% of GDP, slows initial permits, but strengthens long-term resilience.",
            treasuryCostPctGdp: 0.003,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.04,
                "Hardened infrastructure rebuild"
              ),
              fx(
                "flat",
                "metric",
                "economy",
                "housing",
                0.02,
                "Storm-rated construction supports values"
              ),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.02,
                "Builders protest stricter codes"
              ),
            ],
          },
          {
            optionId: "fast_permits",
            label: "Fast-Track Reconstruction Permits",
            description:
              "Waive zoning reviews and back emergency home-repair loans so families and shops rebuild as quickly as possible. Cuts duration by 1 turn.",
            durationReductionTurns: 1,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "consumerConfidence",
                0.02,
                "Fast return to normalcy"
              ),
              fx("flat", "metric", "economy", "unemployment", -0.006, "Construction hiring surge"),
            ],
          },
          {
            optionId: "insurance_pool",
            label: "Backstop Regional Property Insurers",
            description:
              "Guarantee catastrophic reinsurance claims so private carriers do not pull coverage from storm-belt counties. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.025,
                "Insurance market stabilized"
              ),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                0.02,
                "Lenders welcome reinsurance backstop"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Storm corridor stabilizing",
        description: "Emergency operations are winding down across the tornado belt.",
        outcomeMessage:
          "Debris-clearing crews have reopened regional highways and temporary housing is in place for displaced families. Reconstruction contracts are moving into full swing across the hardest-hit counties.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Regional cleanup completed"),
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.015,
            "Communities begin rebuilding"
          ),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  flood: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "River basin flood emergency",
        description:
          "Swollen rivers have overtopped levees across lowland parishes. Water treatment plants are threatened, rail bridges are submerged, and mayors are demanding immediate pumping equipment and evacuation orders.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "levee_breach_plan",
            label: "Controlled Spillway Diversion",
            description:
              "Open agricultural floodways to spare dense urban centers and power stations. Protects cities and cuts duration by 2 turns, but infuriates rural landowners. Costs 0.3% of GDP in farm compensation.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "urbanCommunities",
                "overall",
                0.04,
                "Cities spared catastrophic flooding"
              ),
              fx("flat", "metric", "infrastructure", "power", 0.03, "Substations stay dry"),
              fx(
                "flat",
                "metric",
                "economy",
                "foodPrices",
                0.015,
                "Flooded farmland tightens food supply"
              ),
            ],
          },
          {
            optionId: "mass_evacuation",
            label: "Full Federal Evacuation & Flood Relief",
            description:
              "Evacuate all threatened districts, deploy amphibious engineering units, and guarantee household disaster grants. Costs 0.5% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.005,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.03,
                "Visible federal rescue effort"
              ),
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.04,
                "Orderly evacuations save lives"
              ),
            ],
          },
          {
            optionId: "hold_levees",
            label: "Sandbag & Hold Existing Defenses",
            description:
              "Avoid deliberate diversions and deploy volunteers and troops to reinforce every levee simultaneously without extra federal borrowing.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                0.02,
                "Overtopped levees strain roads and sewers"
              ),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Critics call response reactive"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Floodplain buyouts & drainage overhaul",
        description:
          "As floodwaters recede, engineers warn that decades-old levees and culverted creeks cannot handle another 100-year storm. Homeowners want immediate repair money; hydrologists want permanent wetland buffers.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "levee_modernization",
            label: "Fund Levee & Pumping Modernization",
            description:
              "Launch a regional flood-defense capital program with high-capacity pumps and raised floodwalls. Costs 0.4% of GDP.",
            treasuryCostPctGdp: 0.004,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "infrastructure", "damage", -0.05, "Modernized flood defenses"),
              fx("flat", "metric", "economy", "unemployment", -0.008, "Civil engineering jobs"),
            ],
          },
          {
            optionId: "managed_buyouts",
            label: "Voluntary Floodplain Buyouts",
            description:
              "Offer fair-value buyouts for repeatedly flooded parcels and convert them into absorption parks. Costs 0.25% of GDP.",
            treasuryCostPctGdp: 0.0025,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "housing",
                -0.02,
                "Zoned retreat lowers floodplain parcels"
              ),
              fx(
                "flat",
                "approval",
                "reformers",
                "overall",
                0.03,
                "Planners praise climate adaptation"
              ),
            ],
          },
          {
            optionId: "emergency_loans",
            label: "Low-Interest Repair Loans Only",
            description:
              "Provide subsidized credit to flooded homes and shops without changing land-use rules.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "consumerConfidence",
                0.015,
                "Households begin repairs"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Floodwaters receding",
        description: "The river crest has passed and cleanup crews are restoring utilities.",
        outcomeMessage:
          "Pumping stations have drained the flooded districts, rail embankments are reopening, and municipal water systems are returning to normal service.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Flood cleanup restores transit"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.015, "Local commerce resumes"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  volcanic_eruption: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Ash plume & exclusion zone",
        description:
          "A violent eruption has blanketed downwind towns in abrasive volcanic ash, grounded regional aviation, and clogged turbines and water intakes. Volcanologists warn of pyroclastic surges and secondary lahars.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "wide_exclusion",
            label: "Enforce Wide Evacuation & Ground Airspace",
            description:
              "Clear a 50-kilometer hazard zone, distribute respirators, and fund emergency rail shuttles while regional airports stay closed. Costs 0.4% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.004,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.05,
                "Decisive hazard containment"
              ),
              fx("flat", "approval", "government", "overall", 0.025, "Public safety prioritized"),
            ],
          },
          {
            optionId: "corridor_protection",
            label: "Defend Air & Power Infrastructure",
            description:
              "Deploy heavy wash-down fleets to runways, substations, and water filtration plants to keep supply lines open. Costs 0.3% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "infrastructure", "power", 0.04, "Turbines shielded from ash"),
              fx("flat", "approval", "business", "overall", 0.03, "Cargo corridors reopen faster"),
            ],
          },
          {
            optionId: "advisory_only",
            label: "Issue Health Advisories Only",
            description:
              "Avoid mandatory closures and let airlines, utilities, and municipalities manage ash cleanup on their own.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.03,
                "Ash health risks spark outcry"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Ash remediation & agricultural relief",
        description:
          "Heavy volcanic ash has smothered pastures and roofs across the region. Farmers face livestock losses while municipal crews need landfill capacity and filter replacements.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "cleanup_corps",
            label: "Fund Regional Ash Cleanup & Farm Relief",
            description:
              "Finance municipal street-sweeping fleets, roof-collapse repairs, and emergency feed shipments for farms. Costs 0.3% of GDP.",
            treasuryCostPctGdp: 0.003,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "environment", "airQuality", 0.04, "Ash remediation clears air"),
              fx(
                "flat",
                "metric",
                "economy",
                "foodPrices",
                -0.015,
                "Farm relief steadies food costs"
              ),
            ],
          },
          {
            optionId: "monitoring_upgrade",
            label: "Invest in Seismic & Aviation Warning Network",
            description:
              "Install modern Doppler ash radar and automated lahar sensors across the volcanic arc. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.02,
                "Airspace safety restored"
              ),
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.03,
                "Early-warning network reassures residents"
              ),
            ],
          },
          {
            optionId: "private_recovery",
            label: "Leave Cleanup to Local Authorities",
            description:
              "Preserve treasury funds and allow regional councils and insurers to settle ash damage claims.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "workers",
                "overall",
                -0.02,
                "Slow cleanup frustrates commuters"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Eruption subsiding",
        description: "The ash plume is dissipating and regional transport is resuming.",
        outcomeMessage:
          "Aviation corridors have reopened, filtration plants have cleared volcanic sediment, and displaced residents are returning under continuous seismic monitoring.",
        outcomeEffects: [
          fx("flat", "metric", "environment", "airQuality", 0.03, "Particulate levels fall"),
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Transport links cleared"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  winter_storm: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Arctic blizzard & heating crisis",
        description:
          "Ice-laden power lines have snapped across the region as temperatures plunge far below freezing. Heating demand is spiking toward peak capacity, highways are impassable, and hospitals are switching to backup diesel.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "heating_emergency",
            label: "Open Warming Centers & Emergency Fuel Airlift",
            description:
              "Release emergency heating-fuel reserves, subsidize winter utility bills, and deploy snow-clearing convoys. Costs 0.35% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.0035,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "government", "overall", 0.03, "Households kept warm"),
              fx(
                "flat",
                "metric",
                "infrastructure",
                "power",
                0.04,
                "Emergency fuel keeps generators running"
              ),
            ],
          },
          {
            optionId: "industrial_curtailment",
            label: "Curtail Heavy Industry to Protect Home Heating",
            description:
              "Order factories and data centers onto interruptible tariffs so residential gas and power networks do not collapse. Cuts duration by 1 turn.",
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "infrastructure", "power", 0.05, "Grid frequency stabilized"),
              fx("flat", "approval", "workers", "overall", 0.02, "Families spared blackouts"),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.03,
                "Manufacturers angry at forced shutdowns"
              ),
            ],
          },
          {
            optionId: "market_dispatch",
            label: "Let Utilities Manage Rolling Outages",
            description:
              "Avoid federal intervention and allow grid operators to rotate blackouts until ice melts.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.04,
                "Outrage over freezing blackouts"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Winterization & utility accountability",
        description:
          "After days of freezing outages, citizens are demanding to know why gas wellheads, wind turbines, and substations failed in predictable cold weather.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "mandate_winterization",
            label: "Mandate Binding Grid Winterization",
            description:
              "Require utilities to insulate plants and expand reserve storage, backed by matching federal grants. Costs 0.25% of GDP.",
            treasuryCostPctGdp: 0.0025,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "infrastructure", "power", 0.04, "Winterized generation assets"),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.02,
                "Voters welcome tough standards"
              ),
            ],
          },
          {
            optionId: "bill_relief",
            label: "Cap Surge Utility Bills",
            description:
              "Block spot-price spikes from hitting household bills and spread utility losses over five years.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economic",
                "costOfLiving",
                -0.02,
                "Household winter bills capped"
              ),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.02,
                "Utilities absorb financing lag"
              ),
            ],
          },
          {
            optionId: "voluntary_review",
            label: "Publish Voluntary Reliability Guidelines",
            description:
              "Issue engineering recommendations without imposing new capital mandates on utilities.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                0.02,
                "Utilities avoid compliance costs"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Thaw and grid recovery",
        description: "Temperatures are rising and line crews have restored regional power.",
        outcomeMessage:
          "Highways have been plowed, distribution lines are re-energized, and heating supplies have returned to seasonal norms across the region.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "power", 0.03, "Power lines restored"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.015, "Normal commute resumes"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  bridge_collapse: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Arterial bridge collapse",
        description:
          "A major highway and freight span has buckled into the river during morning traffic. Thousands of commuters and regional freight trucks are stranded, detours add two hours to every shipment, and engineers are inspecting sister spans.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "emergency_pontoon",
            label: "Install Military Bailey Bridge & Emergency Ferries",
            description:
              "Deploy army engineers to erect temporary spans and subsidize emergency barge ferries for freight. Costs 0.3% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.04,
                "Temporary crossing restores freight"
              ),
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                0.03,
                "Decisive engineering response"
              ),
            ],
          },
          {
            optionId: "rail_reroute",
            label: "Reroute Freight Onto Regional Rail",
            description:
              "Subsidize emergency rail-transfer terminals and extend port-to-rail operating hours while clearing the wreckage. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "business", "overall", 0.02, "Supply chains keep moving"),
              fx("flat", "metric", "economy", "gdp", 0.004, "Freight bottleneck eased"),
            ],
          },
          {
            optionId: "detour_only",
            label: "Rely on Secondary Highway Detours",
            description:
              "Direct traffic onto existing rural roads while standard procurement runs for a permanent replacement.",
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "workers", "overall", -0.03, "Commuters stuck in gridlock"),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Bridge inspection audit & replacement contract",
        description:
          "Preliminary findings point to deferred structural maintenance and corroded suspension cables. Public anger is rising over aging infrastructure across the entire state.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "national_bridge_audit",
            label: "Launch Emergency Bridge Audit & Fast-Track Rebuild",
            description:
              "Inspect every aging span in the region and award a 24/7 design-build replacement contract. Costs 0.4% of GDP.",
            treasuryCostPctGdp: 0.004,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "infrastructure",
                "damage",
                -0.05,
                "Systemic structural repairs"
              ),
              fx(
                "flat",
                "metric",
                "publicsafety",
                "confidence",
                0.04,
                "Public trust in transit restored"
              ),
            ],
          },
          {
            optionId: "public_private_toll",
            label: "Public-Private Toll Replacement",
            description:
              "Partner with private consortiums to finance the new bridge via long-term tolling, saving treasury cash.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.02,
                "Private capital mobilized"
              ),
              fx("flat", "approval", "workers", "overall", -0.025, "Commuters resent new tolls"),
            ],
          },
          {
            optionId: "standard_tender",
            label: "Standard Competitive Bidding",
            description: "Follow ordinary multi-year procurement to minimize contract overruns.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Slow rebuild draws frustration"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Crossing reopened",
        description: "Interim crossings are carrying traffic and replacement pilings are underway.",
        outcomeMessage:
          "Debris has been cleared from the shipping channel, emergency transit links are carrying daily freight, and engineers have certified surrounding spans.",
        outcomeEffects: [
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Regional transit stabilized"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.015, "Commute times normalize"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  port_closure: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Maritime terminal shutdown",
        description:
          "A major container port has ground to a halt. Dozens of vessels are riding at anchor offshore, perishable exports are spoiling in reefer yards, and factories inland warn they have less than a week of imported components left.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "emergency_diversion",
            label: "Subsidize Diversion to Neighboring Ports & Rail",
            description:
              "Waive cabotage bottlenecks, run 24-hour customs clearance at secondary harbors, and subsidize rail transfers. Costs 0.3% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.003,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "exports",
                0.02,
                "Export backlog cleared via alternate ports"
              ),
              fx("flat", "approval", "business", "overall", 0.03, "Importers keep shelves stocked"),
            ],
          },
          {
            optionId: "federal_mediation",
            label: "Impose 24/7 Emergency Operations & Federal Mediation",
            description:
              "Bring port operators, haulers, and dockworkers into round-the-clock federal talks while funding overtime clearance. Costs 0.2% of GDP and cuts duration by 1 turn.",
            treasuryCostPctGdp: 0.002,
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "workers",
                "overall",
                0.025,
                "Balanced mediation respects dockworkers"
              ),
              fx("flat", "metric", "economy", "inflation", -0.005, "Freight surcharges contained"),
            ],
          },
          {
            optionId: "wait_clearance",
            label: "Let Port Authority Clear Backlog Normally",
            description:
              "Avoid federal subsidies and allow shipping lines to reroute on commercial terms.",
            nextNodeId: "recovery",
            effects: [fx("flat", "metric", "economy", "exports", -0.015, "Export orders delayed")],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Port modernization & resilience pact",
        description:
          "Shipping alliances are threatening to shift permanent routes unless the harbor upgrades crane capacity, dredging, and customs automation.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "modernize_terminals",
            label: "Co-Fund Crane & Intermodal Rail Upgrades",
            description:
              "Invest in deeper berths, electric cranes, and direct dock-to-rail spurs with workforce transition guarantees. Costs 0.35% of GDP.",
            treasuryCostPctGdp: 0.0035,
            nextNodeId: "terminal",
            effects: [
              fx("flat", "metric", "infrastructure", "damage", -0.04, "Port throughput expanded"),
              fx("flat", "metric", "economy", "exports", 0.02, "Trade competitiveness rises"),
            ],
          },
          {
            optionId: "strategic_buffer",
            label: "Require Critical-Goods Buffer Inventories",
            description:
              "Mandate 30-day domestic buffers for medicines and key industrial inputs without new public port spending.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.015,
                "Supply-chain resilience improves"
              ),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.02,
                "Firms carry higher inventory costs"
              ),
            ],
          },
          {
            optionId: "deregulate_trucking",
            label: "Ease Port-Gate & Haulage Rules",
            description:
              "Extend night-gate hours and relax regional freight restrictions to clear container yards faster.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "business", "overall", 0.02, "Faster drayage turnaround"),
              fx(
                "flat",
                "approval",
                "urbanCommunities",
                "overall",
                -0.02,
                "Port-side neighborhoods hit by night traffic"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Berths reopened",
        description: "Container vessels are offloading and inland freight queues are clearing.",
        outcomeMessage:
          "Crane operations have resumed across all berths, the offshore anchorage queue is shrinking, and factories are receiving delayed component shipments.",
        outcomeEffects: [
          fx("flat", "metric", "economy", "exports", 0.015, "Maritime trade resumes"),
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.015,
            "Retail restocking underway"
          ),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

  industrial_accident: {
    autoResolveOnExpiry: true,
    decisionTree: [
      {
        nodeId: "response",
        type: "choice",
        title: "Chemical & industrial plant emergency",
        description:
          "An explosion at a major chemical and processing complex has sent a toxic plume over nearby neighborhoods. Firefighters are battling secondary tank fires, air monitors are spiking, and unions are accusing management of ignoring safety warnings.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "hazmat_evacuation",
            label: "Federal Hazmat Containment & Evacuation",
            description:
              "Deploy specialized hazmat teams, evacuate downwind blocks, and fund emergency medical screening. Costs 0.35% of GDP and cuts duration by 2 turns.",
            treasuryCostPctGdp: 0.0035,
            durationReductionTurns: 2,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "metric", "environment", "airQuality", 0.04, "Rapid plume containment"),
              fx("flat", "metric", "publicsafety", "confidence", 0.04, "Residents protected"),
              fx("flat", "approval", "government", "overall", 0.03, "Swift public health action"),
            ],
          },
          {
            optionId: "plant_seizure_freeze",
            label: "Suspend All Sister Facilities Pending Safety Audit",
            description:
              "Halt operations at related regional plants until inspectors clear pressure vessels and scrubbers. Cuts duration by 1 turn but hits industrial output.",
            durationReductionTurns: 1,
            nextNodeId: "recovery",
            effects: [
              fx("flat", "approval", "workers", "overall", 0.04, "Unions back safety stand-down"),
              fx(
                "flat",
                "approval",
                "business",
                "overall",
                -0.04,
                "Manufacturers protest broad shutdown"
              ),
              fx("flat", "metric", "economy", "gdp", -0.005, "Temporary inspection halt"),
            ],
          },
          {
            optionId: "company_led_response",
            label: "Let Plant Operators Lead Containment",
            description:
              "Allow corporate fire brigades and insurers to manage the site under standard municipal oversight.",
            nextNodeId: "recovery",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.04,
                "Public outrage over hands-off stance"
              ),
              fx(
                "flat",
                "metric",
                "environment",
                "airQuality",
                -0.02,
                "Prolonged smoldering plume"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "recovery",
        type: "choice",
        title: "Liability, cleanup & safety overhaul",
        description:
          "With the fire out, soil and groundwater tests show lingering contamination. Families want compensation and criminal prosecutions; industry groups warn punitive rules could drive plants overseas.",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: null,
        options: [
          {
            optionId: "strict_liability",
            label: "Enforce Strict Liability & Tougher Safety Rules",
            description:
              "Fine the operator heavily, mandate full environmental remediation, and expand federal workplace inspections.",
            nextNodeId: "terminal",
            effects: [
              fx("flat", "approval", "workers", "overall", 0.03, "Stronger workplace protections"),
              fx(
                "flat",
                "metric",
                "environment",
                "airQuality",
                0.03,
                "Mandatory scrubber upgrades"
              ),
              fx("flat", "approval", "business", "overall", -0.03, "Compliance costs rise"),
            ],
          },
          {
            optionId: "joint_remediation",
            label: "Negotiate Joint Remediation & Compensation Fund",
            description:
              "Co-fund rapid neighborhood cleanup and medical monitoring alongside corporate settlement payments. Costs 0.2% of GDP.",
            treasuryCostPctGdp: 0.002,
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "urbanCommunities",
                "overall",
                0.03,
                "Families receive fast relief"
              ),
              fx(
                "flat",
                "metric",
                "economy",
                "investorConfidence",
                0.015,
                "Predictable settlement framework"
              ),
            ],
          },
          {
            optionId: "civil_courts",
            label: "Leave Claims to Civil Courts",
            description:
              "Avoid regulatory changes and let affected residents pursue damages through ordinary litigation.",
            nextNodeId: "terminal",
            effects: [
              fx(
                "flat",
                "approval",
                "government",
                "overall",
                -0.02,
                "Victims face years of legal delay"
              ),
            ],
          },
        ],
      },
      {
        nodeId: "terminal",
        type: "terminal",
        title: "Site contained and under remediation",
        description:
          "Air quality monitors have returned to safe levels and cleanup crews are on site.",
        outcomeMessage:
          "Hazmat crews have neutralized the damaged tanks, evacuated neighborhoods have been cleared for return, and independent inspectors are overseeing long-term soil remediation.",
        outcomeEffects: [
          fx(
            "flat",
            "metric",
            "environment",
            "airQuality",
            0.03,
            "Air quality returns to baseline"
          ),
          fx("flat", "metric", "publicsafety", "confidence", 0.025, "Community safety restored"),
        ],
        requiredRoles: ["any"],
        timeLimitMinutes: null,
      },
    ],
  },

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
