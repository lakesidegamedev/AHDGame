import type { Db } from "mongodb";
import { subsidyProvisionSchema, endSubsidyProvisionSchema } from "@/lib/api/schemas/congress";
import type { CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import {
  checkDuplicateProvisions,
  checkDuplicateResetLawFamilies,
  checkCurrentPolicyLevel,
  STATE_TERMINAL_STATUSES,
} from "@/lib/congress/billProposalLimits";
import type { ResetLawProvision, UnionLawProvision } from "@/lib/db/types/legislation";
import type { StateBillProvision } from "@/lib/db/types/stateBill";
import {
  countProvisionsChargedNationalInfluence,
  SUBSIDY_BILL_CATEGORIES,
  UNION_LAW_BILL_CATEGORIES,
} from "@shared/constants/legislation";
import { OPERATING_SECTOR_TYPES, type OperatingSectorType } from "@/lib/constants/corporations";
import { UNION_LAW_BIAS_MIN, UNION_LAW_BIAS_MAX, clampUnionLawBias } from "@/lib/labour/unionLaws";
import { getEraContext } from "@/lib/era/context";
import { isLegislationTypeFileable } from "@/lib/era/legislationCatalog";
import { stampTaxSliderProvisions } from "@/lib/politicalLegislation/taxSlider";
import type { GameState } from "@/lib/db/types/gameState";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { loadReviewedLawCatalog } from "@/lib/resetLegislation/loadReviewedCatalog";
import type { ResetCountry } from "@/lib/resetLegislation/fundingOwner";
import type { LawChoice } from "@/lib/resetLegislation/rules/eligibility";
import { resetTaxesFor } from "@/lib/resetLegislation/taxCatalog";
import { resolveResetTaxProvisionFields } from "@/lib/resetLegislation/resolveTaxProvision";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";

const US_V2_STATE_REDISTRICTING_IDS: ReadonlySet<string> = new Set([
  "us_state_redistricting_authority",
  "us_state_compactness",
  "us_state_fairness",
]);

export type ValidateStateBillProvisionsResult =
  | {
      ok: true;
      provisions: StateBillProvision[] | undefined;
      /** Provisions charged national influence on the shared cost ladder. */
      influenceProvisionCount: number;
    }
  | { ok: false; status: number; error: string };

function isSubsidyType(type: unknown): type is "subsidy" | "end_subsidy" {
  return type === "subsidy" || type === "end_subsidy";
}

function isUnionLawType(type: unknown): type is "union_law" {
  return type === "union_law";
}

/**
 * The provision gate every sub-national bill passes through, whether a member
 * proposes it directly or a governor queues it for a party NPP to introduce.
 * Validates and normalizes the provisions (reviewed v2 law selections and tax
 * rates, legacy policy rows, subsidies) and runs the duplicate and current-law
 * checks against the region's active bills. It charges nothing and writes
 * nothing.
 */
export async function validateStateBillProvisions(
  db: Db,
  args: {
    countryId: CountryId;
    stateId: string;
    gameState: GameState | null;
    category?: string;
    provisions?: unknown[];
  }
): Promise<ValidateStateBillProvisionsResult> {
  const { countryId, stateId, gameState: gameStateForTurn, category, provisions } = args;
  const resetLegislationV2 =
    resetSystemVersionsForCountry(gameStateForTurn, RESET_V2_READY, countryId).legislation === "v2";
  if (
    !resetLegislationV2 &&
    provisions?.some(
      (provision) =>
        typeof provision === "object" &&
        provision !== null &&
        "type" in provision &&
        provision.type === "reset_law"
    )
  ) {
    return {
      ok: false,
      status: 409,
      error: "Reviewed legislation is unavailable. Refresh the page before proposing.",
    };
  }
  // Reviewed v2 bills deliberately use `custom` for multi-domain drafts. Legacy
  // custom bills remain flavor-only and cannot smuggle mechanical provisions.
  const effectiveProvisions = category === "custom" && !resetLegislationV2 ? [] : provisions;
  const rawResetSelections = (Array.isArray(effectiveProvisions) ? effectiveProvisions : []).filter(
    (
      provision
    ): provision is {
      type: "reset_law";
      familyId?: unknown;
      scope?: unknown;
      regionId?: unknown;
      choice?: unknown;
    } =>
      typeof provision === "object" &&
      provision !== null &&
      "type" in provision &&
      provision.type === "reset_law"
  );
  const validatedResetLawProvisions: ResetLawProvision[] = [];
  if (rawResetSelections.length > 0) {
    if (!isResetV2Country(countryId)) {
      return { ok: false, status: 400, error: "Legislation v2 is unavailable in this country." };
    }
    const resetSelections: Array<{
      type: "reset_law";
      familyId: string;
      scope: "regional";
      regionId: string;
      choice: LawChoice;
    }> = [];
    for (const selection of rawResetSelections) {
      if (
        selection.scope !== "regional" ||
        typeof selection.regionId !== "string" ||
        selection.regionId.toUpperCase() !== stateId ||
        typeof selection.familyId !== "string" ||
        typeof selection.choice !== "string"
      ) {
        return {
          ok: false,
          status: 400,
          error: "Each v2 regional law selection must identify its family and region.",
        };
      }
      resetSelections.push({
        type: "reset_law",
        familyId: selection.familyId,
        scope: "regional",
        regionId: selection.regionId,
        choice: selection.choice as LawChoice,
      });
    }
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          resetWorldId: 1,
          startingYear: 1,
          currentYear: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    );
    if (
      !gameState?.resetWorldId ||
      resetSystemVersionsForCountry(gameState, RESET_V2_READY, countryId).legislation !== "v2"
    ) {
      return { ok: false, status: 409, error: "Legislation v2 is not enabled." };
    }
    const catalog = await loadReviewedLawCatalog({
      db,
      worldId: gameState.resetWorldId,
      country: countryId as ResetCountry,
      scope: "regional",
      regionId: stateId,
      year: gameState.currentYear ?? gameState.startingYear ?? 1991,
    });
    const seen = new Set<string>();
    for (const selection of resetSelections) {
      if (seen.has(selection.familyId)) {
        return {
          ok: false,
          status: 400,
          error: "Each v2 regional law family may appear once for this region.",
        };
      }
      const family = catalog.find((candidate) => candidate.familyId === selection.familyId);
      const entry = family?.options.find(
        (candidate) => candidate.option.choice === selection.choice
      );
      if (!family || !entry || entry.option.choice === entry.currentChoice) {
        return { ok: false, status: 400, error: "This v2 regional law option is unavailable." };
      }
      seen.add(family.familyId);
      validatedResetLawProvisions.push({
        type: "reset_law",
        familyId: family.familyId,
        scope: "regional",
        regionId: stateId,
        choice: entry.option.choice,
        reviewedOption: entry.option,
        titleSnapshot: entry.title,
        descriptionSnapshot: entry.description,
        currentLawSnapshot: family.currentLaw,
        currentLawDescriptionSnapshot: family.currentLawDescription,
        currentChoiceSnapshot: entry.currentChoice,
        currentAnnualAllocationSnapshot: entry.currentAnnualAllocation,
        annualAllocationDeltaSnapshot: entry.annualAllocationDelta,
        overseeingSeatIdSnapshot: null,
        overseeingAgencyIdSnapshot: family.overseeingAgencyId,
        primaryMetricEffectsSnapshot: entry.primaryMetricEffects,
        balanceBasis: entry.balanceBasis,
      });
    }
    const duplicateProgramBill = await stateBillsCollection(db).findOne({
      stateId,
      countryId,
      status: { $nin: STATE_TERMINAL_STATUSES },
      provisions: {
        $elemMatch: {
          type: "reset_law",
          familyId: { $in: [...seen] },
        },
      },
    });
    if (duplicateProgramBill) {
      return {
        ok: false,
        status: 409,
        error: "An active bill already contains one of these v2 law families.",
      };
    }
  }
  const legacyEffectiveProvisions = (
    Array.isArray(effectiveProvisions) ? effectiveProvisions : []
  ).filter(
    (provision) =>
      !(
        typeof provision === "object" &&
        provision !== null &&
        "type" in provision &&
        provision.type === "reset_law"
      )
  );
  const regionalResetTaxes = isResetV2Country(countryId)
    ? resetTaxesFor(countryId as ResetCountry, "regional")
    : [];
  const regionalResetTaxIds = new Set(
    regionalResetTaxes.map((tax) => tax.existingLegislationTypeId)
  );
  const isUsState = countryHasFeature("usLib", countryId);
  if (
    resetLegislationV2 &&
    legacyEffectiveProvisions.some((provision) => {
      // Subsidies sit outside the reviewed law catalog: they act on corporate
      // margins, not on a law family, so a v2 world keeps proposing them as-is.
      if (
        typeof provision === "object" &&
        provision !== null &&
        "type" in provision &&
        isSubsidyType(provision.type)
      ) {
        return false;
      }
      if (
        isUsState &&
        typeof provision === "object" &&
        provision !== null &&
        "type" in provision &&
        isUnionLawType(provision.type)
      ) {
        return false;
      }
      const legislationTypeId =
        typeof provision === "object" && provision !== null && "legislationTypeId" in provision
          ? String(provision.legislationTypeId)
          : "";
      if (isUsState && US_V2_STATE_REDISTRICTING_IDS.has(legislationTypeId)) {
        return false;
      }
      return !regionalResetTaxIds.has(legislationTypeId);
    })
  ) {
    return {
      ok: false,
      status: 409,
      error: "This world accepts only reviewed regional law, tax and subsidy provisions.",
    };
  }
  const subsidies = new Map<unknown, StateBillProvision>();
  const unionLaws = new Map<unknown, UnionLawProvision>();
  for (const provision of legacyEffectiveProvisions) {
    if (!provision || typeof provision !== "object" || !("type" in provision)) continue;
    if (isUnionLawType(provision.type)) {
      if (!isUsState) {
        return {
          ok: false,
          status: 409,
          error: "Union-law state provisions are only available for US states.",
        };
      }
      const rawUnion = provision as { type: "union_law"; bias?: unknown; banAction?: unknown };
      if (rawUnion.banAction !== undefined) {
        return {
          ok: false,
          status: 400,
          error:
            "State union laws set collective bargaining bias only; union bans require national legislation.",
        };
      }
      if (typeof rawUnion.bias !== "number" || !Number.isFinite(rawUnion.bias)) {
        return {
          ok: false,
          status: 400,
          error: "Union-law provisions must specify a numeric bias.",
        };
      }
      if (rawUnion.bias < UNION_LAW_BIAS_MIN || rawUnion.bias > UNION_LAW_BIAS_MAX) {
        return {
          ok: false,
          status: 400,
          error: `Union-law bias must be between ${UNION_LAW_BIAS_MIN} and ${UNION_LAW_BIAS_MAX}.`,
        };
      }
      unionLaws.set(provision, { type: "union_law", bias: clampUnionLawBias(rawUnion.bias) });
      continue;
    }
    if (!isSubsidyType(provision.type)) continue;

    const parsed =
      provision.type === "subsidy"
        ? subsidyProvisionSchema.safeParse(provision)
        : endSubsidyProvisionSchema.safeParse(provision);
    if (!parsed.success) {
      return { ok: false, status: 400, error: "Invalid subsidy provision." };
    }
    const { targetSectorType, targetStrategyId, ...subsidy } = parsed.data;
    const target = {
      ...(targetSectorType ? { targetSectorType: targetSectorType as OperatingSectorType } : {}),
      ...(targetStrategyId ? { targetStrategyId } : {}),
    };
    subsidies.set(provision, { ...subsidy, ...target });
  }

  const sanitizedProvisions: StateBillProvision[] | undefined = Array.isArray(effectiveProvisions)
    ? legacyEffectiveProvisions.map((provision) => {
        const subsidy = subsidies.get(provision);
        if (subsidy) return subsidy;
        const unionLaw = unionLaws.get(provision);
        if (unionLaw) return unionLaw;

        const policyProvision = provision as {
          legislationTypeId?: string;
          policyOptionId?: string;
          effectDirection?: number;
          economic?: number;
          social?: number;
          proposedRate?: number;
        };
        const policyOptionId =
          typeof policyProvision.policyOptionId === "string" &&
          policyProvision.policyOptionId.trim()
            ? policyProvision.policyOptionId.trim()
            : undefined;
        const proposedRate =
          typeof policyProvision.proposedRate === "number" &&
          Number.isFinite(policyProvision.proposedRate)
            ? policyProvision.proposedRate
            : undefined;
        return {
          legislationTypeId: String(policyProvision.legislationTypeId ?? "").trim(),
          ...(policyOptionId ? { policyOptionId } : {}),
          effectDirection: Math.max(
            -1,
            Math.min(1, Math.round(Number(policyProvision.effectDirection) || 0))
          ),
          ...(policyProvision.economic != null
            ? {
                economic: Math.max(-3, Math.min(3, Math.round(Number(policyProvision.economic)))),
              }
            : {}),
          ...(policyProvision.social != null
            ? {
                social: Math.max(-3, Math.min(3, Math.round(Number(policyProvision.social)))),
              }
            : {}),
          ...(proposedRate !== undefined ? { proposedRate } : {}),
        };
      })
    : undefined;

  if (sanitizedProvisions && sanitizedProvisions.length > 0) {
    if (resetLegislationV2) {
      const reviewedTaxes = sanitizedProvisions.flatMap((provision, index) =>
        "legislationTypeId" in provision && regionalResetTaxIds.has(provision.legislationTypeId)
          ? [{ index, provision }]
          : []
      );
      if (
        new Set(reviewedTaxes.map(({ provision }) => provision.legislationTypeId)).size !==
        reviewedTaxes.length
      ) {
        return { ok: false, status: 400, error: "A v2 bill cannot repeat a tax instrument." };
      }
      const legislationTypes = reviewedTaxes.length
        ? await legislationTypesCollection(db)
            .find({
              _id: { $in: reviewedTaxes.map(({ provision }) => provision.legislationTypeId) },
            })
            .toArray()
        : [];
      const legislationTypeById = new Map(legislationTypes.map((type) => [type._id, type]));
      for (const { index, provision } of reviewedTaxes) {
        const legislationType = legislationTypeById.get(provision.legislationTypeId);
        if (!legislationType) {
          return { ok: false, status: 400, error: "Unknown reviewed tax instrument." };
        }
        const resolved = await resolveResetTaxProvisionFields(
          db,
          legislationType,
          provision.proposedRate,
          provision.policyOptionId,
          countryId as ResetCountry,
          "regional",
          stateId
        );
        if (!resolved.ok) {
          return { ok: false, status: 400, error: resolved.error };
        }
        sanitizedProvisions[index] = { ...provision, ...resolved.fields };
      }
    } else {
      const stamped = await stampTaxSliderProvisions(db, sanitizedProvisions, countryId, stateId);
      if (!stamped.ok) {
        return { ok: false, status: 400, error: stamped.error };
      }
      sanitizedProvisions.length = 0;
      sanitizedProvisions.push(...stamped.provisions);
    }
  }
  sanitizedProvisions?.push(...validatedResetLawProvisions);

  const policyProvisionsForCheck = (sanitizedProvisions ?? [])
    .filter(
      (
        provision
      ): provision is {
        legislationTypeId: string;
        policyOptionId?: string;
        effectDirection: number;
      } =>
        !("type" in provision) ||
        (provision.type !== "subsidy" &&
          provision.type !== "end_subsidy" &&
          provision.type !== "union_law" &&
          provision.type !== "reset_law")
    )
    .filter((provision) => provision.legislationTypeId);

  // Era gate: a state bill cannot legislate a type before its historical window.
  // Null year (flag off / legacy) ⇒ every type active, byte-identical.
  const { year: eraYear } = await getEraContext(db);
  for (const provision of policyProvisionsForCheck) {
    if (!isLegislationTypeFileable(provision.legislationTypeId, eraYear)) {
      return { ok: false, status: 400, error: "This legislation is not available in this era." };
    }
  }

  const subsidyProvisionCount = (sanitizedProvisions ?? []).filter(
    (provision) => "type" in provision && isSubsidyType(provision.type)
  ).length;
  const unionLawProvisionCount = (sanitizedProvisions ?? []).filter(
    (provision) => "type" in provision && isUnionLawType(provision.type)
  ).length;

  for (const provision of sanitizedProvisions ?? []) {
    if (
      "type" in provision &&
      (provision.type === "subsidy" || provision.type === "end_subsidy") &&
      provision.scopeType === "sector" &&
      !provision.targetSectorType
    ) {
      return {
        ok: false,
        status: 400,
        error: "Sector-scoped subsidy provisions must specify a target sector type.",
      };
    }
    if (
      "type" in provision &&
      provision.type === "subsidy" &&
      provision.targetSectorType &&
      !OPERATING_SECTOR_TYPES.includes(provision.targetSectorType as OperatingSectorType)
    ) {
      return { ok: false, status: 400, error: `Invalid sector: ${provision.targetSectorType}.` };
    }
  }

  if (
    subsidyProvisionCount > 0 &&
    !SUBSIDY_BILL_CATEGORIES.has(category as Parameters<typeof SUBSIDY_BILL_CATEGORIES.has>[0]) &&
    // A reviewed v2 draft that mixes subsidies with laws or taxes is `custom`.
    !(resetLegislationV2 && category === "custom")
  ) {
    return {
      ok: false,
      status: 400,
      error: "Subsidy provisions can only be included in industry bills.",
    };
  }

  if (
    unionLawProvisionCount > 0 &&
    !UNION_LAW_BILL_CATEGORIES.has(
      category as Parameters<typeof UNION_LAW_BILL_CATEGORIES.has>[0]
    ) &&
    !(resetLegislationV2 && category === "custom")
  ) {
    return {
      ok: false,
      status: 400,
      error: "Union-law provisions can only be included in industry bills.",
    };
  }

  if (category === "industry" && subsidyProvisionCount === 0 && unionLawProvisionCount === 0) {
    return {
      ok: false,
      status: 400,
      error: "Industry bills must contain at least one subsidy provision.",
    };
  }

  const duplicateCheck = await checkDuplicateProvisions(
    db,
    "stateBills",
    { stateId, status: { $nin: STATE_TERMINAL_STATUSES } },
    policyProvisionsForCheck
  );
  if (duplicateCheck) {
    return { ok: false, status: 409, error: duplicateCheck.error };
  }

  const resetLawDuplicateCheck = await checkDuplicateResetLawFamilies(
    db,
    "stateBills",
    { stateId, status: { $nin: STATE_TERMINAL_STATUSES } },
    validatedResetLawProvisions
  );
  if (resetLawDuplicateCheck) {
    return { ok: false, status: 409, error: resetLawDuplicateCheck.error };
  }

  const currentLevelCheck = await checkCurrentPolicyLevel(db, stateId, policyProvisionsForCheck);
  if (currentLevelCheck) {
    return { ok: false, status: 409, error: currentLevelCheck.error };
  }

  return {
    ok: true,
    provisions: sanitizedProvisions,
    influenceProvisionCount: countProvisionsChargedNationalInfluence({
      policyProvisionCount:
        policyProvisionsForCheck.length +
        validatedResetLawProvisions.length +
        unionLawProvisionCount,
      subsidyProvisionCount,
    }),
  };
}
