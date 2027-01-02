import type { PrimaryMetricDefinition } from "./catalog";
import type { ObservationStatus } from "./rules/openingObservation";

const PLAYER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "01": "The share of working-age people actively looking for a job.",
  "02": "What a typical household's annual income buys after local prices.",
  "03": "Share of residents unable to afford basic needs.",
  "04": "Income gap across households (0 to 100 Gini; lower is more equal).",
  "05": "Annual real economic growth after stripping out inflation.",
  "06": "Annual growth in real output produced per hour worked.",
  "07": "Annual pace of consumer price inflation.",
  "08": "Annual exports minus imports as a share of GDP.",
  "09": "Government revenue minus spending and interest as a share of GDP.",
  "10": "Public debt as a share of annual GDP.",
  "11": "Share of students who graduate high school.",
  "12": "Student mastery of core subjects by end of high school.",
  "13": "Practical trade, literacy, and technical skills across working adults.",
  "14": "Share of young adults enrolled in university or technical college.",
  "15": "Capacity to produce research and commercial technology.",
  "16": "Share of residents with health coverage and access to care.",
  "17": "How easily households afford premiums, fees, and medicine.",
  "18": "How long patients wait for needed medical treatment.",
  "19": "Annual deaths per 100,000 residents that timely care could prevent.",
  "20": "Average years a newborn is expected to live.",
  "21": "Access to timely mental-health care and local clinics.",
  "22": "Safety, staffing, and availability of senior care.",
  "23": "Readiness to detect and contain disease outbreaks.",
  "24": "Share of household income spent on rent and mortgages.",
  "25": "Annual growth in newly completed homes.",
  "26": "Physical condition of highways, local roads, and bridges.",
  "27": "Access to reliable daily public transit.",
  "28": "Share of households with reliable broadband or telecom access.",
  "29": "Reliability of clean, safe drinking water.",
  "30": "Share of time electricity stays on without outages.",
  "31": "Reported violent crimes per 100,000 residents.",
  "32": "Reported property and nonviolent crimes per 100,000 residents.",
  "33": "People held in prison or jail per 100,000 residents.",
  "34": "Share of released prisoners who reoffend.",
  "35": "Cleanliness of the air where residents live.",
  "36": "Annual greenhouse-gas emissions per resident.",
  "37": "Share of electricity generated from wind, solar, and hydro.",
  "38": "How well regions withstand and recover from storms and disasters.",
  "39": "Share of land under active habitat protection.",
  "40": "Chance for residents to climb the income ladder over time.",
  "41": "Residents without stable housing per 10,000 people.",
  "42": "Share of households struggling to afford enough food.",
  "43": "Trust and cooperation across communities.",
  "44": "Community participation in clubs, volunteering, and civic groups.",
  "45": "Equal access to jobs, pay, education, and office across genders.",
  "46": "How quickly newcomers find work, housing, and community ties.",
  "47": "Public visibility into budgets, contracts, and government decisions.",
  "48": "Risk that public office is abused for private gain.",
  "49": "Public confidence that government is fair and competent.",
  "50": "Protection of free speech, privacy, due process, and protest.",
  "51": "Share of eligible citizens who vote in elections.",
  "52": "Freedom of journalists to report without censorship or pressure.",
  "53": "Public exposure to false or misleading media.",
  "54": "Annual population growth from births, deaths, and migration.",
  "55": "Average children born per woman at current rates.",
  "56": "Children and retirees per 100 working-age adults.",
  "57": "How quickly armed forces can deploy and sustain operations.",
  "58": "Protection against fuel shortages and energy import cutoffs.",
};

const WORLD_IMPACT_SUMMARIES: Readonly<Record<string, string>> = {
  "01": "Tax revenue, retail spending, inflation, approval",
  "02": "Household retail demand, living standards, approval",
  "03": "Welfare demand, retail spending, crime, public trust",
  "04": "Spending mix, social cohesion, polarization",
  "05": "Tax base, business expansion, jobs, credit rating",
  "06": "Long-run wages, corporate margins, GDP growth",
  "07": "Purchasing power, interest rates, business costs",
  "08": "Currency strength, factory demand, trade exposure",
  "09": "Borrowing needs, bond yields, budget room",
  "10": "Debt interest, credit rating, fiscal headroom",
  "11": "Workforce skills, youth jobs, long-run earnings",
  "12": "Worker productivity, high-skill margins",
  "13": "Corporate margins, productivity, GDP growth",
  "14": "Tech, finance, health, and research labor pool",
  "15": "Productivity growth, high-tech margins, exports",
  "16": "Household retail demand, medical costs, approval",
  "17": "Household budgets, consumer demand, approval",
  "18": "Worker attendance, mortality, public satisfaction",
  "19": "Life expectancy, workforce health, public trust",
  "20": "Population size, pension outlays, elder-care demand",
  "21": "Worker productivity, retention, community stability",
  "22": "Family strain, senior wellbeing, approval",
  "23": "Outbreak losses, disaster resilience, public trust",
  "24": "Consumer goods demand, homelessness, state growth",
  "25": "Rent pressure, construction jobs, housing burden",
  "26": "State freight costs, delivery times, corp margins",
  "27": "Labor access, urban retail demand, commutes",
  "28": "Tech, finance, and media margins, remote commerce",
  "29": "Public health, compliance costs, livability",
  "30": "Factory uptime, grid crises, industrial margins",
  "31": "Retail foot traffic, shrink margins, cohesion",
  "32": "Retail margins, insurance costs, local demand",
  "33": "Justice budgets, labor supply, approval",
  "34": "Future crime rates, long-run justice spending",
  "35": "Health costs, worker attendance, approval",
  "36": "Climate risk, energy transition, industrial margins",
  "37": "Fuel import exposure, carbon emissions",
  "38": "Storm and disaster damage to output and budgets",
  "39": "Conservation standing, land availability",
  "40": "Entrepreneurship, talent pipeline, social stability",
  "41": "Emergency outlays, recidivism, public trust",
  "42": "Health outcomes, schooling, household stress",
  "43": "Unrest risk, crime, legislative stability",
  "44": "Local resilience, trust, civic engagement",
  "45": "Labor participation, household income, talent",
  "46": "Labor shortages, tax base, cohesion",
  "47": "Corruption risk, spending efficiency, investor trust",
  "48": "Corporate margins, budget waste, public trust",
  "49": "Voter approval, cohesion, civic participation",
  "50": "Press freedom, democratic standing, trust",
  "51": "Election turnout, representation",
  "52": "Disinformation risk, accountability, corruption",
  "53": "Polarization, public trust, crisis response",
  "54": "Consumer market size, labor supply, housing demand",
  "55": "Future school demand, labor growth, aging",
  "56": "Pension and healthcare cost per worker",
  "57": "Defense approval, military capability",
  "58": "Industrial margins, fuel-shock insulation, approval",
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
