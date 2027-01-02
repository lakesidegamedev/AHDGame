import type { PrimaryMetricDefinition } from "./catalog";
import type { ObservationStatus } from "./rules/openingObservation";

const PLAYER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "01": "The share of working-age people actively looking for a job. Hiring, layoffs, open roles, and how quickly workers find matches all move this rate.",
  "02": "How much a typical household's annual income can actually buy after adjusting for local consumer prices. Higher purchasing power means families can afford more goods and services.",
  "03": "The share of residents struggling to afford basic needs relative to typical national living standards. Jobs, wages, living costs, and household relief programs drive this rate.",
  "04": "How unevenly income is spread across households and regions on a 0 to 100 Gini scale. Lower scores mean a more equal distribution; higher scores mean a wider gap between top and bottom earners.",
  "05": "The annual pace at which the real economy is expanding or shrinking after stripping out inflation. Steady growth matters more than a short rebound after a downturn.",
  "06": "Annual growth in real economic output produced per hour worked. Better workforce skills, modern equipment, research, and reliable infrastructure raise productivity over time.",
  "07": "The annual pace of consumer price inflation across the economy. Low, steady inflation keeps prices predictable, while runaway inflation or falling prices both hurt households and businesses.",
  "08": "Annual commodity exports minus imports as a share of national GDP. Positive numbers mean a trade surplus; negative numbers mean the country imports more goods than it exports.",
  "09": "Government revenue minus total spending and debt interest as a share of GDP. Positive values indicate a budget surplus, while negative values indicate a deficit.",
  "10": "Total public debt compared with one year of national economic output. Interest rates, economic growth, and annual deficits determine how heavy this debt is to carry.",
  "11": "The share of students who finish high school or equivalent secondary education. School funding, teacher numbers, attendance, and dropout support shape this rate.",
  "12": "How well students master core subjects by the end of secondary school, shown on a comparable national index. Higher scores reflect stronger classroom results.",
  "13": "The practical job skills available across working-age adults, from literacy to trades and technical training. Apprenticeships, retraining, and vocational schools build this score.",
  "14": "The share of eligible young adults enrolled in universities, colleges, or higher technical training. Tuition costs, available seats, and student aid drive enrollment.",
  "15": "How well the country conducts useful research and turns discoveries into new technology and industry. Skilled researchers, labs, funding, and universities all contribute.",
  "16": "The share of residents who have health coverage and can actually reach local doctors and clinics. Paper eligibility alone does not count when providers are missing.",
  "17": "How easily ordinary households can pay for medical care after premiums, fees, and medicine costs. Higher scores mean fewer families skip care or face medical debt.",
  "18": "How long patients wait to receive needed medical treatment. Doctor and nurse staffing, hospital beds, clinic capacity, and referral backlogs drive wait times.",
  "19": "Annual deaths per 100,000 residents that timely, effective medical care could have avoided. Strong primary care, faster treatment, and chronic disease management bring this down.",
  "20": "Average years a newborn is expected to live given current age-by-age health and mortality rates. Health care, safety, living standards, and major health crises all move it over time.",
  "21": "How easily residents can get timely mental-health care when they need it. Specialist staffing, local clinics, wait times, and community programs shape this score.",
  "22": "The safety, availability, and quality of care for older residents. Care staffing, facility capacity, funding, and an aging population all affect how well seniors are supported.",
  "23": "How ready the country is to detect and contain disease outbreaks and health emergencies. Trained staff, labs, disease monitoring, and emergency stockpiles build readiness.",
  "24": "How heavy housing costs are relative to household income, including rent, mortgages, and housing aid. Lower values mean families spend less of their paycheck just keeping a roof over their heads.",
  "25": "Annual growth in completed, usable homes across the country or region. New construction, building permits, available land, and construction capacity drive supply.",
  "26": "The safety and physical quality of highways, local roads, and bridges. Ongoing maintenance, completed repairs, and tackling backlogs raise this score.",
  "27": "How many residents can easily reach reliable public transport for daily travel. Route coverage, service frequency, travel times, and upkeep all matter.",
  "28": "The share of households with affordable, reliable communications access for the era. Network reach, rural coverage, uptime, and service prices determine the score.",
  "29": "How reliably households receive clean, safe drinking water. Treatment standards, pipe upkeep, contamination control, and outage prevention determine this score.",
  "30": "The share of time electricity stays on without blackouts or grid failures. Power reserves, transmission lines, and routine grid maintenance keep power steady.",
  "31": "Reported violent offenses per 100,000 residents. Policing effectiveness, economic conditions, and local safety programs influence this rate.",
  "32": "Reported property and other nonviolent offenses per 100,000 residents. Tracking it separately from violent crime keeps theft and fraud trends clear.",
  "33": "The number of people held in prison or jail per 100,000 residents. Crime levels, sentencing rules, diversion programs, and prison capacity all shape this number.",
  "34": "The share of released prisoners who reoffend within the tracked follow-up window. Job training, housing stability, and rehabilitation programs help lower repeat offenses.",
  "35": "How clean the air is where residents actually live and breathe. Industrial emissions, traffic pollution, weather, and clean-air enforcement drive this score.",
  "36": "Annual greenhouse-gas emissions per resident across power, transport, industry, agriculture, and traded goods. Lower emissions reflect a cleaner energy and industrial mix.",
  "37": "The share of electricity generated from renewable sources like wind, solar, and hydro. Clean-power capacity, grid storage, and actual generation determine this share.",
  "38": "How well communities withstand and recover from floods, storms, and natural disasters. Protective infrastructure, local preparedness, and emergency response build resilience.",
  "39": "The share of land under effective habitat and wildlife protection. Both the amount of protected land and how well it is managed count toward the score.",
  "40": "How much chance residents have to move up the economic ladder over their lives and across generations. Strong schools, fair job access, and regional opportunity lift mobility.",
  "41": "Residents without stable housing per 10,000 people, counting both sheltered and unsheltered individuals. High rents, weak safety nets, and low shelter capacity drive this rate up.",
  "42": "The share of households that struggle to afford enough nutritious food. Grocery prices, household earnings, nutrition aid, and local store access shape this rate.",
  "43": "How strongly different communities and groups trust and cooperate with each other. Fair opportunity, local inclusion, and low civil unrest strengthen cohesion.",
  "44": "How actively residents join community life outside elections through volunteering, clubs, and local groups. High civic activity reflects strong neighborhood engagement.",
  "45": "How equally people of all genders can access jobs, pay, education, safety, and public office. Smaller gaps in earnings and leadership raise this score.",
  "46": "How well immigrants and newcomers can find work, housing, language support, and community belonging. Clear legal rights and local services help newcomers contribute quickly.",
  "47": "How clearly the public can inspect budgets, contracts, and government decisions. Open disclosure, independent audits, and public records access build transparency.",
  "48": "The risk that public office is abused for private gain. Weak oversight and shady procurement raise risk, while tougher audits can briefly uncover more cases before driving corruption down.",
  "49": "Public confidence that government institutions are competent, fair, and credible. Reliable public services, clean governance, and sound finances build trust over time.",
  "50": "How strongly due process, privacy, free speech, and peaceful protest are protected in both law and daily practice. Independent courts and accountable policing uphold these rights.",
  "51": "The share of eligible citizens who cast a ballot in an election. Easy registration, ballot access, competitive races, and public enthusiasm drive turnout.",
  "52": "How freely journalists and news outlets can report without censorship, intimidation, or political interference. Strong legal protections and independent ownership keep the press free.",
  "53": "How heavily the public is exposed to false or deliberately misleading information. Media literacy, independent reporting, and lower polarization help limit its reach.",
  "54": "The annual pace at which population is growing or shrinking after counting births, deaths, and migration. Both rapid growth and steady decline carry economic tradeoffs.",
  "55": "The average number of children a woman is expected to have at current birth rates. Childcare access, housing costs, family support, and work balance shape family size.",
  "56": "The number of children and retirees for every 100 working-age adults. A higher number means a smaller workforce is supporting more dependents through taxes and care.",
  "57": "How quickly the armed forces can deploy and sustain capable units. Training, staffing, equipment upkeep, logistics, and steady defense funding determine readiness.",
  "58": "How well the country is protected against fuel-supply shocks and import cutoffs. Domestic output, strategic reserves, diverse suppliers, and storage lower supply risk.",
};

