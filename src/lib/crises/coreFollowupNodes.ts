import type {
  CrisisDecisionNode,
  CrisisDecisionOption,
  CrisisEffect,
  CrisisTemplate,
} from "@/lib/db/types/crisis";
import { fx } from "@/lib/crises/templateHelpers";

interface CoreFollowupSpec {
  title: string;
  description: string;
  options: [CrisisDecisionOption, CrisisDecisionOption, CrisisDecisionOption];
  outcomeMessage?: string;
  outcomeEffects?: CrisisEffect[];
}

function opt(
  optionId: string,
  label: string,
  description: string,
  effects: CrisisEffect[],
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
 * Bespoke Stage 2 escalation, oversight, and structural reform nodes for the
 * 20 core templates that previously ended after a single decision.
 */
export const CORE_FOLLOWUP_BY_KEY: Record<string, CoreFollowupSpec> = {
  recession: {
    title: "Labor market & credit stabilization",
    description:
      "Initial fiscal measures are underway, but small businesses are still running out of working capital and long-term unemployment is climbing across industrial districts. Your cabinet is divided on the second phase of the recovery.",
    options: [
      opt(
        "small_biz_credit",
        "Backstop Small-Business Working Capital Loans",
        "Guarantee zero-fee bridge loans for firms that keep payrolls intact through the downturn. Costs 0.8% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "unemployment",
            -0.012,
            "Small-business payrolls preserved"
          ),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            0.03,
            "Employers welcome liquidity lifeline"
          ),
        ],
        { treasuryCostPctGdp: 0.008, durationReductionTurns: 1 }
      ),
      opt(
        "public_works_corps",
        "Launch Direct Public-Works Hiring",
        "Hire laid-off workers directly onto deferred rail, road, and school maintenance projects. Costs 1% of GDP.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.015, "Direct public employment"),
          fx("flat", "metric", "infrastructure", "damage", -0.04, "Maintenance backlog cleared"),
          fx("flat", "approval", "workers", "overall", 0.04, "Unions applaud jobs guarantee"),
        ],
        { treasuryCostPctGdp: 0.01 }
      ),
      opt(
        "supply_side_cuts",
        "Cut Payroll Taxes & Freeze Regulatory Rules",
        "Lower employer hiring costs to encourage private-sector rehiring without launching new public programs.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.03,
            "Markets welcome pro-growth pivot"
          ),
          fx("flat", "approval", "business", "overall", 0.035, "Lower hiring overhead"),
          fx("flat", "approval", "workers", "overall", -0.02, "Labor fears safety-net squeeze"),
        ]
      ),
    ],
  },

  inflation_spike: {
    title: "Household cost-of-living relief",
    description:
      "Grocery and fuel bills remain painfully high even as headline inflation begins to bend. Unions are demanding indexed cost-of-living adjustments while economists warn that broad cash handouts will re-ignite prices.",
    options: [
      opt(
        "targeted_rebates",
        "Issue Targeted Low-Income Cost-of-Living Rebates",
        "Direct cash relief strictly to the bottom third of households so demand stays contained while families afford essentials. Costs 0.5% of GDP.",
        [
          fx("flat", "approval", "workers", "overall", 0.035, "Working families cushioned"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.02, "Household anxiety eases"),
        ],
        { treasuryCostPctGdp: 0.005 }
      ),
      opt(
        "competition_crackdown",
        "Break Up Bottlenecks & Cut Import Tariffs",
        "Suspend import duties on staple food and energy inputs and open antitrust probes into concentrated distributors. Cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "inflation", -0.01, "Import competition cools prices"),
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.025,
            "Voters back price-gouging probes"
          ),
          fx("flat", "approval", "business", "overall", -0.025, "Distributors resent scrutiny"),
        ],
        { durationReductionTurns: 1 }
      ),
      opt(
        "fiscal_discipline",
        "Hold Spending Flat to Anchor Expectations",
        "Refuse new subsidies and let tight policy pull inflation back to target as quickly as possible.",
        [
          fx("flat", "metric", "economy", "inflation", -0.012, "Inflation expectations anchored"),
          fx("flat", "metric", "economy", "investorConfidence", 0.03, "Bond desks rally"),
          fx("flat", "approval", "government", "overall", -0.03, "Households feel left behind"),
        ]
      ),
    ],
  },

  political_scandal: {
    title: "Institutional ethics & transparency bill",
    description:
      "Investigative reporters are still publishing leaked memos and opposition whips are demanding structural anti-corruption reforms before normal legislative business can resume.",
    options: [
      opt(
        "independent_ethics_board",
        "Create an Independent Anti-Corruption Commission",
        "Grant subpoena power, mandatory asset disclosures, and whistleblower protections to an independent watchdog. Cuts duration by 2 turns.",
        [
          fx("flat", "approval", "government", "overall", 0.04, "Credible institutional reform"),
          fx("flat", "approval", "reformers", "overall", 0.05, "Reformers celebrate watchdog"),
          fx("flat", "metric", "economy", "investorConfidence", 0.02, "Governance risk falls"),
        ],
        { durationReductionTurns: 2 }
      ),
      opt(
        "parliamentary_inquiry",
        "Hold Public Parliamentary Hearings",
        "Put senior officials under televised questioning while keeping enforcement inside existing ministries.",
        [fx("flat", "approval", "government", "overall", 0.015, "Public airing vents pressure")]
      ),
      opt(
        "circle_the_wagons",
        "Invoke Executive Privilege & Close Ranks",
        "Block further document releases and rally party loyalists around the administration.",
        [
          fx("flat", "approval", "base", "overall", 0.035, "Party loyalists hold firm"),
          fx("flat", "approval", "government", "overall", -0.035, "Independent voters disgusted"),
        ]
      ),
    ],
    outcomeMessage:
      "The daily leak cycle has finally broken. Voters and markets have judged how seriously the government cleaned house, leaving a lasting mark on public trust.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "investorConfidence", 0.015, "Political uncertainty eases"),
    ],
  },

  trade_war: {
    title: "Export sector adjustment & supply relief",
    description:
      "Retaliatory duties are squeezing export manufacturers and farm belts, while domestic importers are passing higher component costs straight onto supermarket shelves.",
    options: [
      opt(
        "exporter_bridge_fund",
        "Compensate Hit Exporters & Open New Trade Deals",
        "Provide temporary bridge grants for targeted farms and factories while signing bilateral tariff cuts with third-party partners. Costs 0.6% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "exports", 0.025, "New export buyers secured"),
          fx("flat", "approval", "workers", "overall", 0.025, "Export factory shifts saved"),
        ],
        { treasuryCostPctGdp: 0.006, durationReductionTurns: 1 }
      ),
      opt(
        "industrial_reshoring",
        "Channel Tariff Revenue Into Domestic Manufacturing",
        "Use customs receipts to subsidize domestic tooling and local input production.",
        [
          fx("flat", "approval", "base", "overall", 0.03, "Industrial heartland rallied"),
          fx("flat", "metric", "economy", "inflation", 0.006, "Higher domestic input costs"),
        ]
      ),
      opt(
        "targeted_exemptions",
        "Grant Tariff Waivers for Critical Medical & Tech Inputs",
        "Carve out essential components from duties to relieve consumer inflation without surrendering leverage.",
        [
          fx("flat", "metric", "economy", "inflation", -0.008, "Consumer price shock eased"),
          fx("flat", "approval", "business", "overall", 0.025, "Importers relieved"),
        ]
      ),
    ],
    outcomeMessage:
      "Commercial shipping lanes are adjusting to the new tariff map, and exporters have begun rebuilding order books across alternative markets.",
    outcomeEffects: [fx("flat", "metric", "economy", "exports", 0.015, "Trade flows stabilize")],
  },

  cyber_attack: {
    title: "Critical infrastructure security overhaul",
    description:
      "Forensic teams have traced the breach to unpatched legacy controllers across utilities and payment clearinghouses. Security chiefs are pressing for mandatory zero-trust standards.",
    options: [
      opt(
        "national_cyber_shield",
        "Mandate Zero-Trust Audits & Air-Gapped Backups",
        "Require every bank, hospital, and power utility to pass federal penetration tests and maintain offline failover systems. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Critical systems hardened"),
          fx("flat", "metric", "infrastructure", "damage", -0.04, "Legacy vulnerabilities patched"),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      opt(
        "active_cyber_deterrence",
        "Authorize Offensive Counter-Cyber Operations",
        "Task intelligence agencies with dismantling the attackers' command servers and freezing illicit ransom wallets.",
        [
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.03,
            "Public welcomes strong deterrence"
          ),
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.02,
            "Deterrence reassures markets"
          ),
        ]
      ),
      opt(
        "private_bug_bounties",
        "Expand Private Information-Sharing Hubs",
        "Coordinate threat feeds with private cybersecurity vendors without imposing new regulatory mandates.",
        [fx("flat", "approval", "business", "overall", 0.02, "Tech firms avoid heavy audits")]
      ),
    ],
    outcomeMessage:
      "Compromised networks have been scrubbed, payment rails are clearing normally, and hardened backups are online across core utilities.",
    outcomeEffects: [
      fx("flat", "metric", "publicsafety", "confidence", 0.03, "Digital services restored"),
    ],
  },

  energy_crisis: {
    title: "Energy security & winter supply compact",
    description:
      "Spot fuel prices remain volatile and factories are warning of permanent shutdowns if energy bills stay elevated into next quarter.",
    options: [
      opt(
        "clean_and_grid_sprint",
        "Launch Emergency Clean-Power & Efficiency Sprint",
        "Fast-track solar, wind, nuclear life-extensions, and industrial heat-pump retrofits to cut fossil import exposure. Costs 0.8% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "economy", "renewableShare", 0.04, "Clean generation accelerated"),
          fx("flat", "metric", "infrastructure", "power", 0.03, "Domestic energy resilience"),
          fx("flat", "approval", "reformers", "overall", 0.035, "Energy transition cheered"),
        ],
        { treasuryCostPctGdp: 0.008, durationReductionTurns: 2 }
      ),
      opt(
        "domestic_extraction_surge",
        "Approve Emergency Domestic Drilling & LNG Terminals",
        "Unlock new domestic extraction leases and import terminals to flood local markets with fuel. Cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "inflation", -0.012, "Fuel prices drop faster"),
          fx("flat", "approval", "business", "overall", 0.035, "Energy-intensive firms relieved"),
          fx(
            "flat",
            "approval",
            "reformers",
            "overall",
            -0.03,
            "Climate groups oppose new drilling"
          ),
        ],
        { durationReductionTurns: 1 }
      ),
      opt(
        "windfall_tax_rebates",
        "Tax Energy Windfalls to Fund Household Rebates",
        "Recapture excess producer profits and credit them directly onto residential heating and power bills.",
        [
          fx("flat", "approval", "workers", "overall", 0.04, "Households shielded from bills"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            -0.035,
            "Energy producers protest windfall levy"
          ),
        ]
      ),
    ],
    outcomeMessage:
      "Alternative fuel deliveries have arrived, storage tanks are refilling, and industrial electricity contracts are settling off their crisis highs.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "inflation", -0.01, "Energy price spike recedes"),
    ],
  },

  refugee_crisis: {
    title: "Municipal burden-sharing & integration",
    description:
      "Border municipalities are overwhelmed while inland cities have job vacancies in healthcare, construction, and logistics. Mayors are demanding a clear national distribution and funding formula.",
    options: [
      opt(
        "work_permits_and_grants",
        "Fast-Track Work Permits & Municipal Grants",
        "Fund housing, language classes, and schools in receiving towns while letting asylum seekers take open jobs immediately. Costs 0.6% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.008, "Labor shortages eased"),
          fx("flat", "approval", "urbanCommunities", "overall", 0.03, "Receiving cities funded"),
        ],
        { treasuryCostPctGdp: 0.006, durationReductionTurns: 1 }
      ),
      opt(
        "regional_processing_compact",
        "Fund Regional Processing & Border Surge",
        "Co-finance reception centers with neighboring transit states and expand asylum adjudication staff. Costs 0.4% of GDP.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.03, "Orderly border management"),
          fx("flat", "approval", "government", "overall", 0.025, "Balanced border policy"),
        ],
        { treasuryCostPctGdp: 0.004 }
      ),
      opt(
        "strict_quotas",
        "Cap Municipal Allocations & Tighten Eligibility",
        "Freeze new intake quotas until local shelter backlogs clear.",
        [
          fx("flat", "approval", "base", "overall", 0.025, "Harder border line backed"),
          fx(
            "flat",
            "approval",
            "reformers",
            "overall",
            -0.03,
            "Humanitarian groups criticize cap"
          ),
        ]
      ),
    ],
    outcomeMessage:
      "Emergency reception bottlenecks have cleared, municipal funding transfers are flowing, and regional border coordination has stabilized.",
    outcomeEffects: [
      fx("flat", "metric", "publicsafety", "confidence", 0.02, "Reception systems stabilized"),
    ],
  },

  pandemic: {
    title: "Vaccine rollout & economic reopening",
    description:
      "With emergency clinics running and treatments arriving, the country faces a fierce debate over reopening schools, lifting border checks, and compensating small businesses that survived the shutdown.",
    options: [
      opt(
        "mass_vaccination_campaign",
        "Fund Mobile Clinics & Paid Sick-Leave Guarantee",
        "Deploy pop-up vaccination and testing hubs in every workplace and guarantee paid sick days so outbreaks die out quickly. Costs 0.6% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.05, "Transmission curves broken"),
          fx("flat", "approval", "workers", "overall", 0.035, "Paid sick leave protects families"),
        ],
        { treasuryCostPctGdp: 0.006, durationReductionTurns: 2 }
      ),
      opt(
        "phased_reopening",
        "Open Schools & Commerce With Rapid Testing",
        "Lift broad restrictions while supplying free rapid tests and hospital surge staffing. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "consumerConfidence", 0.035, "Main streets reopen"),
          fx("flat", "metric", "economy", "unemployment", -0.012, "Hospitality and retail rehire"),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      opt(
        "full_immediate_reopen",
        "Lift All Restrictions Immediately",
        "End all public health orders at once to maximize immediate economic rebound.",
        [
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            0.035,
            "Businesses reopen at full capacity"
          ),
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            -0.03,
            "Health experts warn of rebound wave"
          ),
        ]
      ),
    ],
  },

  currency_crisis: {
    title: "Reserve rebuilding & debt credibility",
    description:
      "Speculative selling has slowed, but importers still face steep foreign-exchange bills and sovereign bond desks want proof that the fiscal deficit will not spark a second run.",
    options: [
      opt(
        "swap_line_and_audit",
        "Negotiate Allied Central-Bank Swap Lines",
        "Secure hard-currency liquidity backstops with major central banks and publish transparent reserve audits. Cuts duration by 2 turns.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.05, "Speculators squeezed out"),
          fx("flat", "metric", "economy", "inflation", -0.01, "Import prices stabilize"),
        ],
        { durationReductionTurns: 2 }
      ),
      opt(
        "export_competitiveness_push",
        "Use Competitive Currency to Boost Export Financing",
        "Extend trade-credit guarantees to domestic manufacturers so the weaker exchange rate powers an export boom. Costs 0.4% of GDP.",
        [
          fx("flat", "metric", "economy", "exports", 0.035, "Export orders surge"),
          fx("flat", "metric", "economy", "unemployment", -0.01, "Export factories expand shifts"),
        ],
        { treasuryCostPctGdp: 0.004 }
      ),
      opt(
        "import_surcharges",
        "Impose Temporary Luxury Import Surcharges",
        "Conserve hard currency by taxing non-essential foreign imports while shielding medicine and fuel.",
        [
          fx("flat", "metric", "economy", "exports", 0.015, "Current account narrows"),
          fx("flat", "approval", "business", "overall", -0.02, "Retailers face import squeeze"),
        ]
      ),
    ],
    outcomeMessage:
      "Foreign-exchange volatility has subsided, commercial letters of credit are clearing again, and currency reserves have stopped bleeding.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "investorConfidence", 0.025, "Currency markets calm"),
    ],
  },

  drought_famine: {
    title: "Irrigation overhaul & strategic grain silos",
    description:
      "Even once rains return, parched soils and depleted livestock herds mean another thin harvest next year unless rural infrastructure is rebuilt.",
    options: [
      opt(
        "modern_irrigation",
        "Fund Canal Lining, Reservoirs & Drought-Hardy Seeds",
        "Modernize regional irrigation networks and expand national emergency grain reserves. Costs 0.45% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "foodPrices", -0.025, "Future harvests secured"),
          fx("flat", "metric", "infrastructure", "damage", -0.04, "Water losses cut"),
        ],
        { treasuryCostPctGdp: 0.0045, durationReductionTurns: 1 }
      ),
      opt(
        "farm_debt_relief",
        "Restructure Distressed Farm Loans",
        "Prevent family-farm foreclosures by guaranteeing multi-year loan deferrals. Costs 0.3% of GDP.",
        [
          fx(
            "flat",
            "approval",
            "base",
            "overall",
            0.035,
            "Rural communities saved from foreclosure"
          ),
          fx("flat", "metric", "economy", "consumerConfidence", 0.02, "Farm belt stabilizes"),
        ],
        { treasuryCostPctGdp: 0.003 }
      ),
      opt(
        "open_food_imports",
        "Keep Emergency Grain Import Channels Open",
        "Maintain duty-free food imports until domestic silos refill.",
        [fx("flat", "metric", "economy", "foodPrices", -0.015, "Urban food prices ease")]
      ),
    ],
  },

  housing_collapse: {
    title: "Banking cleanup & housing recovery",
    description:
      "Half-finished subdivisions sit idle and regional mortgage lenders are holding underwater loans. Parliament must decide how to clear bad real-estate debt without freezing construction for a decade.",
    options: [
      opt(
        "bad_bank_vehicle",
        "Ring-Fence Distressed Mortgages in a Resolution Trust",
        "Buy non-performing property loans at a discount so healthy banks resume lending and builders finish stalled homes. Costs 0.8% of GDP and cuts duration by 2 turns.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.04,
            "Bank balance sheets cleaned"
          ),
          fx("flat", "metric", "economy", "housing", 0.03, "Housing floor established"),
        ],
        { treasuryCostPctGdp: 0.008, durationReductionTurns: 2 }
      ),
      opt(
        "first_buyer_vouchers",
        "Launch First-Time Homebuyer Down-Payment Grants",
        "Help working families purchase unsold inventory and restart construction employment. Costs 0.5% of GDP.",
        [
          fx("flat", "approval", "youthVoters", "overall", 0.04, "Young families enter ownership"),
          fx("flat", "metric", "economy", "unemployment", -0.01, "Builders resume work"),
        ],
        { treasuryCostPctGdp: 0.005 }
      ),
      opt(
        "tighten_lending_rules",
        "Enforce Strict Loan-to-Value Caps Going Forward",
        "Allow foreclosures to clear while banning speculative zero-down lending permanently.",
        [
          fx("flat", "approval", "reformers", "overall", 0.03, "Reckless lending curbed"),
          fx("flat", "metric", "economy", "housing", -0.02, "Tighter credit slows price rebound"),
        ]
      ),
    ],
    outcomeMessage:
      "Distressed property inventories are clearing, mortgage underwriting has stabilized, and construction crews are returning to stalled sites.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "consumerConfidence", 0.02, "Housing market bottoms out"),
    ],
  },

  labor_strikes: {
    title: "Tripartite wage & productivity pact",
    description:
      "Picket lines have rattled rail and manufacturing hubs. Union federations and employer chambers are at the table, looking to the government to anchor a multi-year labor accord.",
    options: [
      opt(
        "tripartite_wage_accord",
        "Broker Multi-Year Wage & Productivity Pact",
        "Tie staged wage raises to productivity benchmarks and co-fund workplace training grants. Costs 0.35% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "approval", "workers", "overall", 0.035, "Fair multi-year wage deal"),
          fx("flat", "approval", "business", "overall", 0.02, "Predictable labor peace"),
          fx("flat", "metric", "economy", "inflation", -0.005, "Wage-price spiral contained"),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 2 }
      ),
      opt(
        "public_sector_settlement",
        "Settle Public-Sector Claims & Leave Private Talks Free",
        "End transit and public-service disruptions quickly by meeting core civil-service demands. Costs 0.4% of GDP and cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.025,
            "Commuter rail and schools reopen"
          ),
          fx("flat", "approval", "workers", "overall", 0.03, "Public unions satisfied"),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 1 }
      ),
      opt(
        "essential_service_law",
        "Enact Minimum-Service Rules for Rail & Energy",
        "Require skeletal operations during essential-sector strikes to shield the wider economy.",
        [
          fx("flat", "approval", "business", "overall", 0.03, "Freight corridors protected"),
          fx("flat", "approval", "workers", "overall", -0.04, "Unions condemn strike curbs"),
        ]
      ),
    ],
    outcomeMessage:
      "Picket lines have folded, rail timetables are back to full frequency, and factory shifts are catching up on backlogged orders.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "consumerConfidence", 0.02, "Normal services resume"),
    ],
  },

  debt_default_contagion: {
    title: "Sovereign bond firewall & banking stress tests",
    description:
      "Contagion spreads through fear faster than through balance sheets. Domestic banks are hoarding cash and refusing to roll over interbank credit until regulators prove who holds exposed sovereign debt.",
    options: [
      opt(
        "transparent_stress_tests",
        "Publish Full Bank Exposure Audits & Liquidity Backstop",
        "Force immediate disclosure of sovereign holdings and open a collateralized central-bank liquidity window. Costs 0.5% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.05, "Interbank freeze broken"),
          fx("flat", "approval", "business", "overall", 0.03, "Credit lines reopen"),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 2 }
      ),
      opt(
        "regional_stability_compact",
        "Co-Sponsor Regional Debt-Restructuring Framework",
        "Coordinate orderly haircuts with creditor clubs to prevent disorderly cross-border defaults. Cuts duration by 1 turn.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.03,
            "Orderly restructuring rules"
          ),
          fx("flat", "approval", "government", "overall", 0.02, "Statesmanlike crisis diplomacy"),
        ],
        { durationReductionTurns: 1 }
      ),
      opt(
        "ringfence_domestic_banks",
        "Ring-Fence Domestic Depositors & Freeze Foreign Exposures",
        "Cap domestic bank exposure to distressed foreign debt without committing treasury rescue funds.",
        [
          fx(
            "flat",
            "approval",
            "base",
            "overall",
            0.025,
            "Taxpayers kept out of foreign bailouts"
          ),
          fx("flat", "metric", "economy", "exports", -0.015, "Regional trade credit tightens"),
        ]
      ),
    ],
    outcomeMessage:
      "Sovereign bond spreads have narrowed off their panic peaks and domestic interbank lending is functioning smoothly again.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "investorConfidence", 0.02, "Contagion contained"),
    ],
  },

  supply_chain_disruption: {
    title: "Industrial bottlenecks & freight corridor pact",
    description:
      "Container queues are slowly moving, but factories are still rationing key parts and warning that just-in-time logistics broke under stress.",
    options: [
      opt(
        "freight_corridor_surge",
        "Fund 24/7 Port-to-Rail Corridors & Customs Fast-Track",
        "Subsidize overnight freight shifts and emergency customs clearance to flush the backlog quickly. Costs 0.4% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "economy", "inflation", -0.01, "Shipping surcharges drop"),
          fx("flat", "metric", "economy", "consumerConfidence", 0.025, "Store shelves refill"),
        ],
        { treasuryCostPctGdp: 0.004, durationReductionTurns: 2 }
      ),
      opt(
        "domestic_supplier_credits",
        "Offer Tax Credits for Diversified Domestic Suppliers",
        "Incentivize manufacturers to qualify backup domestic and allied component vendors. Costs 0.5% of GDP.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.03, "Resilient supply chains"),
          fx(
            "flat",
            "approval",
            "business",
            "overall",
            0.03,
            "Manufacturers back supplier credits"
          ),
        ],
        { treasuryCostPctGdp: 0.005 }
      ),
      opt(
        "suspend_freight_curfews",
        "Lift Trucking & Warehouse Operating Curfews",
        "Remove regulatory caps on delivery hours and container stacking without new federal spending.",
        [
          fx("flat", "metric", "economy", "gdp", 0.005, "Freight clears faster"),
          fx("flat", "approval", "workers", "overall", -0.02, "Drivers stretched by long shifts"),
        ]
      ),
    ],
    outcomeMessage:
      "Container backlogs have cleared, component lead times are normalizing, and factories are running full schedules again.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "inflation", -0.008, "Logistics costs normalize"),
    ],
  },

  tech_bubble_burst: {
    title: "Venture fallout & R&D preservation",
    description:
      "Hundreds of over-leveraged startups have folded, dragging down commercial office rents and tech-hub employment. Research labs fear a lost decade if productive engineering talent scatters.",
    options: [
      opt(
        "applied_rd_grants",
        "Redirect Displaced Talent Into Public R&D & Energy Tech",
        "Expand national research grants and clean-industry procurement to absorb laid-off engineers. Costs 0.5% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "economy", "unemployment", -0.01, "High-skill talent retained"),
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.025,
            "Productive innovation backed"
          ),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 1 }
      ),
      opt(
        "disclosure_reform",
        "Tighten Listing Disclosures & Accounting Rules",
        "Crack down on inflated private valuations and opaque venture debt to rebuild retail investor trust.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.035, "Market integrity restored"),
          fx("flat", "approval", "reformers", "overall", 0.03, "Stronger financial oversight"),
        ]
      ),
      opt(
        "creative_destruction",
        "Let Valuations Reset Without Intervention",
        "Allow unprofitable firms to liquidate cleanly so capital flows back to cash-generating industries.",
        [
          fx("flat", "metric", "economy", "gdp", 0.004, "Capital reallocates cleanly"),
          fx(
            "flat",
            "approval",
            "urbanCommunities",
            "overall",
            -0.02,
            "Tech hubs absorb layoff wave"
          ),
        ]
      ),
    ],
    outcomeMessage:
      "Speculative valuations have washed out, surviving technology firms have shifted to profitable operations, and equity markets have found a floor.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "investorConfidence", 0.02, "Tech sector stabilizes"),
    ],
  },

  extreme_heat: {
    title: "Urban canopy & heat-health resilience",
    description:
      "Emergency rooms are still busy and outdoor workers are demanding permanent heat protections before the next summer peak arrives.",
    options: [
      opt(
        "cooling_infrastructure",
        "Fund Urban Shade, Cool Pavements & Clinic Surge",
        "Co-fund municipal tree canopies, splash pads, and backup hospital chillers across heat-prone districts. Costs 0.35% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "metric", "publicsafety", "confidence", 0.04, "Communities prepared for heat"),
          fx("flat", "approval", "urbanCommunities", "overall", 0.03, "Cooler neighborhoods"),
        ],
        { treasuryCostPctGdp: 0.0035, durationReductionTurns: 1 }
      ),
      opt(
        "grid_peaker_support",
        "Reinforce Regional Substations & Cooling Tariffs",
        "Upgrade overloaded neighborhood transformers and cap summer residential power rates. Costs 0.25% of GDP.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.04, "Transformers hold under load"),
          fx("flat", "approval", "workers", "overall", 0.025, "Summer power bills capped"),
        ],
        { treasuryCostPctGdp: 0.0025 }
      ),
      opt(
        "voluntary_work_guidance",
        "Publish Employer Heat Advisories",
        "Encourage flexible summer hours without mandating capital spending.",
        [fx("flat", "approval", "government", "overall", -0.02, "Critics want binding protections")]
      ),
    ],
    outcomeMessage:
      "Temperatures have broken, regional power grids are back to normal margins, and municipalities have adopted permanent heat-wave protocols.",
    outcomeEffects: [fx("flat", "metric", "infrastructure", "power", 0.02, "Grid load eases")],
  },

  power_grid_failure: {
    title: "Grid modernization & blackout inquiry",
    description:
      "An engineering inquiry found deferred substation maintenance and brittle regional tie-lines. Voters are furious over spoiled food, dark hospitals, and stalled factories.",
    options: [
      opt(
        "national_grid_upgrade",
        "Launch National Grid Modernization & Storage Program",
        "Replace aging trunk transformers, bury vulnerable feeders, and add regional battery reserves. Costs 0.6% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "infrastructure", "power", 0.08, "Grid reliability rebuilt"),
          fx("flat", "metric", "economy", "unemployment", -0.008, "Electrical crews hired"),
        ],
        { treasuryCostPctGdp: 0.006, durationReductionTurns: 2 }
      ),
      opt(
        "utility_penalties",
        "Fine Negligent Utilities & Mandate Automatic Customer Rebates",
        "Claw back executive bonuses and require utilities to credit households automatically after prolonged outages.",
        [
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.035,
            "Voters cheer utility accountability"
          ),
          fx("flat", "approval", "business", "overall", -0.03, "Utilities face earnings hit"),
        ]
      ),
      opt(
        "private_microgrids",
        "Deregulate Private Industrial & Hospital Microgrids",
        "Let factories, campuses, and municipalities build independent backup generation without utility vetoes.",
        [
          fx(
            "flat",
            "metric",
            "infrastructure",
            "power",
            0.04,
            "Distributed backup capacity grows"
          ),
          fx("flat", "approval", "business", "overall", 0.03, "Firms secure reliable power"),
        ]
      ),
    ],
    outcomeMessage:
      "Regional transmission links are synchronized, backup generation is standing down, and power reliability has returned to safe operating bands.",
    outcomeEffects: [fx("flat", "metric", "infrastructure", "power", 0.04, "Grid stabilized")],
  },

  water_crisis: {
    title: "Watershed restoration & treatment overhaul",
    description:
      "Rationing bought time, but aging filtration plants and overdrawn rivers remain vulnerable. Cities and agricultural basins need a long-term supply compact.",
    options: [
      opt(
        "treatment_and_storage",
        "Build Regional Desalination, Filtration & Storage",
        "Invest in modern water treatment plants, expanded reservoirs, and leak-free distribution pipes. Costs 0.5% of GDP and cuts duration by 2 turns.",
        [
          fx("flat", "metric", "infrastructure", "damage", -0.05, "Water infrastructure rebuilt"),
          fx(
            "flat",
            "metric",
            "economy",
            "foodPrices",
            -0.02,
            "Reliable water steadies food costs"
          ),
        ],
        { treasuryCostPctGdp: 0.005, durationReductionTurns: 2 }
      ),
      opt(
        "basin_conservation_law",
        "Enforce Strict Industrial & Agricultural Conservation",
        "Mandate closed-loop industrial cooling and water-efficient crop allocations across the basin.",
        [
          fx("flat", "approval", "reformers", "overall", 0.035, "Sustainable water stewardship"),
          fx("flat", "approval", "business", "overall", -0.025, "Higher water compliance costs"),
        ]
      ),
      opt(
        "regional_water_bonds",
        "Guarantee Municipal Water Bonds",
        "Back local utility borrowing so affected districts finance their own reservoir upgrades.",
        [fx("flat", "metric", "economy", "investorConfidence", 0.02, "Stable municipal financing")]
      ),
    ],
    outcomeMessage:
      "Reservoir levels are recovering, municipal water quality has passed full safety inspections, and emergency rationing notices have been lifted.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "foodPrices", -0.015, "Water and food costs ease"),
    ],
  },

  disinformation_crisis: {
    title: "Information resilience & media safeguards",
    description:
      "Viral falsehoods have eroded trust in elections, banks, and public health agencies. Legislators are torn between platform transparency mandates and fears of heavy-handed censorship.",
    options: [
      opt(
        "algorithm_transparency",
        "Mandate Algorithmic Transparency & Independent Fact-Checking",
        "Require platforms to disclose paid political amplification and fund independent civic journalism. Costs 0.15% of GDP and cuts duration by 1 turn.",
        [
          fx("flat", "approval", "government", "overall", 0.03, "Public trust gradually rebuilds"),
          fx("flat", "approval", "reformers", "overall", 0.04, "Press groups back transparency"),
        ],
        { treasuryCostPctGdp: 0.0015, durationReductionTurns: 1 }
      ),
      opt(
        "foreign_bot_crackdown",
        "Target Foreign Bot Networks & Illicit Ad Funding",
        "Focus strictly on foreign state-backed influence farms and dark-money ad networks while leaving domestic speech untouched.",
        [
          fx(
            "flat",
            "metric",
            "publicsafety",
            "confidence",
            0.035,
            "Foreign interference disrupted"
          ),
          fx("flat", "approval", "government", "overall", 0.025, "Broad bipartisan backing"),
        ]
      ),
      opt(
        "civic_literacy_only",
        "Fund Public Media Literacy Campaigns",
        "Avoid platform regulation entirely and invest in school and public-broadcast verification tools. Costs 0.1% of GDP.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "consumerConfidence",
            0.015,
            "Measured non-intrusive response"
          ),
        ],
        { treasuryCostPctGdp: 0.001 }
      ),
    ],
    outcomeMessage:
      "The coordinated disinformation wave has lost momentum, verified reporting has regained reach, and public nerves are steadying.",
    outcomeEffects: [
      fx("flat", "metric", "economy", "consumerConfidence", 0.02, "Public trust steadies"),
    ],
  },

  debt_ceiling_crisis: {
    title: "Permanent fiscal framework & borrowing reform",
    description:
      "Treasury auctions survived the brinkmanship, but rating agencies warn that recurring statutory standoffs will permanently raise the nation's borrowing costs unless the budget process is reformed.",
    options: [
      opt(
        "automatic_debt_rule",
        "Tie Borrowing Limit Automatically to Passed Budgets",
        "Eliminate separate debt-ceiling cliff votes whenever parliament approves a budget, ending recurring default theater. Cuts duration by 2 turns.",
        [
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            0.05,
            "Sovereign default risk removed"
          ),
          fx(
            "flat",
            "approval",
            "government",
            "overall",
            0.03,
            "Voters relieved by institutional fix"
          ),
        ],
        { durationReductionTurns: 2 }
      ),
      opt(
        "bipartisan_fiscal_commission",
        "Establish a Bipartisan Deficit-Reduction Commission",
        "Pair the borrowing extension with binding medium-term deficit targets across spending and revenue.",
        [
          fx("flat", "metric", "economy", "investorConfidence", 0.035, "Bond yields fall"),
          fx("flat", "approval", "business", "overall", 0.025, "Fiscal predictability welcomed"),
        ]
      ),
      opt(
        "short_term_extension",
        "Pass a Short-Term Extension & Keep Leverage",
        "Postpone the next borrowing deadline without changing statutory rules.",
        [
          fx("flat", "approval", "base", "overall", 0.02, "Fiscal hawks keep bargaining leverage"),
          fx(
            "flat",
            "metric",
            "economy",
            "investorConfidence",
            -0.02,
            "Markets price future standoff risk"
          ),
        ]
      ),
    ],
    outcomeMessage:
      "Treasury bill yields have normalized, federal contractors and workers are being paid on schedule, and rating agencies have affirmed a stable outlook.",
    outcomeEffects: [
      fx(
        "flat",
        "metric",
        "economy",
        "investorConfidence",
        0.025,
        "Sovereign borrowing stabilizes"
      ),
    ],
  },
};

