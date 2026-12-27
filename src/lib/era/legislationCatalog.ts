/**
 * Era-Aware Legislation catalog (Spec A). Single source of truth for WHEN a
 * legislation type may exist. Every resolver treats a null year as
 * "legacy" (all types active).
 *
 * EVERY seed legislation type appears here explicitly — windowed types as a
 * number (first fileable year), era-universal types as the literal "always".
 * No silent gaps: legislationCatalog.validation.test.ts asserts the key set
 * equals the live seed catalog exactly, so adding a type without classifying
 * it fails CI.
 */

import { HOUSE_SIZE_LAW_ID } from "@/lib/countries/us/elections/rules/houseSize";
import { successorTaxInstrumentIds } from "@/lib/resetLegislation/successorTaxTypes";
import { BANKING_SEPARATION_ERA_ENTRIES } from "@/lib/seeds/shared/bankingSeparationLegislation";
import { MECHANICAL_LEGISLATION_ERA_ENTRIES } from "@/lib/mechanicalLaws/legislation";
import { SAVED_WORLD_LEGISLATION_ERA } from "./savedWorldLegislationEra";
import {
  MODERN_ERA_LEGISLATION_ERA_ENTRIES,
  MODERN_ERA_LEGISLATION_UNTIL_ENTRIES,
} from "@/lib/seeds/shared/modernEraLegislation";
import {
  isNewGenerationLawActive,
  isNewGenerationLawFileable,
  newGenerationLawWindowFrom,
} from "@/lib/politicalLegislation/catalog";

