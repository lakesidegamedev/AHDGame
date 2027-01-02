import {
  isUniversalTaxKey,
  universalTaxDescription,
  universalTaxDisplayLabel,
} from "@/lib/budget/rules/universalTaxes";

export function humanizeBudgetLineKey(key: string): string {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .trim()
    .replace(/^./, (char) => char.toUpperCase());
}

export const FEDERAL_SPENDING_FALLBACK_LABELS: Readonly<Record<string, string>> = {
  healthcare: "Healthcare",
  health: "Healthcare",
  defense: "Defense",
  socialSecurity: "Social Security",
  statePensions: "State Pensions",
  welfare: "Welfare & Safety Net",
  socialProtection: "Social Protection",
  incomeSecurity: "Income Security",
  veterans: "Veterans Affairs",
  justice: "Justice & Law Enforcement",
  scienceAndEnergy: "Science & Energy",
  housingAndAgriculture: "Housing & Agriculture",
  foreignAffairs: "Foreign Affairs",
  education: "Education",
  infrastructure: "Infrastructure",
  transport: "Transport",
  housing: "Housing",
  environment: "Environment & Energy",
  agriculture: "Agriculture",
  localGovernment: "Local Government",
  sectorSubsidies: "Industry Subsidies",
  northernIrelandSecurity: "Northern Ireland Security",
  counterterrorism: "Counterterrorism & Security",
  refugeeReceptionServices: "Refugee Reception Services",
  conflictCapacityRepair: "Reconstruction & Repair",
  other: "Other Spending",
};

export const FEDERAL_SPENDING_FALLBACK_DESCRIPTIONS: Readonly<Record<string, string>> = {
  incomeSecurity: "Unemployment insurance, family support, and targeted income-support programs.",
  veterans: "Veterans healthcare, pensions, disability benefits, and transition services.",
  justice: "Federal courts, prosecution, policing, corrections, and legal services.",
  scienceAndEnergy:
    "Scientific research, energy innovation, grid modernization, and space programs.",
  housingAndAgriculture:
    "Housing assistance, community development, farm support, and rural programs.",
  foreignAffairs: "Diplomacy, embassies, international development, and foreign assistance.",
  sectorSubsidies:
    "Annual budget cost of active sector and economy-wide subsidies, priced from qualifying company revenue.",
  northernIrelandSecurity:
    "Standing security deployment and public-order funding in Northern Ireland.",
  counterterrorism:
    "Domestic counterterrorism, intelligence coordination, and protective security.",
  refugeeReceptionServices:
    "Emergency shelter, processing, and local support for displaced civilians.",
  conflictCapacityRepair:
    "Public reconstruction spending to restore conflict-damaged infrastructure.",
};

export const FEDERAL_REVENUE_FALLBACK_LABELS: Readonly<Record<string, string>> = {
  incomeTax: "Income Tax",
  capitalGainsTax: "Capital Gains Tax",
  domesticCorporateTax: "Corporate Tax (Domestic)",
  foreignCorporateTax: "Corporate Tax (Foreign)",
  payrollTax: "Payroll Tax",
  tariffs: "Tariffs",
  salesTax: "Sales Tax",
  healthcareIncome: "Healthcare Income",
  exciseDuty: "Excise Duty",
  carbonTax: "Carbon Tax",
  resourceWindfallTax: "Resource & Windfall Tax",
  digitalServicesTax: "Digital Services Tax",
  stampDuty: "Financial Transaction & Stamp Duty",
  bankLevy: "Bank & Financial Levy",
  estateTax: "Inheritance & Estate Tax",
  wealthTax: "Net Wealth Tax",
  automationLevy: "Automation Levy",
  lawRevenue: "Enacted Law Revenue",
  solidaritySurcharge: "Solidarity Surcharge",
  landValueAddedTax: "Land Value-Added Tax",
  urbanMaintenanceTax: "Urban Maintenance Tax",
  universalSocialCharge: "Universal Social Charge",
  propertyTax: "Property Tax",
  other: "Other Revenue",
};

export const FEDERAL_REVENUE_FALLBACK_DESCRIPTIONS: Readonly<Record<string, string>> = {
  capitalGainsTax: "Taxes on realized investment and capital gains across income brackets.",
  automationLevy:
    "Annualized levy paid by automating corporations directly into Treasury cash, outside the annual budget total.",
  lawRevenue: "Recurring non-tax receipts enacted by national statutes.",
};

export function resolveFederalSpendingLabel(
  key: string,
  countryLabels?: Readonly<Record<string, string>>
): string {
  return (
    countryLabels?.[key] ?? FEDERAL_SPENDING_FALLBACK_LABELS[key] ?? humanizeBudgetLineKey(key)
  );
}

export function resolveFederalSpendingDescription(
  key: string,
  label: string,
  countryDescriptions?: Readonly<Record<string, string>>
): string {
  if (key === "sectorSubsidies") return FEDERAL_SPENDING_FALLBACK_DESCRIPTIONS.sectorSubsidies;
  return (
    countryDescriptions?.[key] ??
    FEDERAL_SPENDING_FALLBACK_DESCRIPTIONS[key] ??
    `${label} spending.`
  );
}

export function resolveFederalRevenueLabel(
  key: string,
  countryId?: string,
  countryLabels?: Readonly<Record<string, string>>,
  capitalGainsLabel?: string
): string {
  if (countryLabels?.[key]) return countryLabels[key];
  if (key === "capitalGainsTax" && capitalGainsLabel) return capitalGainsLabel;
  if (isUniversalTaxKey(key)) return universalTaxDisplayLabel(countryId, key);
  return FEDERAL_REVENUE_FALLBACK_LABELS[key] ?? humanizeBudgetLineKey(key);
}

export function resolveFederalRevenueDescription(
  key: string,
  label: string,
  countryDescriptions?: Readonly<Record<string, string>>,
  capitalGainsDescription?: string
): string {
  if (countryDescriptions?.[key]) return countryDescriptions[key];
  if (key === "capitalGainsTax" && capitalGainsDescription) return capitalGainsDescription;
  if (isUniversalTaxKey(key)) return universalTaxDescription(key);
  return FEDERAL_REVENUE_FALLBACK_DESCRIPTIONS[key] ?? `${label} receipts.`;
}
