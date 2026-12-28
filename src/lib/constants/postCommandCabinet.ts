/**
 * Titles and wording for Soviet-pattern cabinets from 1992 on.
 *
 * Russia and the former bloc keep one set of seat ids and effects for every era,
 * so saved ministers, settings and orders survive the change. Only what players
 * read moves: Gosplan's chair becomes a minister of economic development, the
 * Gosbank liaison answers for a central bank, and plan quotas become policy.
 */

export const POST_COMMAND_YEAR = 1992;

export type SeatWords = readonly [name: string, description: string];

export interface SeatText {
  /** Seat title. Omit when the older title still fits. */
  name?: string;
  department?: string;
  tier?: SeatWords;
  options?: Record<string, SeatWords>;
  region?: SeatWords;
  emergency?: SeatWords;
  orders?: Record<string, SeatWords>;
  /** Metric label replacements, keyed by metric id. */
  metrics?: Record<string, string>;
}

const HEAD_OF_GOVERNMENT: SeatText = {
  name: "Prime Minister",
  department: "Office of the Prime Minister",
  tier: [
    "Cabinet Posture",
    "Set how the cabinet deals with the regions. Central control drives delivery at the cost of trust; regional freedom does the reverse.",
  ],
  options: {
    devolution: [
      "Regional Latitude",
      "Loosen central direction. Trust rises; delivery of industrial policy slips.",
    ],
    centralization: [
      "Central Control",
      "Direct the regions from the capital. Delivery sharpens; trust erodes.",
    ],
  },
  orders: {
    council_authority_campaign: [
      "Government Authority Campaign",
      "Make the public case for the government's program across the regions.",
    ],
    ministerial_discipline_drive: [
      "Ministry Performance Review",
      "Audit ministry reporting and tighten coordination across the cabinet.",
    ],
  },
};