export const LEGISLATION_ERA: Record<string, number | "always"> = {
  ...Object.fromEntries(successorTaxInstrumentIds.map((id) => [id, "always" as const])),
  // ── Windowed (74) — numbers are the first fileable calendar year ──────────
  // US (8)
  // UK (6)
  // IE (9)
  ie_digital_infrastructure: 1998,
  ie_cybersecurity: 1998,
  ie_climate_policy: 1990,
  ie_renewable_energy_target: 1974,
  ie_mental_health: 1970,
  ie_work_visas: 1960,
  ie_integration_programs: 1990,
  ie_immigration_asylum: 2000,
  ie_regional_health: 2005,
  // CN (17)
  // NG (4)
  ng_renewable_energy: 1974,
  ng_digital_economy: 1998,
  ng_petroleum_sector_reform: 1958,
  ng_petroleum_profit_tax: 1959,

  // ── Era-universal (478) — every remaining seed type, explicit "always" ────
  bal_defense_appropriations: "always",
  bal_economic_system: "always",
  bal_enterprise_levy: "always",
  bal_foreign_trade: "always",
  bal_income_tax: "always",
  bal_infrastructure_investment: "always",
  bal_political_system: "always",
  bal_price_controls: "always",
  bal_product_tax: "always",
  bal_public_health_service: "always",
  bal_regional_investment_grants: "always",
  bal_social_insurance: "always",
  bal_social_security_fund: "always",
  bal_state_administration: "always",
  bal_universal_education: "always",
  bg_defense_appropriations: "always",
  bg_economic_system: "always",
  bg_enterprise_levy: "always",
  bg_foreign_trade: "always",
  bg_income_tax: "always",
  bg_infrastructure_investment: "always",
  bg_political_system: "always",
  bg_price_controls: "always",
  bg_product_tax: "always",
  bg_public_health_service: "always",
  bg_regional_investment_grants: "always",
  bg_social_insurance: "always",
  bg_social_security_fund: "always",
  bg_state_administration: "always",
  bg_universal_education: "always",
  blr_defense_appropriations: "always",
  blr_economic_system: "always",
  blr_enterprise_levy: "always",
  blr_foreign_trade: "always",
  blr_income_tax: "always",
  blr_infrastructure_investment: "always",
  blr_political_system: "always",
  blr_price_controls: "always",
  blr_product_tax: "always",
  blr_public_health_service: "always",
  blr_regional_investment_grants: "always",
  blr_social_insurance: "always",
  blr_social_security_fund: "always",
  blr_state_administration: "always",
  blr_universal_education: "always",
  br_corporate_tax: "always",
  br_customs_tariff: "always",
  br_defense_policy: "always",
  br_education_funding: "always",
  br_general_administration: "always",
  br_iap_contribution: "always",
  br_income_tax_rate: "always",
  au_income_tax_rate: "always",
  au_company_tax: "always",
  au_foreign_company_tax: "always",
  au_gst_tax: "always",
  au_super_payroll_tax: "always",
  au_customs_tariff: "always",
  au_aukus_defence_funding: "always",
  au_medicare_funding: "always",
  au_higher_ed_schools_funding: "always",
  au_age_pension_ndis: "always",
  au_nation_building_infra: "always",
  au_commonwealth_administration: "always",
  au_gst_state_grants: "always",
  in_income_tax_rate: "always",
  in_corporate_tax: "always",
  in_foreign_corporate_tax: "always",
  in_gst_tax: "always",
  in_epfo_payroll_tax: "always",
  in_customs_tariff: "always",
  in_defence_modernisation: "always",
  in_ayushman_bharat_health: "always",
  in_nep_education_funding: "always",
  in_mgnrega_social_protection: "always",
  in_pm_gati_shakti_infra: "always",
  in_union_administration: "always",
  in_finance_commission_grants: "always",
  ir_income_tax_rate: "always",
  kr_income_tax_rate: "always",
  kr_corporate_tax: "always",
  kr_foreign_corporate_tax: "always",
  kr_vat_tax: "always",
  kr_national_pension_payroll: "always",
  kr_customs_tariff: "always",
  kr_defense_reform_funding: "always",
  kr_nhis_health_funding: "always",
  kr_education_rd_funding: "always",
  kr_national_pension_welfare: "always",
  kr_k_new_deal_infra: "always",
  kr_state_administration: "always",
  kr_local_allocation_tax: "always",
  mx_income_tax_rate: "always",
  sa_income_tax_rate: "always",
  tw_income_tax_rate: "always",
  tw_corporate_income_tax: "always",
  tw_foreign_corporate_tax: "always",
  tw_business_vat_tax: "always",
  tw_labor_insurance_payroll: "always",
  tw_customs_tariff: "always",
  tw_self_reliant_defense: "always",
  tw_nhi_health_funding: "always",
  tw_education_talent_funding: "always",
  tw_social_safety_net: "always",
  tw_forward_looking_infra: "always",
  tw_executive_yuan_admin: "always",
  tw_local_tax_allocation: "always",
  za_income_tax_rate: "always",
  br_infrastructure_investment: "always",
  br_ivc: "always",
  br_labor_law: "always",
  br_public_health: "always",
  br_social_security_benefits: "always",
  br_state_enterprises: "always",
  br_state_grants: "always",
  cn_provincial_resource_tax: "always",
  cs_defense_appropriations: "always",
  cs_economic_system: "always",
  cs_enterprise_levy: "always",
  cs_foreign_trade: "always",
  cs_income_tax: "always",
  cs_infrastructure_investment: "always",
  cs_political_system: "always",
  cs_price_controls: "always",
  cs_product_tax: "always",
  cs_public_health_service: "always",
  cs_regional_investment_grants: "always",
  cs_social_insurance: "always",
  cs_social_security_fund: "always",
  cs_state_administration: "always",
  cs_universal_education: "always",
  es_consumption_tax: "always",
  es_corporate_tax: "always",
  es_customs_tariff: "always",
  es_income_tax: "always",
  es_labor_law: "always",
  es_social_charges: "always",
  es_state_holdings: "always",
  es_welfare_state: "always",
  fr_corporate_tax: "always",
  fr_customs_tariff: "always",
  fr_defense_appropriations: "always",
  fr_economic_subsidies: "always",
  fr_education_funding: "always",
  fr_health_insurance: "always",
  fr_income_tax: "always",
  fr_infrastructure_investment: "always",
  fr_labor_law: "always",
  fr_local_grants: "always",
  fr_nationalization: "always",
  fr_social_charges: "always",
  fr_vat: "always",
  fr_welfare_state: "always",
  hu_defense_appropriations: "always",
  hu_economic_system: "always",
  hu_enterprise_levy: "always",
  hu_foreign_trade: "always",
  hu_income_tax: "always",
  hu_infrastructure_investment: "always",
  hu_political_system: "always",
  hu_price_controls: "always",
  hu_product_tax: "always",
  hu_public_health_service: "always",
  hu_regional_investment_grants: "always",
  hu_social_insurance: "always",
  hu_social_security_fund: "always",
  hu_state_administration: "always",
  hu_universal_education: "always",
  ie_agricultural_subsidies: "always",
  jp_fixed_asset_tax: "always",
  jp_resident_tax: "always",
  ie_capital_gains_tax: "always",
  ie_childcare_policy: "always",
  ie_corporate_tax_rate: "always",
  ie_criminal_justice: "always",
  ie_curriculum_reform: "always",
  ie_customs_tariff_rate: "always",
  ie_defence_recruitment: "always",
  ie_defence_spending: "always",
  ie_drug_policy: "always",
  ie_education_funding: "always",
  ie_elder_care: "always",
  ie_electoral_reform: "always",
  ie_excise_duty: "always",
  ie_fiscal_stimulus: "always",
  ie_food_security: "always",
  ie_foreign_aid_diplomacy: "always",
  ie_foreign_corporate_tax_rate: "always",
  ie_garda_policing: "always",
  ie_gender_equality: "always",
  ie_government_ethics: "always",
  ie_healthcare_policy: "always",
  ie_higher_education: "always",
  ie_housing_policy: "always",
  ie_income_tax_rate: "always",
  ie_local_property_tax: "always",
  ie_media_press: "always",
  ie_minimum_wage: "always",
  ie_neutrality_posture: "always",
  ie_parental_leave: "always",
  ie_peat_bog_policy: "always",
  ie_prsi: "always",
  ie_public_health: "always",
  ie_regional_economic_development: "always",
  ie_regional_housing: "always",
  ie_regional_skills: "always",
  ie_regional_transport: "always",
  ie_research_science: "always",
  ie_rural_development: "always",
  ie_sme_support: "always",
  ie_stamp_duty: "always",
  ie_state_pensions: "always",
  ie_transport_rail: "always",
  ie_unemployment_benefits: "always",
  ie_usc: "always",
  ie_vat_rate: "always",
  ie_workers_rights: "always",
  ie_workforce_development: "always",
  ie_working_family_payment: "always",
  it_corporate_tax: "always",
  it_customs_tariff: "always",
  it_defense_appropriations: "always",
  it_economic_subsidies: "always",
  it_education_funding: "always",
  it_health_insurance: "always",
  it_income_tax: "always",
  it_infrastructure_investment: "always",
  it_labor_law: "always",
  it_local_grants: "always",
  it_social_charges: "always",
  it_state_holdings: "always",
  it_vat: "always",
  it_welfare_state: "always",
  ng_agriculture_policy: "always",
  ng_anti_corruption: "always",
  ng_basic_education: "always",
  ng_capital_gains_tax: "always",
  ng_civil_service_reform: "always",
  ng_companies_income_tax: "always",
  ng_counterinsurgency: "always",
  ng_criminal_justice: "always",
  ng_customs_tariff: "always",
  ng_defense_policy: "always",
  ng_disability_inclusion: "always",
  ng_electoral_reform: "always",
  ng_environmental_protection: "always",
  ng_excise_duty: "always",
  ng_federalism: "always",
  ng_fiscal_framework: "always",
  ng_foreign_policy: "always",
  ng_gender_equality: "always",
  ng_health_insurance: "always",
  ng_housing_policy: "always",
  ng_immigration_policy: "always",
  ng_industrial_policy: "always",
  ng_infrastructure_investment: "always",
  ng_judiciary_reform: "always",
  ng_labor_rights: "always",
  ng_land_reform: "always",
  ng_local_government: "always",
  ng_maternal_child_health: "always",
  // Matches its five peers (uk/de/jp/ie/cn_mental_health, all 1970). Mental
  // health as a distinct statutory policy area is a post-1959-Act phenomenon;
  // Nigeria was the only country in the set left on "always", which is an
  // inconsistency rather than a considered exception.
  ng_mental_health: 1970,
  ng_minimum_wage: "always",
  ng_paye: "always",
  ng_pension_system: "always",
  ng_personal_income_tax: "always",
  ng_policing_reform: "always",
  ng_population_policy: "always",
  ng_power_sector_reform: "always",
  ng_press_freedom: "always",
  ng_primary_healthcare: "always",
  ng_public_health: "always",
  ng_regional_integration: "always",
  ng_sme_support: "always",
  ng_social_safety_net: "always",
  ng_solid_minerals: "always",
  ng_stamp_duty: "always",
  ng_technical_education: "always",
  ng_telecommunications: "always",
  ng_tertiary_education: "always",
  ng_trade_promotion: "always",
  ng_vat_rate: "always",
  ng_water_sanitation: "always",
  ng_youth_employment: "always",
  pl_defense_appropriations: "always",
  pl_economic_system: "always",
  pl_enterprise_levy: "always",
  pl_foreign_trade: "always",
  pl_income_tax: "always",
  pl_infrastructure_investment: "always",
  pl_political_system: "always",
  pl_price_controls: "always",
  pl_product_tax: "always",
  pl_public_health_service: "always",
  pl_regional_investment_grants: "always",
  pl_social_insurance: "always",
  pl_social_security_fund: "always",
  pl_state_administration: "always",
  pl_universal_education: "always",
  ro_defense_appropriations: "always",
  ro_economic_system: "always",
  ro_enterprise_levy: "always",
  ro_foreign_trade: "always",
  ro_income_tax: "always",
  ro_infrastructure_investment: "always",
  ro_political_system: "always",
  ro_price_controls: "always",
  ro_product_tax: "always",
  ro_public_health_service: "always",
  ro_regional_investment_grants: "always",
  ro_social_insurance: "always",
  ro_social_security_fund: "always",
  ro_state_administration: "always",
  ro_universal_education: "always",
  se_corporate_tax: "always",
  se_customs_tariff: "always",
  se_defense_appropriations: "always",
  se_economic_subsidies: "always",
  se_education_funding: "always",
  se_health_insurance: "always",
  se_income_tax: "always",
  se_infrastructure_investment: "always",
  se_labor_law: "always",
  se_local_grants: "always",
  se_social_charges: "always",
  se_vat: "always",
  se_wage_earner_funds: "always",
  se_welfare_state: "always",
  at_corporate_tax: "always",
  at_customs_tariff: "always",
  at_defense_appropriations: "always",
  at_economic_subsidies: "always",
  at_education_funding: "always",
  at_health_insurance: "always",
  at_income_tax: "always",
  at_infrastructure_investment: "always",
  at_labor_law: "always",
  at_local_grants: "always",
  at_sales_tax: "always",
  at_social_charges: "always",
  at_state_enterprises: "always",
  at_welfare_state: "always",
  fi_corporate_tax: "always",
  fi_customs_tariff: "always",
  fi_defense_appropriations: "always",
  fi_economic_subsidies: "always",
  fi_education_funding: "always",
  fi_health_insurance: "always",
  fi_income_tax: "always",
  fi_infrastructure_investment: "always",
  fi_labor_law: "always",
  fi_local_grants: "always",
  fi_sales_tax: "always",
  fi_social_charges: "always",
  fi_state_enterprises: "always",
  fi_welfare_state: "always",
  gr_corporate_tax: "always",
  gr_customs_tariff: "always",
  gr_defense_appropriations: "always",
  gr_economic_subsidies: "always",
  gr_education_funding: "always",
  gr_health_insurance: "always",
  gr_income_tax: "always",
  gr_infrastructure_investment: "always",
  gr_labor_law: "always",
  gr_local_grants: "always",
  gr_sales_tax: "always",
  gr_social_charges: "always",
  gr_state_enterprises: "always",
  gr_welfare_state: "always",
  tr_corporate_tax: "always",
  tr_customs_tariff: "always",
  tr_defense_appropriations: "always",
  tr_economic_subsidies: "always",
  tr_education_funding: "always",
  tr_health_insurance: "always",
  tr_income_tax: "always",
  tr_infrastructure_investment: "always",
  tr_labor_law: "always",
  tr_local_grants: "always",
  tr_sales_tax: "always",
  tr_social_charges: "always",
  tr_state_enterprises: "always",
  tr_welfare_state: "always",
  ukr_defense_appropriations: "always",
  ukr_economic_system: "always",
  ukr_enterprise_levy: "always",
  ukr_foreign_trade: "always",
  ukr_income_tax: "always",
  ukr_infrastructure_investment: "always",
  ukr_political_system: "always",
  ukr_price_controls: "always",
  ukr_product_tax: "always",
  ukr_public_health_service: "always",
  ukr_regional_investment_grants: "always",
  ukr_social_insurance: "always",
  ukr_social_security_fund: "always",
  ukr_state_administration: "always",
  ukr_universal_education: "always",
  us_state_compactness: "always",
  us_state_fairness: "always",
  [HOUSE_SIZE_LAW_ID]: "always",
  us_state_redistricting_authority: "always",
  yu_defense_appropriations: "always",
  yu_economic_system: "always",
  yu_enterprise_levy: "always",
  yu_foreign_trade: "always",
  yu_income_tax: "always",
  yu_infrastructure_investment: "always",
  yu_political_system: "always",
  yu_price_controls: "always",
  yu_product_tax: "always",
  yu_public_health_service: "always",
  yu_regional_investment_grants: "always",
  yu_social_insurance: "always",
  yu_social_security_fund: "always",
  yu_state_administration: "always",
  yu_universal_education: "always",
  // Banking separation: reusable charter law, era-universal for every legislature.
  ...BANKING_SEPARATION_ERA_ENTRIES,
  ...MECHANICAL_LEGISLATION_ERA_ENTRIES,
  uk_prime_minister_succession_election: "always",
  jp_prime_minister_succession_election: "always",
  // 2027 to 2040 law types (AI liability, wage insurance, climate adaptation, ...).
  ...MODERN_ERA_LEGISLATION_ERA_ENTRIES,
};