const WORLD_IMPACT_SUMMARIES: Readonly<Record<string, string>> = {
  "01": "Affects tax revenue, consumer spending, inflation, and voter approval.",
  "02": "Drives household retail demand, living standards, and voter mood.",
  "03": "Increases welfare demand, lowers consumer spending, and weighs on public trust.",
  "04": "Shapes consumer spending mix, social cohesion, and political polarization.",
  "05": "Drives business expansion, tax revenue, job creation, and credit confidence.",
  "06": "Lifts long-term wages, corporate margins, and sustainable economic growth.",
  "07": "Affects household purchasing power, central bank interest rates, and business costs.",
  "08": "Influences currency strength, domestic manufacturing demand, and trade sensitivity.",
  "09": "Determines borrowing needs, sovereign bond yields, and fiscal flexibility.",
  "10": "Affects interest costs, national credit rating, and room for future spending.",
  "11": "Shapes future workforce skill levels, youth employment, and long-term earnings.",
  "12": "Builds long-term worker productivity and competitiveness in skilled industries.",
  "13": "Boosts company productivity, high-skill margins, and economic growth.",
  "14": "Expands the pool of specialists for tech, finance, health, and research sectors.",
  "15": "Accelerates productivity growth, high-tech output, and industrial competitiveness.",
  "16": "Broader coverage lowers household medical costs and frees up consumer spending.",
  "17": "Protects family budgets from medical shocks and supports steady household spending.",
  "18": "Longer waits hurt workforce attendance, preventable mortality, and public satisfaction.",
  "19": "Lower preventable deaths improve life expectancy, workforce health, and public trust.",
  "20": "Shapes long-term population size, pension costs, and elder-care demand.",
  "21": "Supports worker productivity, family stability, and community wellbeing.",
  "22": "Reduces strain on working families and supports public confidence in social services.",
  "23": "Limits economic and human damage during epidemics and public-health crises.",
  "24": "High housing costs reduce household spending on other goods and slow state growth.",
  "25": "New homes ease rent and mortgage pressure and support construction employment.",
  "26": "Better roads lower freight and shipping costs across the state.",
  "27": "Connects more workers to jobs and boosts urban commercial activity.",
  "28": "Supports modern business operations, remote commerce, and service-sector growth.",
  "29": "Protects public health, lowers medical strain, and supports local livability.",
  "30": "Reliable power protects factory output and prevents grid crises.",
  "31": "Lower crime supports retail foot traffic, property values, and business margins.",
  "32": "Lower property crime protects business margins, insurance costs, and local investment.",
  "33": "Affects justice budgets, workforce participation, and local community stability.",
  "34": "Lower repeat offending cuts future crime rates and long-term justice costs.",
  "35": "Cleaner air lowers health costs, boosts worker attendance, and raises quality of life.",
  "36": "Shapes energy transition pressure, environmental standing, and climate risk.",
  "37": "Reduces fuel-import exposure and lowers long-term carbon emissions.",
  "38": "Reduces storm and disaster losses to homes, roads, factories, and public budgets.",
  "39": "Preserves ecosystems and balances conservation goals against land development.",
  "40": "Sustains workforce ambition, entrepreneurship, and long-term social stability.",
  "41": "Raises emergency service costs and reflects severe housing or income distress.",
  "42": "Hurts health and school outcomes and signals household budget stress.",
  "43": "Lowers unrest risk and helps governments pass reforms with broader public backing.",
  "44": "Strengthens local resilience, community trust, and democratic engagement.",
  "45": "Broadens labor-force participation, household income, and talent across industries.",
  "46": "Helps fill labor shortages, expands the tax base, and strengthens community cohesion.",
  "47": "Deters corruption, improves public trust, and boosts investor confidence.",
  "48": "Drains public budgets, distorts contracts, and erodes business and voter trust.",
  "49": "Shapes voter approval, civic stability, and public patience during hard reforms.",
  "50": "Anchors democratic health, institutional credibility, and public confidence.",
  "51": "Reflects voter engagement and shapes how representative election results are.",
  "52": "Supports public accountability, democratic health, and lower corruption risk.",
  "53": "High exposure fuels polarization, weakens public trust, and complicates crisis response.",
  "54": "Drives long-term consumer market size, labor supply, and housing demand.",
  "55": "Shapes future school demand, workforce growth, and long-run aging trends.",
  "56": "Higher dependency raises pension and healthcare spending per working taxpayer.",
  "57": "Shows armed-forces deployment readiness and boosts defense confidence.",
  "58": "Cushions energy-price shocks and supports industrial margins.",
};