export const POST_COMMAND_SEAT_TEXT: Readonly<Record<string, SeatText>> = {
  premier: HEAD_OF_GOVERNMENT,
  generalSecretary: HEAD_OF_GOVERNMENT,
  firstSecretary: HEAD_OF_GOVERNMENT,
  // Yugoslavia's cabinet is led by its president, who keeps the title.
  president: { ...HEAD_OF_GOVERNMENT, name: undefined, department: "Office of the President" },
  first_deputy_premier: {
    name: "First Deputy Prime Minister",
    department: "Cabinet Office",
    tier: [
      "Coordination Priority",
      "Choose what the deputy prime minister pushes across the ministries: output, or clean administration.",
    ],
    options: { balanced: ["Balanced", "Coordinate the ministries evenly."] },
    orders: {
      plan_coordination_push: [
        "Investment Coordination Push",
        "Bring the economic ministries together to clear bottlenecks and pull hiring forward.",
      ],
      cadre_review: [
        "Senior Appointments Review",
        "Review ministry appointments for competence, cutting graft and steadying confidence.",
      ],
    },
  },
  minister_of_foreign_affairs: {
    tier: [
      "Diplomatic Line",
      "Set the country's posture abroad. Détente opens trade at the cost of prestige at home; confrontation does the reverse.",
    ],
    options: {
      coexistence: ["Steady Relations", "Hold the standing line."],
      confrontation: ["Confrontation", "Press the country's claims. Pride rises; trade narrows."],
    },
    orders: {
      diplomatic_offensive: [
        "Diplomatic Offensive",
        "Open simultaneous negotiations abroad to widen trade access and raise the country's standing.",
      ],
      peace_congress: [
        "International Summit",
        "Host an international summit, lifting national pride and public confidence.",
      ],
    },
  },
  minister_of_defence: {
    tier: [
      "Force Posture",
      "Set the standing posture of the armed forces. Mobilization buys readiness with labor drawn out of the economy.",
    ],
    region: ["Military District Focus", "Concentrate garrisons and civil defense in one region."],
    emergency: [
      "Emergency Mobilization",
      "Call up the reserves in one region under acute threat, sharply raising readiness and confidence.",
    ],
    orders: {
      readiness_exercise: [
        "Readiness Exercise",
        "Run nationwide exercises, raising military readiness and public confidence in defense.",
      ],
      frontier_reinforcement: [
        "Border Reinforcement",
        "Reinforce the border districts, hardening the frontier.",
      ],
    },
  },
  minister_of_finance: {
    tier: [
      "Budget Discipline",
      "Set the Ministry's budget stance. Expansion speeds up output and hiring at the cost of price pressure; retrenchment cools costs but slows growth.",
    ],
    options: {
      retrenchment: ["Retrenchment", "Tighten spending. Costs ease, but growth and hiring slow."],
      planned: ["Balanced Budget", "Hold spending to the budget."],
      expansion: [
        "Expansion",
        "Speed up public financing. Output and hiring improve; prices run hotter.",
      ],
    },
    region: [
      "Regional Financing Priority",
      "Direct financing to one region, lifting growth and hiring there.",
    ],
    emergency: [
      "Emergency Economic Support",
      "Send emergency support to a region under acute economic stress, sharply lifting output and employment for one window.",
    ],
    orders: {
      turnover_tax_adjustment: [
        "Sales Tax Adjustment",
        "Lower sales tax on everyday goods, easing household costs for a period.",
      ],
      plan_financing_surge: [
        "Public Investment Surge",
        "Release reserve financing to industry, lifting output and hiring.",
      ],
    },
  },
  minister_of_internal_affairs: {
    tier: [
      "Internal Security Posture",
      "Set how hard the police press. Repression buys order at the cost of civil liberties.",
    ],
    options: {
      thaw: ["Light Touch", "Ease policing. Liberties widen; crime creeps up."],
      routine: ["Routine Policing", "Keep the standing posture."],
      crackdown: ["Crackdown", "Press the police hard. Crime falls; liberties narrow."],
    },
    region: [
      "Police Concentration",
      "Concentrate police strength in one region, cutting crime there.",
    ],
    emergency: [
      "State of Emergency",
      "Impose emergency powers in one region, sharply cutting crime at a cost to civil liberties.",
    ],
    orders: {
      public_order_sweep: [
        "Public Order Sweep",
        "Deploy the police in force, cutting crime and steadying public confidence.",
      ],
      internal_passport_audit: [
        "Registration Audit",
        "Audit residence and workplace registration, cutting corruption and violent crime.",
      ],
    },
  },
  chairman_of_gosplan: {
    name: "Minister of Economic Development",
    department: "Ministry of Economic Development",
    tier: [
      "Development Emphasis",
      "Weight development policy between heavy industry and consumer goods.",
    ],
    options: {
      group_b: [
        "Consumer Goods Priority",
        "Favor consumer goods. Household costs ease; industrial output slows.",
      ],
      balanced_plan: ["Balanced Development", "Favor neither side."],
      group_a: [
        "Heavy Industry Priority",
        "Favor heavy industry. Competitiveness rises; household costs climb.",
      ],
    },
    region: ["Priority Development Region", "Name one region a priority for development."],
    emergency: [
      "Emergency Development Aid",
      "Move development funds to one region in crisis, sharply lifting output and delivery.",
    ],
    orders: {
      plan_revision: [
        "Development Strategy Review",
        "Reopen the development strategy, sharpening delivery and lifting productivity.",
      ],
      shock_work_campaign: [
        "National Production Drive",
        "Launch a nationwide production drive. Output and hiring surge.",
      ],
    },
  },
  gosbank_liaison: {
    name: "Cabinet Liaison to the Central Bank",
    department: "Central Bank",
    metrics: { interestRate: "Central Bank Rate" },
    tier: [
      "Credit Policy",
      "Set the government's line on credit. Loose credit funds growth faster but builds price pressure; tight credit cools prices at the cost of output.",
    ],
    options: {
      tight_credit: [
        "Tight Credit",
        "Restrict business credit. Price pressure eases; output slows.",
      ],
      plan_neutral: ["Neutral", "Leave credit conditions as they are."],
      loose_credit: ["Loose Credit", "Expand business credit. Output rises; prices pressure up."],
    },
    orders: {
      enterprise_credit_release: [
        "Business Credit Release",
        "Release working-capital credit to businesses, lifting growth and investment.",
      ],
    },
  },
  minister_of_foreign_trade: {
    tier: [
      "Trade Posture",
      "Direct foreign trade policy. An export drive earns growth abroad but tightens goods at home; protection insulates prices at the cost of growth.",
    ],
    options: {
      autarky: ["Protection", "Limit foreign trade. Prices insulate; growth slows."],
      managed_exchange: ["Managed Trade", "Keep trade policy steady."],
      export_drive: ["Export Drive", "Push exports. Growth accelerates; goods at home tighten."],
    },
    region: ["Export Zone Designation", "Designate one region as an export production zone."],
    orders: {
      hard_currency_drive: [
        "Export Earnings Drive",
        "Push raw-material exports, improving the trade balance.",
      ],
      technology_import_programme: [
        "Technology Import Program",
        "Buy foreign industrial equipment, raising manufacturing competitiveness and productivity.",
      ],
    },
  },
  minister_of_internal_trade: {
    name: "Minister of Trade and Consumer Affairs",
    department: "Ministry of Trade and Consumer Affairs",
    tier: [
      "Domestic Market Priority",
      "Set who domestic market policy favors. Consumer priority eases household costs but softens industrial hiring; producer priority does the reverse.",
    ],
    options: {
      producer_priority: [
        "Producer Priority",
        "Favor industry. Household costs rise; hiring strengthens.",
      ],
      plan_allocation: ["Even Handed", "Favor neither side."],
      consumer_priority: [
        "Consumer Priority",
        "Favor household goods. Costs ease; industrial hiring softens.",
      ],
    },
    region: ["Supply Priority Region", "Put one region first for consumer supply."],
    emergency: [
      "Emergency Goods Airlift",
      "Airlift consumer stocks into one region facing acute shortage, sharply cutting costs.",
    ],
    orders: {
      retail_network_expansion: [
        "Retail Expansion Program",
        "Support new shops, adding jobs and easing shortages.",
      ],
    },
  },
  minister_of_agriculture: {
    tier: [
      "Farm Purchasing",
      "Set how much food the state buys from farms at set prices. Heavy buying feeds the cities cheaply but saps rural output; light buying does the reverse.",
    ],
    options: {
      light_quotas: ["Light Purchasing", "Buy less. Rural output improves; urban costs rise."],
      standard_quotas: ["Standard Purchasing", "Buy at the usual level."],
      heavy_quotas: ["Heavy Purchasing", "Buy more. Urban costs ease; rural output slips."],
    },
    region: [
      "Agricultural Priority Region",
      "Direct machinery and fertilizer support to one region's farms.",
    ],
    emergency: [
      "Emergency Grain Release",
      "Release state grain reserves to one region facing shortage, sharply cutting food insecurity.",
    ],
    orders: {
      procurement_price_rise: [
        "Farm Price Support",
        "Raise what the state pays farms, cutting food insecurity at some cost to prices.",
      ],
    },
  },
  minister_of_machine_building: {
    name: "Minister of Industry and Energy",
    department: "Ministry of Industry and Energy",
    tier: [
      "Industrial Output Setting",
      "Set how hard heavy industry is driven. Extra output comes with dirtier air.",
    ],
    options: {
      quota: ["Normal Output", "Run at a normal pace."],
      overfulfilment: [
        "Maximum Output",
        "Drive heavy industry flat out. Output rises; air worsens.",
      ],
    },
    region: [
      "Industrial Concentration",
      "Site new industrial capacity in one region: hiring and competitiveness rise, air worsens.",
    ],
    emergency: [
      "Emergency Production Order",
      "Put plants in one region on emergency shifts. Output surges; the air pays for it.",
    ],
    orders: {
      combine_output_drive: [
        "Industrial Output Drive",
        "Drive heavy industry hard: competitiveness and hiring rise, air quality suffers.",
      ],
      machine_tool_retooling: [
        "Factory Modernization",
        "Retool factories, lifting productivity and delivery of industrial policy.",
      ],
    },
  },
  minister_of_railways: {
    name: "Minister of Transport",
    department: "Ministry of Transport",
    tier: [
      "Network Priority",
      "Set what the network carries first. Freight priority serves industry; passenger service serves households.",
    ],
    options: {
      freight_priority: [
        "Freight Priority",
        "Clear the line for freight. Efficiency rises; transit suffers.",
      ],
    },
    region: [
      "Line Modernization Priority",
      "Concentrate track and rolling-stock investment in one region.",
    ],
    emergency: [
      "Emergency Line Repair",
      "Rush repair crews to one region's network after a failure, sharply restoring efficiency.",
    ],
    orders: {
      freight_priority_order: [
        "Freight Priority Order",
        "Give freight priority on the network, closing the infrastructure gap.",
      ],
    },
  },
  minister_of_culture: {
    tier: [
      "Cultural Policy",
      "Set how closely the state directs culture. A liberal line builds participation; a patriotic line builds pride.",
    ],
    options: {
      liberal: [
        "Liberal Line",
        "Step back from cultural direction. Participation and cohesion rise; pride slips.",
      ],
      supervised: ["Standing Policy", "Keep cultural policy as it is."],
      orthodox: [
        "Patriotic Line",
        "Direct culture toward national themes. Pride rises; participation narrows.",
      ],
    },
    region: ["Cultural Investment Priority", "Build cultural centers in one region."],
    emergency: [
      "National Unity Campaign",
      "Run a public campaign in one region, sharply lifting cohesion and pride.",
    ],
    orders: {
      mass_literacy_campaign: [
        "Reading and Literacy Campaign",
        "Run a nationwide literacy drive through libraries and cultural centers.",
      ],
      cultural_festival: [
        "National Cultural Festival",
        "Stage a national festival, building cohesion and national pride.",
      ],
    },
  },
  minister_of_health: {
    options: { standard_service: ["Standard Service", "Fund both evenly."] },
    region: ["Health District Priority", "Concentrate physicians and clinics in one region."],
    emergency: [
      "Epidemic Response",
      "Deploy mobile medical teams to one region in an outbreak, sharply cutting deaths.",
    ],
    orders: {
      sanitation_campaign: [
        "Vaccination Campaign",
        "Run a nationwide vaccination and hygiene drive, cutting preventable deaths.",
      ],
    },
  },
  minister_of_higher_education: {
    name: "Minister of Science and Higher Education",
    department: "Ministry of Science and Higher Education",
    tier: [
      "University Intake",
      "Weight university intake between broad enrollment and narrow technical specialization.",
    ],
    options: {
      mass_intake: ["Broad Intake", "Widen enrollment. Enrollment rises; average skill dilutes."],
      standard_intake: ["Standard Intake", "Keep intake as it is."],
      technical_specialization: [
        "Technical Specialization",
        "Narrow intake to technical fields. Skill rises; enrollment falls.",
      ],
    },
    region: ["University Siting Priority", "Site new technical universities in one region."],
    emergency: [
      "Emergency Training Program",
      "Run an accelerated technical training program in one region, sharply lifting skill.",
    ],
    orders: {
      technical_cadre_intake: [
        "Technical Training Intake",
        "Expand technical intake, building workforce skill.",
      ],
      research_priority_order: [
        "Research Priority Order",
        "Direct research toward national priorities, lifting productivity and test performance.",
      ],
    },
  },
  director_of_intelligence: {
    name: "Director of the Security Service",
    department: "Security Service",
  },
};