/**
 * Enrich a single-stage core template with its bespoke Stage 2 aftermath node
 * and outcome text without mutating the original template object.
 */
export function withCoreFollowup(key: string, template: CrisisTemplate): CrisisTemplate {
  const spec = CORE_FOLLOWUP_BY_KEY[key];
  if (!spec || !template.interactionDefinition) return template;

  const tree = template.interactionDefinition.decisionTree;
  if (tree.some((node) => node.nodeId === "aftermath")) return template;

  const aftermathNode: CrisisDecisionNode = {
    nodeId: "aftermath",
    type: "choice",
    title: spec.title,
    description: spec.description,
    requiredRoles: ["headOfState"],
    timeLimitMinutes: null,
    options: spec.options,
  };

  const nextTree: CrisisDecisionNode[] = [];
  for (const node of tree) {
    if (node.nodeId === "terminal") {
      nextTree.push(aftermathNode);
      nextTree.push({
        ...node,
        outcomeMessage: node.outcomeMessage ?? spec.outcomeMessage,
        outcomeEffects:
          node.outcomeEffects && node.outcomeEffects.length > 0
            ? node.outcomeEffects
            : spec.outcomeEffects,
      });
      continue;
    }
    if (node.nodeId === "response" && node.options) {
      nextTree.push({
        ...node,
        options: node.options.map((o) =>
          o.nextNodeId === "terminal" ? { ...o, nextNodeId: "aftermath" } : o
        ),
      });
      continue;
    }
    nextTree.push(node);
  }

  return {
    ...template,
    interactionDefinition: {
      ...template.interactionDefinition,
      decisionTree: nextTree,
    },
  };
}