const OWNER_LABELS: Readonly<Record<string, string>> = {
  labor: "Labor market",
  households: "Household finances",
  economy: "National economy",
  prices: "Consumer prices",
  trade: "Trade and industry",
  ledger: "National Treasury",
  schools: "Schools and secondary education",
  higher_education: "Higher education",
  research: "Research system",
  health: "Health system",
  cohorts: "Population and demographics",
  care: "Care services",
  public_health: "Public health system",
  housing: "Housing system",
  roads: "Road network",
  transit: "Public transport",
  communications: "Communications infrastructure",
  water: "Water services",
  grid: "Electricity grid",
  justice: "Justice system",
  environment: "Environmental conditions",
  energy: "Energy system",
  resilience: "Emergency resilience",
  land: "Land and conservation",
  society: "Social conditions",
  governance: "Public administration",
  perception: "Public opinion",
  rights: "Rights and liberties",
  elections: "Election system",
  media: "Media environment",
  defense: "Defense system",
};

const AGGREGATION_LABELS: Readonly<Record<string, string>> = {
  ratio: "Built from underlying people or events so larger regions carry their proper weight.",
  recompute: "Recalculated from national and regional figures rather than a simple average.",
  national: "Measured directly at the national level rather than averaged across regions.",
  weighted: "Weighted by population and local service volume.",
  asset_weighted: "Weighted by the amount of infrastructure in each region.",
  population_weighted: "Weighted by each region's population.",
  hazard_adjusted: "Weighted by each region's exposure to natural hazards.",
  area_weighted: "Weighted by each region's land area.",
  eligible_weighted: "Weighted by the number of eligible residents in each region.",
};

