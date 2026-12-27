import type { CrisisDecisionOption } from "@/lib/db/types/crisis";
import { fx } from "@/lib/crises/templateHelpers";

export interface ModernAftermathNodeSpec {
  title: string;
  description: string;
  options: [CrisisDecisionOption, CrisisDecisionOption, CrisisDecisionOption];
}

function aftermathOpt(
  optionId: string,
  label: string,
  description: string,
  effects: CrisisDecisionOption["effects"],
  extras: { treasuryCostPctGdp?: number; durationReductionTurns?: number } = {}
): CrisisDecisionOption {
  return {
    optionId,
    label,
    description,
    nextNodeId: "terminal",
    effects,
    ...(extras.treasuryCostPctGdp !== undefined
      ? { treasuryCostPctGdp: extras.treasuryCostPctGdp }
      : {}),
    ...(extras.durationReductionTurns !== undefined
      ? { durationReductionTurns: extras.durationReductionTurns }
      : {}),
  };
}

/**
 * Bespoke Stage 2 policy and aftermath decision nodes for all 24 modern
 * 2027-2050s crisis templates, replacing the identical "$1B / $500M / Decline"
 * collective fund node with domain-specific structural tradeoffs.
 *
 * NOTE: Keep all copy free of em-dashes and en-dashes to satisfy the modern
 * template style tests, and use only allowlisted metric paths.
 */