/**
 * Optional end of filing for a LEGISLATION_ERA entry: the first calendar year in
 * which no NEW bill may legislate the type. Old laws fade rather than vanish, so
 * an enacted law of the type stays in force, keeps its budget line and keeps its
 * effects; only proposing and sponsoring stop. Keys must be LEGISLATION_ERA keys
 * and each year must fall after the entry's first fileable year.
 *
 * Each entry names the successor that takes over its filing.
 */
export const LEGISLATION_ERA_UNTIL: Record<string, number> = {
  // The four-day work week (2040) takes over the working-hours side of the
  // older work culture reform law, which already offered a four-day option.
  // The automation dividend (2040) replaces the automation tax for new bills.
  ...MODERN_ERA_LEGISLATION_UNTIL_ENTRIES,
};

/**
 * Types whose classification predates their windowed PRIMARY metric — either
 * "always"-shaped (era-universal domain, windowed primary ticks no-op pre-window)
 * or windowed EARLIER than the primary (cn_internet_governance 1998 < socialCredit
 * 2014). Validation rule #2 exempts these; each is a Spec B/C retarget candidate.
 */
export const WINDOW_CONSTRAINT_WAIVERS = new Set<string>([
  "ie_excise_duty",
  "ie_peat_bog_policy",
  "ng_excise_duty",
  "cn_provincial_resource_tax",
]);

