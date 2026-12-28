import { isLegacyIncomeTax } from "@/lib/budget/incomeTaxCatalog";
import { incomeTierForTaxKey, incomeTaxRate } from "@/lib/budget/rules/incomeTaxTiers";
import type { Db, ObjectId } from "mongodb";
import type {
  StatePolicyRecord,
  LegislationType,
  LegislationPolicyOption,
} from "@/lib/db/types/legislation";
import { NATIONAL_POLICY_STATE_IDS } from "@/lib/policy/nationalStateId";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { FederalBudget, FederalTaxRates } from "@/lib/db/types/budget";
import {
  canonicalizeLegislationTypeId,
  getEquivalentLegislationTypeIds,
  getLegislationTypeById,
} from "@/lib/legislationTypeAliases";
import { legislationTypes as seededLegislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { MIRROR_CONTROLLED_METRIC_IDS } from "@/lib/metricEngine/fiscalMirror";
import type {
  PolicyMetricEffect,
  PolicyRecordResponse,
  WeightedPolicyEffect,
} from "@/lib/policy/types";
import { getMetricDefinition } from "@/lib/constants/metricDefinitions";
import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import { taxSliderRateLabel } from "@/lib/politicalLegislation/taxSlider";
import { readTaxPolicyRate, incomeTaxEffectOptionId } from "@/lib/budget/rules/incomeTaxPolicy";
import { JP_ECONOMY } from "@/lib/countries/jp/economy";
import { US_ECONOMY } from "@/lib/countries/us/economy";
import { UK_ECONOMY } from "@/lib/countries/uk/economy";
import { DE_ECONOMY } from "@/lib/countries/de/economy";
import { CN_ECONOMY } from "@/lib/countries/cn/economy";
import { IE_ECONOMY } from "@/lib/countries/ie/economy";
import { RU_ECONOMY } from "@/lib/countries/ru/economy";
import { DD_ECONOMY } from "@/lib/countries/dd/economy";
import { NG_ECONOMY } from "@/lib/countries/ng/economy";
import { BR_ECONOMY } from "@/lib/countries/br/economy";
import { FR_ECONOMY } from "@/lib/countries/fr/economy";
import { IT_ECONOMY } from "@/lib/countries/it/economy";
import { ES_ECONOMY } from "@/lib/countries/es/economy";
import { SE_ECONOMY } from "@/lib/countries/se/economy";
import { TR_ECONOMY } from "@/lib/countries/tr/economy";
import { GR_ECONOMY } from "@/lib/countries/gr/economy";
import { AT_ECONOMY } from "@/lib/countries/at/economy";
import { FI_ECONOMY } from "@/lib/countries/fi/economy";
import { PL_ECONOMY } from "@/lib/countries/pl/economy";
import { HU_ECONOMY } from "@/lib/countries/hu/economy";
import { RO_ECONOMY } from "@/lib/countries/ro/economy";
import { YU_ECONOMY } from "@/lib/countries/yu/economy";
import { BG_ECONOMY } from "@/lib/countries/bg/economy";
import { CS_ECONOMY } from "@/lib/countries/cs/economy";
import { SCO_ECONOMY } from "@/lib/countries/sco/economy";
import { WAL_ECONOMY } from "@/lib/countries/wal/economy";
import { BLR_ECONOMY } from "@/lib/countries/blr/economy";
import { UKR_ECONOMY } from "@/lib/countries/ukr/economy";
import { BAL_ECONOMY } from "@/lib/countries/bal/economy";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { CA_ECONOMY } from "@/lib/countries/ca/economy";
import { QC_ECONOMY } from "@/lib/countries/qc/economy";
import { AB_ECONOMY } from "@/lib/countries/ab/economy";
import { RTX_ECONOMY } from "@/lib/countries/rtx/economy";
import { NEN_ECONOMY } from "@/lib/countries/nen/economy";
import { RCA_ECONOMY } from "@/lib/countries/rca/economy";
import { IN_ECONOMY } from "@/lib/countries/in/economy";
import { AU_ECONOMY } from "@/lib/countries/au/economy";
import { KR_ECONOMY } from "@/lib/countries/kr/economy";
import { TW_ECONOMY } from "@/lib/countries/tw/economy";
import { SA_ECONOMY } from "@/lib/countries/sa/economy";
import { IR_ECONOMY } from "@/lib/countries/ir/economy";
import { MX_ECONOMY } from "@/lib/countries/mx/economy";
import { ZA_ECONOMY } from "@/lib/countries/za/economy";
import { AR_ECONOMY } from "@/lib/countries/ar/economy";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";

/**
 * Shared national policy-record assembly — extracted verbatim from
 * `GET /api/country/[code]/policy` so the national-axes route reads the
 * exact same record set the National Policy page lists (SSOT for the
 * National Ideology averages).
 */

export type PolicyRecordLike = Pick<
  StatePolicyRecord,
  "legislationTypeId" | "economic" | "social" | "updatedAt"
> & {
  scope: "national" | "state";
  stateId?: string;
  policyOptionId?: string;
  policyOptionIndex?: number;
  enactedBy?: { kind: "bill" | "order" | "expiry"; id: ObjectId } | null;
};

export type ActiveOrderInfo = NonNullable<PolicyRecordResponse["activeOrder"]>;

export const LEGISLATION_COUNTRY_SCOPES: Record<
  CountryId,
  NonNullable<LegislationType["countryScope"]>
> = {
  US: US_ECONOMY.legislationScope,
  UK: UK_ECONOMY.legislationScope,
  JP: JP_ECONOMY.legislationScope,
  DE: DE_ECONOMY.legislationScope,
  IE: IE_ECONOMY.legislationScope,
  BR: BR_ECONOMY.legislationScope,
  CN: CN_ECONOMY.legislationScope,
  NG: NG_ECONOMY.legislationScope,
  HU: HU_ECONOMY.legislationScope,
  PL: PL_ECONOMY.legislationScope,
  RO: RO_ECONOMY.legislationScope,
  YU: YU_ECONOMY.legislationScope,
  BG: BG_ECONOMY.legislationScope,
  BLR: BLR_ECONOMY.legislationScope,
  UKR: UKR_ECONOMY.legislationScope,
  CS: CS_ECONOMY.legislationScope,
  BAL: BAL_ECONOMY.legislationScope,
  RU: RU_ECONOMY.legislationScope,
  FR: FR_ECONOMY.legislationScope,
  IT: IT_ECONOMY.legislationScope,
  ES: ES_ECONOMY.legislationScope,
  SE: SE_ECONOMY.legislationScope,
  TR: TR_ECONOMY.legislationScope,
  GR: GR_ECONOMY.legislationScope,
  AT: AT_ECONOMY.legislationScope,
  FI: FI_ECONOMY.legislationScope,
  DD: DD_ECONOMY.legislationScope,
  SCO: SCO_ECONOMY.legislationScope,
  WAL: WAL_ECONOMY.legislationScope,
  CA: CA_ECONOMY.legislationScope,
  QC: QC_ECONOMY.legislationScope,
  AB: AB_ECONOMY.legislationScope,
  RTX: RTX_ECONOMY.legislationScope,
  NEN: NEN_ECONOMY.legislationScope,
  RCA: RCA_ECONOMY.legislationScope,
  IN: IN_ECONOMY.legislationScope,
  AU: AU_ECONOMY.legislationScope,
  KR: KR_ECONOMY.legislationScope,
  TW: TW_ECONOMY.legislationScope,
  SA: SA_ECONOMY.legislationScope,
  IR: IR_ECONOMY.legislationScope,
  MX: MX_ECONOMY.legislationScope,
  ZA: ZA_ECONOMY.legislationScope,
  AR: AR_ECONOMY.legislationScope,
};

/**
 * Country filter for national enactedLaws — legacy US rows predate countryId.
 * (Same shape as the local copies in budget/spending.ts and
 * publicFinance/queries/federalBudgetDetail.ts.)
 */
export function nationalLawCountryQuery(countryId: CountryId) {
  if (countryId === COUNTRY_CONFIGS.US.id) {
    return {
      $or: [{ countryId: COUNTRY_CONFIGS.US.id }, { countryId: { $exists: false } }],
    };
  }

  return { countryId };
}

function getCountryLegislationTypeQuery(countryId: CountryId) {
  const countryScope = LEGISLATION_COUNTRY_SCOPES[countryId];
  if (countryId === COUNTRY_CONFIGS.US.id) {
    return {
      $or: [{ countryScope }, { countryScope: { $exists: false } }],
    };
  }
  return { countryScope };
}

export function matchesCountryLegislationType(
  countryId: CountryId,
  legislationType: LegislationType
): boolean {
  const countryScope = LEGISLATION_COUNTRY_SCOPES[countryId];

  if (countryId === COUNTRY_CONFIGS.US.id) {
    return !legislationType.countryScope || legislationType.countryScope === countryScope;
  }

  return legislationType.countryScope === countryScope;
}

export interface CountryLegislationTypes {
  legislationTypes: LegislationType[];
  legislationTypeMap: Map<string, LegislationType>;
  /** Every equivalent (alias) id for the country's types. */
  legislationTypeIds: Set<string>;
}

/** Seeded types merged with DB overrides, keyed by id (DB wins). */
export async function loadCountryLegislationTypes(
  db: Db,
  countryId: CountryId
): Promise<CountryLegislationTypes> {
  const dbLegislationTypes = await legislationTypesCollection(db)
    .find(getCountryLegislationTypeQuery(countryId))
    .toArray();
  const legislationTypeMap = new Map<string, LegislationType>();
  for (const legislationType of seededLegislationTypes.filter((candidate) =>
    matchesCountryLegislationType(countryId, candidate)
  )) {
    legislationTypeMap.set(legislationType._id, legislationType);
  }
  for (const legislationType of dbLegislationTypes) {
    legislationTypeMap.set(legislationType._id, legislationType);
  }
  const legislationTypes = [...legislationTypeMap.values()];
  const legislationTypeIds = new Set<string>();
  for (const legislationType of legislationTypes) {
    for (const candidateId of getEquivalentLegislationTypeIds(legislationType._id)) {
      legislationTypeIds.add(candidateId);
    }
  }
  return { legislationTypes, legislationTypeMap, legislationTypeIds };
}

function findMatchedTaxRateOption(
  options: LegislationPolicyOption[] | undefined,
  targetRate: number
): LegislationPolicyOption | null {
  if (!options?.length) return null;

  const exact = options.find((option) => option.rate === targetRate);
  if (exact) return exact;

  let best: LegislationPolicyOption | null = null;
  let bestDistance = Infinity;
  for (const option of options) {
    if (typeof option.rate !== "number") continue;
    const distance = Math.abs(option.rate - targetRate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = option;
    }
  }
  return best;
}

function getBudgetTaxRate(
  budget: FederalBudget | null,
  taxType: keyof FederalTaxRates
): number | undefined {
  if (!budget?.taxRates) return undefined;

  const taxRates = budget.taxRates as FederalTaxRates & {
    corporateTax?: number;
  };
  const tier = incomeTierForTaxKey(taxType);
  if (tier) return incomeTaxRate(taxRates, tier);
  const directRate = taxRates[taxType];
  if (typeof directRate === "number") return directRate;

  // Older live budgets stored a single `corporateTax` rate before the domestic/foreign split.
  if (
    (taxType === "domesticCorporateTax" || taxType === "foreignCorporateTax") &&
    typeof taxRates.corporateTax === "number"
  ) {
    return taxRates.corporateTax;
  }

  return undefined;
}

function findMatchedOption(
  options: LegislationPolicyOption[] | undefined,
  economic: number,
  social: number
): LegislationPolicyOption | null {
  if (!options?.length) return null;
  const exact = options.find((o) => o.economic === economic && o.social === social);
  if (exact) return exact;
  let best: LegislationPolicyOption | null = null;
  let bestDist = Infinity;
  for (const o of options) {
    const dist = Math.abs((o.economic ?? 0) - economic) + Math.abs((o.social ?? 0) - social);
    if (dist < bestDist) {
      bestDist = dist;
      best = o;
    }
  }
  return best;
}

export function buildPolicyResponse(
  record: PolicyRecordLike,
  legislationType: LegislationType,
  activeOrder?: ActiveOrderInfo | null,
  budget?: FederalBudget | null
): PolicyRecordResponse {
  const economic = record.economic ?? 0;
  const social = record.social ?? 0;
  const effectOptionId = incomeTaxEffectOptionId({
    legislationTypeId: legislationType._id,
    policyOptionId: record.policyOptionId,
    policyOptionIndex: record.policyOptionIndex,
    options: legislationType.policyOptions ?? [],
  });
  const matchedOption =
    legislationType.policyOptions?.find((option) => option.id === effectOptionId) ??
    (Number.isSafeInteger(record.policyOptionIndex) && record.policyOptionIndex! >= 0
      ? legislationType.policyOptions?.[record.policyOptionIndex!]
      : undefined) ??
    findMatchedOption(legislationType.policyOptions, economic, social);
  const encodedSliderRate =
    legislationType.taxSlider || legislationType.taxRateChange
      ? readTaxPolicyRate(record.policyOptionId)
      : undefined;
  const taxController = legislationType.taxSlider ?? legislationType.taxRateChange;
  const sliderTaxType =
    taxController?.scope === "federal"
      ? (taxController.taxType as keyof FederalTaxRates)
      : undefined;
  const currentSliderRate = sliderTaxType
    ? getBudgetTaxRate(budget ?? null, sliderTaxType)
    : undefined;
  const pendingSliderRate = sliderTaxType ? budget?.taxRatePhaseIn?.[sliderTaxType] : undefined;
  const policyOptionName =
    typeof currentSliderRate === "number" && Number.isFinite(currentSliderRate)
      ? typeof pendingSliderRate === "number" &&
        Number.isFinite(pendingSliderRate) &&
        pendingSliderRate !== currentSliderRate
        ? `${taxSliderRateLabel(currentSliderRate)} (target ${pendingSliderRate}%, phasing in)`
        : taxSliderRateLabel(currentSliderRate)
      : encodedSliderRate !== undefined
        ? taxSliderRateLabel(encodedSliderRate)
        : (matchedOption?.name ?? null);
  const metricEffects: PolicyMetricEffect[] = (matchedOption?.metricEffects ?? [])
    // 📊 budget-sync: computed fiscal metrics are mirror-owned — laws don't move
    // them, so they aren't surfaced as policy-record effects.
    .filter((effect) => !MIRROR_CONTROLLED_METRIC_IDS.has(effect.metricId))
    .map((effect) => ({
      category: effect.category,
      metricId: effect.metricId,
      ratePerTurn: effect.ratePerTurn,
    }));

  const hasEconomic =
    (legislationType.policyOptions?.some((option) => option.economic !== 0) ?? false) ||
    economic !== 0;
  const hasSocial =
    (legislationType.policyOptions?.some((option) => option.social !== 0) ?? false) || social !== 0;

  const effectDirection =
    matchedOption?.effectDirection ?? (economic > 0 ? 1 : economic < 0 ? -1 : 0);
  const metricEffectIds = new Set(metricEffects.map((e) => e.metricId));
  const weightedEffects: WeightedPolicyEffect[] = [];
  if (effectDirection !== 0) {
    for (const target of legislationType.effectTargetsWeighted ?? []) {
      if (MIRROR_CONTROLLED_METRIC_IDS.has(target.metricId)) continue;
      if (metricEffectIds.has(target.metricId)) continue;
      const def = getMetricDefinition(target.metricCategoryId as MetricCategoryId, target.metricId);
      const isHigherBetter = def?.isHigherBetter ?? true;
      const weightSign = target.weight >= 0 ? 1 : -1;
      const contributionSign = effectDirection * weightSign * (isHigherBetter ? 1 : -1);
      if (contributionSign === 0) continue;
      weightedEffects.push({
        metricCategoryId: target.metricCategoryId,
        metricId: target.metricId,
        isPositive: contributionSign > 0,
      });
    }
  }

  return {
    recordType: "policy",
    legislationTypeId: canonicalizeLegislationTypeId(legislationType._id) ?? legislationType._id,
    name: legislationType.name,
    policyDomain: legislationType.policyDomain ?? "governance",
    economic,
    social,
    nationalOnly: legislationType.nationalOnly ?? record.scope === "national",
    policyOptionName,
    hasEconomic,
    hasSocial,
    metricEffects,
    weightedEffects,
    enactedByKind: record.enactedBy?.kind ?? null,
    activeOrder: activeOrder ?? null,
  };
}

export function mergePolicyRecordsByCanonicalId(
  records: PolicyRecordLike[]
): Map<string, PolicyRecordLike> {
  const merged = new Map<string, PolicyRecordLike>();
  for (const record of records) {
    const canonicalId =
      canonicalizeLegislationTypeId(record.legislationTypeId) ?? record.legislationTypeId;
    const existing = merged.get(canonicalId);
    const isExactCanonical = record.legislationTypeId === canonicalId;
    const existingIsExactCanonical = existing?.legislationTypeId === canonicalId;
    if (!existing || (isExactCanonical && !existingIsExactCanonical)) {
      merged.set(canonicalId, {
        ...record,
        legislationTypeId: canonicalId,
      });
    }
  }
  return merged;
}

export function backfillNationalTaxPolicyRecords(args: {
  budget: FederalBudget | null;
  legislationTypes: LegislationType[];
  nationalStateId: string;
  recordsByCanonicalId: Map<string, PolicyRecordLike>;
}) {
  const { budget, legislationTypes, nationalStateId, recordsByCanonicalId } = args;
  if (!budget?.taxRates) return;

  const typeByCanonicalId = new Map(
    legislationTypes.map((type) => [canonicalizeLegislationTypeId(type._id) ?? type._id, type])
  );
  const controlledTaxTypes = new Set<string>();
  for (const record of recordsByCanonicalId.values()) {
    const type = typeByCanonicalId.get(record.legislationTypeId);
    const controller =
      type?.taxSlider?.scope === "federal"
        ? type.taxSlider.taxType
        : type?.taxRateChange?.scope === "federal"
          ? type.taxRateChange.taxType
          : undefined;
    if (controller) controlledTaxTypes.add(controller);
  }

  for (const legislationType of legislationTypes) {
    if (legislationType.policyDomain !== "tax") continue;
    if (legislationType.taxRateChange?.scope !== "federal") continue;

    const canonicalId = canonicalizeLegislationTypeId(legislationType._id) ?? legislationType._id;
    if (recordsByCanonicalId.has(canonicalId)) continue;

    const taxType = legislationType.taxRateChange.taxType as keyof FederalTaxRates;
    if (controlledTaxTypes.has(taxType)) continue;
    const currentRate = getBudgetTaxRate(budget, taxType);
    if (typeof currentRate !== "number") continue;

    const matchedOption = findMatchedTaxRateOption(legislationType.policyOptions, currentRate);
    recordsByCanonicalId.set(canonicalId, {
      scope: "national",
      stateId: nationalStateId,
      legislationTypeId: canonicalId,
      economic: matchedOption?.economic ?? 0,
      social: matchedOption?.social ?? 0,
      policyOptionId: matchedOption?.id,
      updatedAt: budget.updatedAt,
    });
    controlledTaxTypes.add(taxType);
  }
}

export interface NationalPolicyAssembly {
  records: PolicyRecordResponse[];
  types: CountryLegislationTypes;
}

/**
 * The country's implemented national laws as PolicyRecordResponse rows —
 * statePolicies (canonical-merged) + federal tax backfill + active-order
 * attribution. Exactly the policy-record portion of the policy route's
 * national branch (tariffs/subsidies excluded).
 */
export async function assembleNationalPolicyRecords(
  db: Db,
  countryId: CountryId
): Promise<NationalPolicyAssembly> {
  const types = await loadCountryLegislationTypes(db, countryId);
  const nationalStateId = NATIONAL_POLICY_STATE_IDS[countryId];
  const policies = await statePoliciesCollection<StatePolicyRecord>(db)
    .find({
      scope: "national",
      $or: [
        { stateId: nationalStateId },
        {
          stateId: { $exists: false },
          legislationTypeId: { $in: [...types.legislationTypeIds] },
        },
      ],
    })
    .toArray();
  const budgetId = countryId === COUNTRY_CONFIGS.US.id ? "federal" : countryId;
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });

  const recordsByCanonicalId = mergePolicyRecordsByCanonicalId(policies);
  backfillNationalTaxPolicyRecords({
    budget,
    legislationTypes: types.legislationTypes,
    nationalStateId,
    recordsByCanonicalId,
  });

  // Surface active presidential executive orders for the federal scope.
  const activeOrders = await governorExecutiveOrdersCollection(db)
    .find({ countryId, stateId: nationalStateId, status: "active" })
    .toArray();
  const activeOrderById = new Map(activeOrders.map((o) => [o._id!.toString(), o]));

  const records: PolicyRecordResponse[] = [...recordsByCanonicalId.values()]
    .map((record) => {
      const legislationType = getLegislationTypeById(
        types.legislationTypeMap,
        record.legislationTypeId
      );
      if (!legislationType) return null;
      if (
        isLegacyIncomeTax(legislationType) &&
        types.legislationTypes.some((type) =>
          type._id.startsWith(legislationType._id + "__income_")
        )
      )
        return null;
      let activeOrder: ActiveOrderInfo | null = null;
      if (record.enactedBy?.kind === "order") {
        const order = activeOrderById.get(record.enactedBy.id.toString());
        if (order) {
          activeOrder = {
            orderId: order._id!.toString(),
            issuedByName: order.issuedByName,
            issuedAtTurn: order.issuedAtTurn,
            expiresAtTurn: order.expiresAtTurn,
          };
        }
      }
      return buildPolicyResponse(record, legislationType, activeOrder, budget);
    })
    .filter((record): record is PolicyRecordResponse => record !== null);

  return { records, types };
}