export function playerMetricDescription(metric: PrimaryMetricDefinition): string {
  return PLAYER_DESCRIPTIONS[metric.id] ?? metric.description;
}

/** Short plain-English summary of how this metric affects the game world. */
export function metricWorldImpactSummary(metricId: string): string | null {
  return WORLD_IMPACT_SUMMARIES[metricId] ?? null;
}

export function metricOwnerLabel(owner: string): string {
  return OWNER_LABELS[owner] ?? owner.replaceAll("_", " ");
}

export function metricRefreshLabel(refresh: string): string {
  switch (refresh) {
    case "1":
      return "Every turn";
    case "12":
      return "Every quarter (12 turns)";
    case "48":
      return "Every year (48 turns)";
    case "cohort":
      return "When a student or resident group completes its cycle";
    case "election":
      return "After each election";
    default:
      return "When new figures are published";
  }
}

/** National rollups report the oldest contributing regional observation. */
export function metricFreshnessLabel(
  turn: number | undefined,
  nationalRollup = false,
  refresh?: string
): string {
  if (turn === undefined) return "Last updated: not recorded";
  // Election-cadence metrics only change when an election is held.
  if (refresh === "election") return `From the election on turn ${turn}`;
  return nationalRollup ? `Oldest regional update: turn ${turn}` : `Last updated: turn ${turn}`;
}

/**
 * Outcome domain a metric is grouped and averaged under. Most follow their
 * storage path; military readiness is stored under governance but belongs
 * with energy security in the Security domain.
 */
export function metricDomainId(metric: Pick<PrimaryMetricDefinition, "id" | "path">): string {
  if (metric.id === "57") return "security";
  return metric.path.split(".")[0] ?? "other";
}

export function metricAggregationLabel(aggregation: string): string {
  return AGGREGATION_LABELS[aggregation] ?? "Combined from national and regional figures.";
}

export function metricDataBasis(status: ObservationStatus, nationalRollup: boolean): string {
  if (nationalRollup) return "Combined from current regional readings";
  switch (status) {
    case "observed":
      return "Recorded directly by the simulation";
    case "derived":
      return "Calculated from related game figures";
    case "proxy":
      return "Estimated from current game conditions";
    case "unavailable":
      return "No reading available yet";
  }
}

export function metricQualityLabel(status: ObservationStatus): string {
  switch (status) {
    case "observed":
      return "Direct reading";
    case "derived":
      return "Calculated";
    case "proxy":
      return "Provisional estimate";
    case "unavailable":
      return "Unavailable";
  }
}

export function metricQualityExplanation(status: ObservationStatus): string {
  switch (status) {
    case "observed":
      return "Tracked directly by the responsible simulation system each update.";
    case "derived":
      return "Calculated automatically from related economic, social, or budget figures.";
    case "proxy":
      return "Estimated from current world conditions until direct measurements accumulate.";
    case "unavailable":
      return "Not enough data has been recorded yet to report this figure.";
  }
}

/** Test seam ensuring every primary metric has authored player copy. */
export const playerMetricDescriptionIds = Object.freeze(Object.keys(PLAYER_DESCRIPTIONS));

export function metricDisplayUnit(unit: string): string {
  if (unit === "treatment-delay index, later median days" || unit === "treatment-delay index") {
    return "wait-time index (20 is the typical wait at start, 40 is twice as long)";
  }
  if (
    unit === "1991 country housing-burden index" ||
    unit === "country-relative housing-burden index"
  ) {
    return "housing-burden index (100 is the country's typical burden at start, 110 is 10% heavier)";
  }
  return unit.replace(/[\u2013\u2014]/g, "-");
}

export function metricHasPolicyPressure(metric: {
  policyPressure?: { combined: number } | null;
  temporaryActionEffect?: { favorableNormalizedPoints: number } | null;
  legislativeEffect?: { favorableNormalizedPoints: number } | null;
}): boolean {
  return (
    (metric.policyPressure?.combined ??
      (metric.temporaryActionEffect?.favorableNormalizedPoints ?? 0) +
        (metric.legislativeEffect?.favorableNormalizedPoints ?? 0)) !== 0
  );
}