/** Windowed tax types whose revenue line is consciously gated (vanishes pre-window). */
export const GATED_REVENUE_ACK = new Set<string>(["ng_petroleum_profit_tax"]);

/** In-game years a freshly-unlocked type wears the "New this era" badge. */
const NEW_BADGE_YEARS = 2;

/**
 * True if the type may exist at `year`. Null year (flag off / legacy) ⇒ true.
 * "always" ⇒ true. A new-generation law answers from its own `window` start,
 * which never closes, so enacted laws stay in force. Unknown typeId ⇒ true
 * (fail-open; validation forbids it).
 */
export function isLegislationTypeActive(typeId: string, year: number | null): boolean {
  typeId = typeId.split(/__(?:income|capital)_/)[0];
  if (year == null || !Number.isFinite(year)) return true;
  const from = LEGISLATION_ERA[typeId] ?? SAVED_WORLD_LEGISLATION_ERA[typeId];
  if (from === undefined) return isNewGenerationLawActive(typeId, year) ?? true;
  if (from === "always") return true;
  return year >= from;
}

/**
 * True if a NEW bill may legislate the type at `year`: it exists
 * ({@link isLegislationTypeActive}) and has not passed its
 * {@link LEGISLATION_ERA_UNTIL} year. Use this on filing, sponsoring and
 * proposal-picker paths only; enacted laws keep resolving through
 * isLegislationTypeActive so they stay in force after filing closes.
 *
 * New-generation laws (US, UK, RU, DD law books) carry their own `window` and
 * follow the same rule: fileable while from <= year < until.
 */
export function isLegislationTypeFileable(typeId: string, year: number | null): boolean {
  if (!isLegislationTypeActive(typeId, year)) return false;
  if (year == null || !Number.isFinite(year)) return true;
  const newGeneration = isNewGenerationLawFileable(typeId, year);
  if (newGeneration != null) return newGeneration;
  const until = LEGISLATION_ERA_UNTIL[typeId.split(/__(?:income|capital)_/)[0]];
  return until === undefined || year < until;
}

/** True while `from <= year <= from + NEW_BADGE_YEARS`. Null year / "always" ⇒ false. */
export function isNewThisEra(typeId: string, year: number | null): boolean {
  if (year == null || !Number.isFinite(year)) return false;
  const from =
    LEGISLATION_ERA[typeId] ??
    SAVED_WORLD_LEGISLATION_ERA[typeId] ??
    newGenerationLawWindowFrom(typeId);
  if (from === undefined || from === "always") return false;
  return year >= from && year - from <= NEW_BADGE_YEARS;
}