export const MODERN_AFTERMATH_BY_NAME: Record<string, ModernAftermathNodeSpec> = {
  "Heat Dome Emergency": {
    title: "Urban cooling & grid mandate",
    description:
      "Hospitals are still stretched and mayors are demanding permanent heat standards before the next summer dome forms. Utilities warn that mandating backup batteries will raise tariffs.",
    options: [
      aftermathOpt(
        "mandate_cooling_standards",
        "Mandate Cool Roofs & Municipal Cooling Hubs",
        "Co-fund reflective roofing, shaded transit corridors, and permanent neighborhood cooling centers. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Permanent heat protections"),
          fx("flat", "metric", "infrastructure", "power", 0.025, "Lower peak cooling load"),
          fx(
            "flat",
            "approval",
            "urbanCommunities",
            "overall",
            0.03,
            "Cities welcome heat investment"
          ),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "peaker_and_storage",
        "Fast-Track Grid Batteries & Demand Response",
        "Pay factories and commercial campuses to shed load during peak afternoon hours and subsidize grid-scale batteries. Costs 0.25% of GDP.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.04, "Grid reserve margin restored"),
          fx("flat", "approval", "business", "overall", 0.02, "Industrial demand-response payouts"),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
      aftermathOpt(
        "local_heat_plans",
        "Leave Adaptation to City Councils",
        "Publish national heat-health benchmarks and let local authorities finance cooling upgrades from municipal budgets.",
        [fx("flat", "approval", "government", "overall", -0.02, "Mayors decry unfunded guidance")]
      ),
    ],
  },

  "Lethal Humid Heat Wave": {
    title: "Outdoor labor & cooling right",
    description:
      "Unions and public health directors are demanding a statutory wet-bulb work-stoppage threshold and subsidized home cooling for low-income tenants. Builders warn it will stall summer construction.",
    options: [
      aftermathOpt(
        "wetbulb_law",
        "Enact Statutory Wet-Bulb Work Protections",
        "Guarantee paid heat-stoppage hours and co-fund heat-pump retrofits for low-income apartments. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "approval", "workers", "overall", 0.045, "Outdoor workers protected"),
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Mortality risk curbed"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.025,
            "Contractors face tighter schedules"
          ),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "night_shift_compact",
        "Subsidize Shifted Night-Work & Cold Chains",
        "Reimburse agricultural and logistics firms for shifting harvests and deliveries to overnight hours. Costs 0.2% of GDP.",
        [
          fx("flat", "metric", "economy", "foodPrices", -0.02, "Night harvests save crops"),
          fx("flat", "metric", "economy", "gdp", 0.004, "Output loss partly offset"),
        ],
        { treasuryCostPctGdp: 0.002 }
      ),
      aftermathOpt(
        "employer_discretion",
        "Keep Heat Safety Voluntary",
        "Issue occupational advisories without imposing binding stoppage rules or retrofit subsidies.",
        [fx("flat", "approval", "workers", "overall", -0.03, "Unions condemn lack of safeguards")]
      ),
    ],
  },

  "Megafire Season": {
    title: "Wildfire insurance & forest management",
    description:
      "Smoke has choked regional cities for weeks and private insurers are canceling policies across the wildland-urban interface. Rural counties want aggressive fuel clearing; urban voters want smoke-proof schools and air shelters.",
    options: [
      aftermathOpt(
        "fuel_breaks_and_fleet",
        "Expand Aerial Tanker Fleet & Prescribed Burns",
        "Build a permanent federal firefighting reserve and fund wide fuel breaks around mountain towns. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Firefighting capacity doubled"),
          fx("flat", "metric", "economy", "housing", 0.02, "Wildfire-zone values stabilize"),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "buried_lines_and_zoning",
        "Force Utilities to Bury Lines & Tighten Zoning",
        "Order power companies to underground high-risk feeders and restrict new subdivisions in extreme fire corridors.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.03, "Fewer ignition shutoffs"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.03,
            "Utilities and builders absorb costs"
          ),
          fx("flat", "approval", "reformers", "overall", 0.03, "Climate planners back hard rules"),
        ]
      ),
      aftermathOpt(
        "state_fire_pool",
        "Create a Public Fire Insurer of Last Resort",
        "Step in with a state-backed catastrophe pool so homeowners can keep mortgages without forcing zoning bans. Costs 0.25% of GDP.",
        [
          fx("flat", "metric", "economy", "housing", 0.025, "Mortgages remain insurable"),
          fx("flat", "approval", "government", "overall", 0.02, "Homeowners relieved"),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
    ],
  },

  Megadrought: {
    title: "Basin water allocation compact",
    description:
      "Reservoirs are approaching dead pool. Farm lobbies, metropolitan water districts, and hydroelectric operators are locked in a bitter fight over who absorbs the next round of cuts.",
    options: [
      aftermathOpt(
        "desal_and_recycling",
        "Launch Crash Desalination & Wastewater Recycling",
        "Finance coastal desalination plants and closed-loop municipal water recycling across the basin. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "infrastructure", "damage", -0.04, "Drought-proof water supply"),
          fx("flat", "metric", "economy", "foodPrices", -0.02, "Irrigation pressure eased"),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "tier_water_quotas",
        "Impose Binding Agricultural & Urban Quotas",
        "Cut water-intensive cash crops first, pay fallowing stipends, and protect drinking water and hydro reservoirs. Costs 0.2% of GDP.",
        [
          fx("flat", "approval", "urbanCommunities", "overall", 0.03, "City taps protected"),
          fx("flat", "metric", "infrastructure", "power", 0.02, "Hydroelectric head preserved"),
          fx("flat", "approval", "base", "overall", -0.025, "Growers resent quota cuts"),
        ],
        { treasuryCostPctGdp: 0.002 }
      ),
      aftermathOpt(
        "water_rights_market",
        "Open a Tradable Basin Water Market",
        "Let cities and utilities bid for senior agricultural water rights without federal rationing.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.02,
            "Market pricing allocates water"
          ),
          fx(
            "flat",
            "metric",
            "economy",
            "foodPrices",
            0.02,
            "Higher irrigation costs lift food prices"
          ),
        ]
      ),
    ],
  },

  "Municipal Water Rationing": {
    title: "Utility leak repair & pricing reform",
    description:
      "Audits reveal that aging municipal mains lose nearly a quarter of treated water before it reaches a tap. Residents resent dry lawns while commercial plants keep drawing water.",
    options: [
      aftermathOpt(
        "pipe_overhaul",
        "Fund Emergency Water-Main Replacement",
        "Deploy federal infrastructure grants to replace leaking trunk mains and install smart pressure sensors. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "infrastructure", "damage", -0.05, "Distribution leaks plugged"),
          fx("flat", "metric", "economy", "unemployment", -0.008, "Utility crews hired"),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "progressive_water_tariffs",
        "Introduce Tiered Conservation Tariffs",
        "Keep baseline household water cheap while charging steep surcharges on luxury and heavy industrial consumption.",
        [
          fx("flat", "approval", "workers", "overall", 0.025, "Basic household water affordable"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.025,
            "Heavy water users protest surcharges"
          ),
        ]
      ),
      aftermathOpt(
        "private_water_concessions",
        "Invite Private Utility Operators to Modernize",
        "Allow private capital to finance pipe repairs in exchange for long-term rate concessions.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.02, "Private utility investment"),
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            -0.025,
            "Voters fear water privatization"
          ),
        ]
      ),
    ],
  },

  "Grid Emergency": {
    title: "Transmission & reserve capacity pact",
    description:
      "Grid operators warn that without new high-voltage interconnectors and firm peaking capacity, another extreme weather week will trigger cascading blackouts.",
    options: [
      aftermathOpt(
        "interconnector_crash",
        "Fast-Track High-Voltage Interconnectors & Storage",
        "Override local siting delays to build cross-regional transmission lines and battery reserves. Costs 0.45% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.05, "Grid reserve capacity expanded"),
          fx(
            "flat",
            "metric",
            "economy",
            "renewableShare",
            0.02,
            "Clean power bottlenecks cleared"
          ),
        ],
        { treasuryCostPctGdp: 0.0045, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "firm_capacity_auction",
        "Guarantee Firm Peaking Plant Contracts",
        "Lock in long-term capacity payments for dispatchable gas and nuclear plants to backstop intermittent supply. Costs 0.25% of GDP.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.04, "Dispatchable backup secured"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            0.025,
            "Industrial power reliability restored"
          ),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
      aftermathOpt(
        "dynamic_pricing",
        "Mandate Smart-Meter Peak Pricing",
        "Shift demand away from evening peaks through automated dynamic retail tariffs without new federal spending.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.02, "Peak load shaved"),
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            -0.02,
            "Households dislike surge tariffs"
          ),
        ]
      ),
    ],
  },

  "Severe Solar Storm": {
    title: "Transformer stockpile & satellite hardening",
    description:
      "Custom extra-high-voltage transformers take years to manufacture, and several orbital navigation constellations are still operating in safe mode. Energy ministers are debating a joint strategic reserve.",
    options: [
      aftermathOpt(
        "transformer_reserve",
        "Build National Hardened Transformer Reserve",
        "Fund domestic manufacturing of spare grid transformers and install geomagnetic neutral blockers across trunk lines. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "infrastructure",
            "power",
            0.05,
            "Grid hardened against solar storms"
          ),
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.025,
            "Critical infrastructure insured"
          ),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "ground_timing_backup",
        "Deploy Terrestrial Timing & Navigation Backup",
        "Roll out fiber-optic and radio timing networks so banking, telecoms, and aviation do not rely solely on satellites. Costs 0.25% of GDP.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.03, "Aviation and finance shielded"),
          fx("flat", "approval", "business", "overall", 0.025, "Payment rails secured"),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
      aftermathOpt(
        "operator_self_hardening",
        "Require Private Utilities & Carriers to Self-Insure",
        "Set resilience standards and leave utilities and satellite operators to fund upgrades on their own balance sheets.",
        [
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.02,
            "Carriers warn of higher consumer fees"
          ),
        ]
      ),
    ],
  },

  "Orbital Debris Outage": {
    title: "Space traffic treaty & ground redundancy",
    description:
      "Tracking radars are logging thousands of new fragments in low Earth orbit. Broadband providers, maritime fleets, and precision agriculture all face months of degraded coverage.",
    options: [
      aftermathOpt(
        "active_debris_removal",
        "Co-Fund Active Debris Removal & Launch Rules",
        "Finance orbital tug missions, strict de-orbit bonds on mega-constellations, and international tracking sharing. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.03, "Orbital lanes stabilized"),
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.02,
            "Broadband recovery accelerated"
          ),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "rural_fiber_surge",
        "Accelerate Terrestrial Fiber & Subsea Cables",
        "Shift critical government, rural broadband, and logistics telemetry onto underground fiber and subsea links. Costs 0.3% of GDP.",
        [
          fx("flat", "metric", "infrastructure", "damage", -0.04, "Terrestrial resilience built"),
          fx("flat", "approval", "government", "overall", 0.02, "Rural connectivity protected"),
        ],
        { treasuryCostPctGdp: 0.003 }
      ),
      aftermathOpt(
        "constellation_moratorium",
        "Freeze New Commercial Launches Until Orbits Clear",
        "Halt new satellite launch licenses to prevent a runaway cascade without spending treasury funds.",
        [
          fx("flat", "approval", "reformers", "overall", 0.025, "Scientists back cautious pause"),
          fx("flat", "approval", "business", "overall", -0.03, "Aerospace sector hit by freeze"),
        ]
      ),
    ],
  },

  "Housing Rate Reset Crash": {
    title: "Mortgage restructuring & housing supply",
    description:
      "Hundreds of thousands of households face monthly payments jumping by a third as fixed-rate terms expire. Regional lenders are bracing for delinquencies while younger renters hope prices finally become affordable.",
    options: [
      aftermathOpt(
        "mortgage_stretch_facility",
        "Backstop Term Extensions & Rate Caps",
        "Guarantee 40-year mortgage extensions and temporary interest subsidies for primary-residence borrowers. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "housing", 0.035, "Forced fire-sales halted"),
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.025,
            "Households avoid foreclosure"
          ),
          fx(
            "flat",
            "approval",
            "youthVoters",
            "overall",
            -0.025,
            "Young renters resent propping up prices"
          ),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "public_acquisition_trust",
        "Convert Foreclosed Homes Into Social Housing",
        "Buy distressed portfolios at a discount through a public housing trust and rent them back to sitting families. Costs 0.4% of GDP.",
        [
          fx("flat", "approval", "workers", "overall", 0.035, "Families stay in their homes"),
          fx("flat", "approval", "youthVoters", "overall", 0.03, "Affordable rental stock grows"),
          fx("flat", "approval", "business", "overall", -0.025, "Lenders take principal haircuts"),
        ],
        { treasuryCostPctGdp: 0.004 }
      ),
      aftermathOpt(
        "orderly_price_reset",
        "Let Property Prices Clear & Deregulate Zoning",
        "Refuse homeowner bailouts and pair the price reset with sweeping urban zoning reform to unlock new construction.",
        [
          fx("flat", "metric", "economy", "housing", -0.025, "Prices adjust downward"),
          fx("flat", "approval", "reformers", "overall", 0.03, "Housing supply advocates cheer"),
          fx("flat", "approval", "base", "overall", -0.03, "Homeowners absorb equity hit"),
        ]
      ),
    ],
  },

  "Pension Funding Cliff": {
    title: "Generational solvency compact",
    description:
      "Actuaries confirm that emergency patches only buy a few quarters. Retirees refuse benefit cuts, workers refuse higher payroll deductions, and bond desks are watching whether parliament can agree on a durable formula.",
    options: [
      aftermathOpt(
        "sovereign_pension_topup",
        "Capitalize Pension Reserve From General Revenue",
        "Inject treasury funds and broaden capital-income contributions to guarantee full scheduled benefits. Costs 0.6% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "consumerConfidence", 0.025, "Retiree incomes protected"),
          fx("flat", "approval", "base", "overall", 0.035, "Older voters back guarantee"),
          fx("flat", "approval", "business", "overall", -0.025, "Higher capital levies opposed"),
        ],
        { treasuryCostPctGdp: 0.006, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "indexed_retirement_age",
        "Index Retirement Age & Protect Low-Income Seniors",
        "Gradually raise the standard retirement age in line with longevity while shielding manual workers and minimum pensions.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.035,
            "Long-term fiscal path credible"
          ),
          fx("flat", "approval", "workers", "overall", -0.025, "Later retirement unpopular"),
        ]
      ),
      aftermathOpt(
        "hybrid_private_accounts",
        "Shift Future Accruals to Funded Personal Accounts",
        "Ring-fence legacy promises and move younger cohorts into mandatory employer-matched investment accounts.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.03, "Capital markets deepen"),
          fx(
            "flat",
            "approval",
            "youthVoters",
            "overall",
            -0.02,
            "Young workers absorb market risk"
          ),
        ]
      ),
    ],
  },

  "Run on a Tech Lender": {
    title: "Deposit rules & venture credit",
    description:
      "Even after the initial panic cools, founders are moving cash to megabanks, draining liquidity from mid-sized lenders. Regulators are split between expanding deposit insurance permanently or forcing smaller banks to hold far more liquid collateral.",
    options: [
      aftermathOpt(
        "universal_payroll_guarantee",
        "Guarantee Business Payroll Accounts Permanently",
        "Insure corporate transaction and payroll balances up to higher caps, funded by a bank risk levy. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.04, "Deposit flight halted"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            0.03,
            "Startups and regional banks relieved"
          ),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "strict_liquidity_rules",
        "Impose Strict Mark-to-Market Liquidity Rules",
        "Force mid-sized banks to match short-term deposits with central-bank reserves and ban concentrated venture lending.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.025,
            "Stronger bank balance sheets"
          ),
          fx("flat", "approval", "reformers", "overall", 0.03, "Systemic risk curbed"),
          fx("flat", "approval", "business", "overall", -0.02, "Tighter startup credit"),
        ]
      ),
      aftermathOpt(
        "megabank_consolidation",
        "Approve Fast-Track Acquisition by Major Banks",
        "Allow large national banks to absorb distressed regional lenders without public guarantees.",
        [
          fx("flat", "metric", "economy", "gdp", 0.003, "Rapid balance-sheet absorption"),
          fx("flat", "approval", "workers", "overall", -0.02, "Branch consolidation cuts jobs"),
        ]
      ),
    ],
  },

  "Climate Insurance Retreat": {
    title: "National catastrophe insurance framework",
    description:
      "Mortgage lenders cannot close sales without hazard policies, freezing entire coastal and wildfire counties. Policymakers must decide whether the state becomes the insurer of last resort or forces risk-based pricing.",
    options: [
      aftermathOpt(
        "public_reinsurance_facility",
        "Launch Federal Catastrophe Reinsurance Facility",
        "Absorb extreme tail losses above private caps in exchange for strict regional building codes. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "housing", 0.03, "Mortgage market unlocked"),
          fx("flat", "metric", "economy", "investorConfidence", 0.025, "Private insurers return"),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "mitigation_grants",
        "Fund Home-Hardening Grants to Restore Coverage",
        "Pay homeowners to elevate foundations, install fireproof roofs, and clear brush so private carriers write policies again. Costs 0.3% of GDP.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.008, "Retrofit contractors busy"),
          fx("flat", "approval", "government", "overall", 0.025, "Practical homeowner support"),
        ],
        { treasuryCostPctGdp: 0.003 }
      ),
      aftermathOpt(
        "risk_based_pricing",
        "Allow Uncapped Actuarial Insurance Pricing",
        "Lift state rate caps so insurers stay in the market at true risk prices, letting property values adjust.",
        [
          fx("flat", "metric", "economy", "housing", -0.025, "High-risk property values fall"),
          fx("flat", "approval", "business", "overall", 0.02, "Insurers remain solvent"),
        ]
      ),
    ],
  },

  "Chip Fab Fire": {
    title: "Semiconductor supply & domestic capacity",
    description:
      "Automakers, defense suppliers, and cloud operators are bidding wildly for scarce wafers. Industry groups are lobbying for emergency export curbs and multi-billion-dollar domestic fab subsidies.",
    options: [
      aftermathOpt(
        "domestic_fab_package",
        "Co-Fund Redundant Domestic Fab Lines",
        "Provide capital grants and cleanroom fast-track permits to diversify wafer production across multiple sites. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.035,
            "Supply-chain resilience backed"
          ),
          fx("flat", "metric", "economy", "exports", 0.02, "High-tech output protected"),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "priority_chip_allocation",
        "Invoke Priority Allocation for Medical & Grid Gear",
        "Direct surviving wafer output to hospitals, power utilities, and defense contractors ahead of consumer gadgets.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.025, "Grid controllers stay supplied"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.02,
            "Consumer electronics makers squeezed"
          ),
        ]
      ),
      aftermathOpt(
        "allied_tariff_waiver",
        "Drop Tariffs on Allied Semiconductor Imports",
        "Open emergency duty-free channels with allied foundries to backfill shortages quickly.",
        [
          fx("flat", "metric", "economy", "inflation", -0.008, "Electronics price pressure eases"),
          fx("flat", "metric", "economy", "exports", -0.01, "Import bill rises temporarily"),
        ]
      ),
    ],
  },

  "AI Model Failure Scandal": {
    title: "Algorithmic liability & audit regime",
    description:
      "Thousands of citizens were wrongly denied loans, medical care, or benefits by an opaque automated model. Tech firms warn heavy liability will stall innovation; civil liberties groups demand mandatory human review.",
    options: [
      aftermathOpt(
        "mandatory_ai_audits",
        "Enact Strict Liability & Independent Safety Audits",
        "Require third-party testing before high-risk models deploy in finance, health, or government, with statutory damages for harm. Cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            0.04,
            "Public trust in digital systems rebuilt"
          ),
          fx("flat", "approval", "government", "overall", 0.03, "Voters back accountability"),
          fx("flat", "approval", "business", "overall", -0.025, "AI vendors face compliance costs"),
        ],
        { durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "public_redress_tribunal",
        "Create Fast-Track Algorithmic Redress & Compensation",
        "Fund an independent ombudsman to overturn erroneous automated decisions within days. Costs 0.2% of GDP.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.03,
            "Victims receive rapid remedies"
          ),
          fx("flat", "approval", "workers", "overall", 0.02, "Unions welcome appeal rights"),
        ],
        { treasuryCostPctGdp: 0.002 }
      ),
      aftermathOpt(
        "industry_code",
        "Adopt Voluntary Industry Safety Charter",
        "Let leading model developers publish self-attestation standards to preserve rapid deployment speed.",
        [
          fx("flat", "approval", "business", "overall", 0.025, "Tech sector avoids statutory caps"),
          fx("flat", "approval", "reformers", "overall", -0.03, "Watchdogs call charter toothless"),
        ]
      ),
    ],
  },

  "Port Workers Strike": {
    title: "Port automation & labor compact",
    description:
      "The immediate picket line hinges on a deeper fight: terminal operators want fully automated cranes and driverless yard trucks, while dockworkers demand job guarantees and a share of productivity gains.",
    options: [
      aftermathOpt(
        "shared_automation_accord",
        "Broker Shared-Productivity Automation Accord",
        "Co-fund retraining and wage-protection guarantees in exchange for phased terminal modernization. Costs 0.3% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "approval", "workers", "overall", 0.035, "Dockworkers secure job guarantees"),
          fx("flat", "metric", "economy", "exports", 0.025, "Port throughput rises smoothly"),
        ],
        { treasuryCostPctGdp: 0.003, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "cooling_off_order",
        "Impose Binding Arbitration & Cooling-Off Order",
        "Reopen berths under federal arbitration to clear stranded cargo immediately.",
        [
          fx("flat", "approval", "business", "overall", 0.03, "Supply chains reopen"),
          fx("flat", "approval", "workers", "overall", -0.04, "Unions denounce forced return"),
        ]
      ),
      aftermathOpt(
        "automation_moratorium",
        "Freeze Crane Automation for Five Years",
        "Back the union's core demand to settle the walkout quickly at the cost of slower port modernization.",
        [
          fx("flat", "approval", "workers", "overall", 0.04, "Labor celebrates victory"),
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            -0.02,
            "Shipping lines warn of higher fees"
          ),
        ]
      ),
    ],
  },

  "Robotic Depot Lockout": {
    title: "Warehouse automation & transition rules",
    description:
      "Retail and logistics giants have locked out human pickers to force acceptance of dark-warehouse contracts. Supply chains are snarled and towns built around distribution hubs face mass layoffs.",
    options: [
      aftermathOpt(
        "transition_levy",
        "Enact Automation Transition Levy & Severance Floor",
        "Require firms deploying full warehouse automation to fund local retraining and extended severance. Cuts duration by 1 turn.",
        [
          fx("flat", "approval", "workers", "overall", 0.04, "Displaced logistics workers backed"),
          fx("flat", "metric", "economy", "unemployment", -0.008, "Retraining cushions job losses"),
          fx("flat", "approval", "business", "overall", -0.025, "Logistics firms protest levy"),
        ],
        { durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "worker_co_governance",
        "Mandate Safety & Algorithmic Pace Bargaining",
        "Bring human supervisors and union reps into warehouse scheduling and safety committees while allowing robotics.",
        [
          fx("flat", "metric", "economy", "gdp", 0.004, "Hybrid depots resume deliveries"),
          fx("flat", "approval", "workers", "overall", 0.02, "Safer floor pacing secured"),
        ]
      ),
      aftermathOpt(
        "protect_lockout_rights",
        "Uphold Employer Automation Rights",
        "Keep labor regulators out of depot technology decisions to speed retail deliveries.",
        [
          fx("flat", "approval", "business", "overall", 0.03, "Logistics margins protected"),
          fx("flat", "approval", "workers", "overall", -0.035, "Warehouse towns hit hard"),
        ]
      ),
    ],
  },

  "Continental Heat Collapse": {
    title: "District cooling & climate-hardened cities",
    description:
      "Multiple metropolitan areas suffered simultaneous air-conditioning failures. City leaders say patching individual transformers is no longer enough: the urban built environment itself must be redesigned for 45-degree summers.",
    options: [
      aftermathOpt(
        "district_cooling_grid",
        "Build Municipal District-Cooling & Microgrids",
        "Finance chilled-water loops, shaded public corridors, and islandable hospital microgrids. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "infrastructure",
            "power",
            0.05,
            "Microgrids hold under extreme load"
          ),
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            0.04,
            "Cities adapted for extreme heat"
          ),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "cool_housing_mandate",
        "Mandate Passive Cooling in All Rental Housing",
        "Require landlords to install exterior shutters, insulation, and heat pumps with partial tax credits. Costs 0.25% of GDP.",
        [
          fx("flat", "approval", "urbanCommunities", "overall", 0.035, "Tenants gain safe housing"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.02,
            "Property owners face retrofit costs"
          ),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
      aftermathOpt(
        "emergency_generators",
        "Pre-Position Mobile Generators Only",
        "Stockpile portable backup units for hospitals and shelters without funding structural urban retrofits.",
        [fx("flat", "approval", "government", "overall", -0.02, "Critics call patch inadequate")]
      ),
    ],
  },

  "Coastal Storm Surge Flood": {
    title: "Surge barriers & coastal real estate",
    description:
      "Saltwater flooded subway tunnels, port cranes, and thousands of ground-floor homes. Engineers have presented two radically different futures: billion-dollar surge barriers or pulling critical infrastructure back to higher ground.",
    options: [
      aftermathOpt(
        "mega_surge_barriers",
        "Construct Automated Coastal Surge Barriers",
        "Build engineered storm-surge gates across major harbor mouths and elevate coastal substations. Costs 0.55% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "infrastructure", "damage", -0.05, "Ports and rail protected"),
          fx("flat", "metric", "economy", "housing", 0.03, "Coastal property confidence returns"),
        ],
        { treasuryCostPctGdp: 0.0055, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "inland_relocation_compact",
        "Fund Inland Relocation & Wetland Buffers",
        "Relocate vulnerable public clinics and transit hubs inland while restoring storm-absorbing coastal marshes. Costs 0.35% of GDP.",
        [
          fx("flat", "approval", "reformers", "overall", 0.035, "Long-term climate realism"),
          fx(
            "flat",
            "metric",
            "economy",
            "housing",
            -0.015,
            "Low-lying parcels lose speculative value"
          ),
        ],
        { treasuryCostPctGdp: 0.0035 }
      ),
      aftermathOpt(
        "municipal_flood_bonds",
        "Back Local Flood-Defense Revenue Bonds",
        "Offer federal bond guarantees so coastal cities finance their own levees through local property levies.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.02,
            "Orderly municipal financing"
          ),
          fx("flat", "approval", "urbanCommunities", "overall", -0.02, "Local tax bills climb"),
        ]
      ),
    ],
  },

  "Aquifer Collapse": {
    title: "Groundwater extraction & food security",
    description:
      "Deep agricultural wells have gone dry across the breadbasket, forcing land subsidence and threatening rural drinking water. Farmers want emergency pipeline transfers; hydrologists demand an immediate cap on pumping.",
    options: [
      aftermathOpt(
        "aquifer_recharge_and_drip",
        "Mandate Metered Pumping & Fund Drip Irrigation",
        "Cap extraction at sustainable recharge rates while co-funding precision drip systems and drought-tolerant seeds. Costs 0.45% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "foodPrices",
            -0.025,
            "Efficient farming stabilizes harvests"
          ),
          fx("flat", "metric", "infrastructure", "damage", -0.03, "Subsidence slowed"),
        ],
        { treasuryCostPctGdp: 0.0045, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "interbasin_pipeline",
        "Build Inter-Basin Water Transfer Aqueduct",
        "Pipe surplus water from wetter regions to sustain existing agricultural belts. Costs 0.6% of GDP.",
        [
          fx("flat", "approval", "base", "overall", 0.03, "Farm communities stay viable"),
          fx(
            "flat",
            "approval",
            "reformers",
            "overall",
            -0.025,
            "Donor basins protest water transfers"
          ),
        ],
        { treasuryCostPctGdp: 0.006 }
      ),
      aftermathOpt(
        "food_import_pivot",
        "Phase Out Irrigated Row Crops & Expand Food Imports",
        "Let dryland agriculture replace water-heavy crops and secure long-term grain import contracts.",
        [
          fx("flat", "metric", "economy", "exports", -0.02, "Agricultural trade balance slips"),
          fx("flat", "metric", "economy", "foodPrices", -0.01, "Imports cap grocery inflation"),
        ]
      ),
    ],
  },

  "Autonomous Logistics Stall": {
    title: "Fleet interoperability & human fallback",
    description:
      "A cascading software and grid fault left autonomous freight convoys frozen across highway shoulders and ports. Shippers want emergency deregulation to reboot fleets; safety regulators want mandatory manual fallback controls.",
    options: [
      aftermathOpt(
        "manual_fallback_standard",
        "Mandate Human Override & Offline Mesh Routing",
        "Require autonomous freight fleets to support local offline navigation and licensed human recovery crews. Costs 0.25% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Highway gridlock prevented"),
          fx(
            "flat",
            "approval",
            "workers",
            "overall",
            0.03,
            "Human dispatchers and drivers retained"
          ),
        ],
        { treasuryCostPctGdp: 0.0025, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "dedicated_freight_lanes",
        "Co-Fund Dedicated Automated Freight Corridors",
        "Separate autonomous convoys onto beacon-guided freight lanes with dedicated backup power. Costs 0.4% of GDP.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.03,
            "Autonomous logistics scaled safely"
          ),
          fx("flat", "approval", "business", "overall", 0.03, "Fleet operators back corridors"),
        ],
        { treasuryCostPctGdp: 0.004 }
      ),
      aftermathOpt(
        "rapid_software_waiver",
        "Issue Emergency Operating Waiver for Fleet Reboot",
        "Clear fleets to restart under vendor patches without new hardware mandates.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.015,
            "Store shelves restocked quickly"
          ),
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            -0.02,
            "Public uneasy over rushed reboot"
          ),
        ]
      ),
    ],
  },

  "Automation Layoff Wave": {
    title: "Post-automation social contract",
    description:
      "White-collar and service firms have cut tens of thousands of roles in a single quarter as agentic software takes over routine operations. Displaced mid-career workers are flooding job centers.",
    options: [
      aftermathOpt(
        "wage_insurance_and_retrain",
        "Launch National Wage Insurance & Mid-Career Retraining",
        "Guarantee partial wage replacement for displaced workers moving into care, trades, and energy sectors. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.015, "Faster re-employment"),
          fx("flat", "approval", "workers", "overall", 0.04, "Displaced families cushioned"),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "shorter_workweek_pilot",
        "Incentivize Work-Sharing & 32-Hour Workweeks",
        "Offer payroll tax credits to firms that spread automation gains into shorter hours rather than layoffs. Costs 0.3% of GDP.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.01, "Headcounts preserved"),
          fx(
            "flat",
            "approval",
            "youthVoters",
            "overall",
            0.035,
            "Younger workers embrace shorter week"
          ),
        ],
        { treasuryCostPctGdp: 0.003 }
      ),
      aftermathOpt(
        "entrepreneur_grants",
        "Back Small-Business Formation & Deregulation",
        "Cut licensing barriers and provide seed microloans so laid-off specialists can launch independent firms. Costs 0.2% of GDP.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.025,
            "New business formation rises"
          ),
          fx("flat", "approval", "business", "overall", 0.03, "Founders welcome lighter rules"),
        ],
        { treasuryCostPctGdp: 0.002 }
      ),
    ],
  },

  "Engineered Crop Blight": {
    title: "Biosecurity & seed diversity pact",
    description:
      "A novel pathogen has ripped through genetically uniform staple crops across the region. Food prices are jumping, agricultural exporters face quarantine barriers, and biosecurity agencies are tracing the outbreak.",
    options: [
      aftermathOpt(
        "seed_bank_and_biosecurity",
        "Deploy Emergency Resistant Seed & Biosecurity Corps",
        "Release public seed-bank reserves, compensate quarantined farms, and build rapid-diagnostics labs. Costs 0.45% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "foodPrices", -0.03, "Next planting secured"),
          fx("flat", "metric", "publicsafety", "confidence", 0.035, "Food supply stabilized"),
        ],
        { treasuryCostPctGdp: 0.0045, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "break_monoculture_rules",
        "Mandate Crop Rotation & Genetic Diversity",
        "Tie future farm subsidies to multi-strain planting so a single pathogen can never wipe out a whole harvest again.",
        [
          fx("flat", "approval", "reformers", "overall", 0.03, "Agronomists praise resilience"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.025,
            "Seed conglomerates resist mandate"
          ),
        ]
      ),
      aftermathOpt(
        "strategic_grain_imports",
        "Suspend Food Tariffs & Tap Strategic Grain Reserves",
        "Open tariff-free food imports and release national grain silos to keep supermarket prices down.",
        [
          fx("flat", "metric", "economy", "foodPrices", -0.02, "Retail food surge dampened"),
          fx("flat", "metric", "economy", "exports", -0.015, "Trade balance widens"),
        ]
      ),
    ],
  },

  "Synthetic Media Market Panic": {
    title: "Cryptographic provenance & market halts",
    description:
      "Hyper-realistic forged broadcasts of central bankers and CEOs triggered a flash crash before fact-checkers could react. Exchanges want automated circuit breakers; publishers want cryptographic media watermarking.",
    options: [
      aftermathOpt(
        "provenance_and_breakers",
        "Mandate Cryptographic Provenance & Exchange Breakers",
        "Require verified digital signatures on official broadcasts and install automated verification pauses on exchanges. Cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.04,
            "Markets shielded from spoofed crashes"
          ),
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            0.03,
            "Information integrity strengthened"
          ),
        ],
        { durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "platform_liability",
        "Impose Financial Liability on Viral Deepfake Hosts",
        "Hold major platforms liable for unverified market-moving synthetic media they amplify.",
        [
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.025,
            "Public backs platform accountability"
          ),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.03,
            "Tech platforms warn of over-filtering"
          ),
        ]
      ),
      aftermathOpt(
        "public_media_literacy",
        "Fund Real-Time Verification Desk Only",
        "Establish a fast public-broadcast verification channel without regulating platforms or exchanges. Costs 0.1% of GDP.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.015,
            "Clear official channel helps calm nerves"
          ),
        ],
        { treasuryCostPctGdp: 0.001 }
      ),
    ],
  },

  "Longevity Pension Strain": {
    title: "Lifespan work & care architecture",
    description:
      "Breakthrough anti-aging and chronic-disease therapies mean millions are living active lives past ninety, blowing past every actuarial table written in the twentieth century.",
    options: [
      aftermathOpt(
        "phased_careers_and_care",
        "Create Phased Late-Career Tracks & Care Credits",
        "Incentivize flexible part-time work for healthy seniors and fund community care networks. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "gdp", 0.008, "Experienced workforce retained"),
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.03,
            "Popular cross-generational reform"
          ),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      aftermathOpt(
        "longevity_indexed_benefits",
        "Index Pension Eligibility Directly to Life Expectancy",
        "Tie benefit formulas automatically to actuarial longevity tables so the system stays balanced without annual battles.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.04,
            "Sovereign solvency locked in"
          ),
          fx(
            "flat",
            "approval",
            "workers",
            "overall",
            -0.025,
            "Workers resent automatic age shifts"
          ),
        ]
      ),
      aftermathOpt(
        "wealth_and_automation_dividend",
        "Fund Longevity Pensions via Automation Dividend",
        "Dedicate a share of corporate automation profits to a sovereign longevity fund.",
        [
          fx("flat", "approval", "base", "overall", 0.035, "Seniors protected"),
          fx("flat", "approval", "business", "overall", -0.03, "Corporate tax burden rises"),
        ]
      ),
    ],
  },
};
