import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { statesCollection } from "@/lib/db/repositories/states";
import { effectTargetLabelFromMetricId } from "@/lib/legislature/metricLabels";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { PRIMARY_POINTS_PER_LEVEL } from "@/lib/politicalLegislation/dynamics";
import { getCategoryDisplayName, getMetricDisplayName } from "@/lib/politicalMetrics/names";
import {
  isPoliticalMetricsCountry,
  type PoliticalMetricsCountryId,
} from "@/lib/politicalMetrics/types";
import type { SupplyScope } from "./programs";
import { spendingChannelBonusSpecs, type ProgramBonusSpec } from "./rules/bonuses";
import { statementLabel, type SupplyStatement, type SupplyStatementLine } from "./rules/statement";

const SECONDARY_POINTS_PER_LEVEL = 5;

const LOWER_IS_BETTER_LEGACY_METRICS = new Set([
  "povertyRate",
  "unemploymentRate",
  "crimeRate",
  "violentCrimeRate",
  "incarcerationRate",
  "recidivismRate",
  "carbonEmissions",
  "airQuality",
  "corruptionIndex",
  "incomeInequality",
  "childPoverty",
  "foodInsecurity",
  "homelessnessRate",
  "uninsuredRate",
  "preventableMortality",
  "infrastructureInvestmentGap",
  "floodRisk",
  "costOfLiving",
  "regulatoryBurden",
]);

function metricHigherIsBetter(metricId: string): boolean {
  const leaf = metricId.includes(".") ? metricId.split(".").pop()! : metricId;
  return !LOWER_IS_BETTER_LEGACY_METRICS.has(leaf);
}

/**
 * UI-only enrichment: attaches policy domains, enacted statute tiers, and
 * real simulation bonus specs (political metric target points, spending-channel
 * saturation curves, and legacy policy metric effects) onto statement lines.
 * Kept strictly off the turn processing path so turn reads stay minimal.
 */
export async function enrichSupplyStatementWithBonuses(
  db: Db,
  scope: SupplyScope,
  statement: SupplyStatement
): Promise<SupplyStatement> {
  if (!statement?.lines?.length) return statement;

  const programIds = [
    ...new Set(
      statement.lines
        .map((line) => line.programId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    ),
  ];

  const hasCategoryChannelLine = statement.lines.some(
    (line) => line.source === "category" && line.baselineAnnual !== null && line.baselineAnnual > 0
  );

  const nonCatalogIds = programIds.filter((id) => !getLaw(id));
  const countryFilter = officialsCountryScope(scope.countryId);
  const stateFilter = scope.stateId ? { _id: scope.stateId, ...countryFilter } : countryFilter;

  const policyStateId =
    scope.stateId ??
    getNationalDocId(scope.countryId) ??
    `${scope.countryId.toLowerCase()}_national`;
  const enactedCountryFilter = countryFilter;

  const [stateRows, policies, enactedRows, legacyTypes] = await Promise.all([
    hasCategoryChannelLine
      ? statesCollection(db)
          .find(stateFilter, { projection: { population: 1 } })
          .toArray()
      : Promise.resolve([]),
    programIds.length
      ? statePoliciesCollection(db)
          .find(
            {
              stateId: policyStateId,
              legislationTypeId: { $in: programIds },
            },
            {
              projection: {
                legislationTypeId: 1,
                policyOptionIndex: 1,
                policyOptionId: 1,
                enactedTurn: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    programIds.length
      ? enactedLawsCollection(db)
          .find(
            {
              ...enactedCountryFilter,
              scope: scope.stateId ? "state" : "national",
              ...(scope.stateId ? { stateId: scope.stateId } : {}),
              legislationTypeId: { $in: programIds },
              repealedAt: { $exists: false },
            },
            {
              projection: {
                legislationTypeId: 1,
                policyOptionIndex: 1,
                enactedAt: 1,
              },
            }
          )
          .sort({ enactedAt: -1 })
          .toArray()
      : Promise.resolve([]),
    nonCatalogIds.length
      ? legislationTypesCollection(db)
          .find(
            { _id: { $in: nonCatalogIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                policyDomain: 1,
                budgetCategory: 1,
                effectTarget: 1,
                effectTargetsWeighted: 1,
                "policyOptions.id": 1,
                "policyOptions.name": 1,
                "policyOptions.explanation": 1,
                "policyOptions.metricEffects": 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
  ]);

  const totalPopulation =
    stateRows.reduce(
      (sum, row) => sum + (typeof row.population === "number" ? row.population : 0),
      0
    ) || null;

  const policyByType = new Map<string, { policyOptionIndex?: number; policyOptionId?: string }>();
  for (const policy of policies) {
    if (!policyByType.has(policy.legislationTypeId)) {
      policyByType.set(policy.legislationTypeId, policy);
    }
  }
  const enactedByType = new Map<string, { policyOptionIndex?: number }>();
  for (const row of enactedRows) {
    if (!enactedByType.has(row.legislationTypeId)) {
      enactedByType.set(row.legislationTypeId, row);
    }
  }
  const legacyByType = new Map(legacyTypes.map((type) => [type._id, type]));
  const politicalCountry: PoliticalMetricsCountryId = isPoliticalMetricsCountry(scope.countryId)
    ? (scope.countryId as PoliticalMetricsCountryId)
    : (COUNTRY_CONFIGS.US.id as PoliticalMetricsCountryId);

  const lines: SupplyStatementLine[] = statement.lines.map((line) => {
    const id = line.programId;
    if (!id) return line;

    // 1. Spending category lines feed metricEngine channels (education, infrastructure, etc.).
    if (line.source === "category") {
      const channelSpecs = spendingChannelBonusSpecs(id, line.baselineAnnual, totalPopulation);
      return channelSpecs.length
        ? {
            ...line,
            domain: line.domain ?? line.category,
            bonuses: channelSpecs,
          }
        : line;
    }

    // 2. Political legislation catalog statutes (national program laws).
    const law = getLaw(id);
    if (law && law.kind !== "tax") {
      const policy = policyByType.get(id);
      const enacted = enactedByType.get(id);
      const rawLevel =
        typeof policy?.policyOptionIndex === "number"
          ? policy.policyOptionIndex
          : typeof enacted?.policyOptionIndex === "number"
            ? enacted.policyOptionIndex
            : (law.baselineLevel ?? 1);
      const level = Math.max(0, Math.min(4, Math.round(rawLevel)));
      const levelInfo = law.levels?.[level];
      const domainName = getCategoryDisplayName(politicalCountry, law.category);
      const bonuses: ProgramBonusSpec[] =
        level > 0
          ? law.targets.map((target) => {
              const points =
                law.kind === "primary"
                  ? PRIMARY_POINTS_PER_LEVEL * level
                  : SECONDARY_POINTS_PER_LEVEL * level * target.weight;
              return {
                metricId: target.metricId,
                metricLabel: getMetricDisplayName(politicalCountry, target.metricId),
                domain: domainName,
                kind: "politicalPoints",
                baseValue: points,
                unit: "pts",
                higherIsBetter: true,
                note:
                  law.kind === "primary"
                    ? `Primary statute (Level ${level})`
                    : `Secondary statute (Level ${level})`,
              };
            })
          : [];
      return {
        ...line,
        domain: domainName,
        enactedLevel: level,
        ...(levelInfo?.name ? { enactedLevelName: levelInfo.name } : {}),
        description: levelInfo?.description ?? law.description,
        ...(bonuses.length ? { bonuses } : {}),
      };
    }

    // 3. Legacy legislationTypes with explicit per-option metricEffects or weighted targets.
    const legacy = legacyByType.get(id);
    if (legacy) {
      const policy = policyByType.get(id);
      const enacted = enactedByType.get(id);
      const idx = policy?.policyOptionIndex ?? enacted?.policyOptionIndex ?? -1;
      const option =
        (idx >= 0 ? legacy.policyOptions?.[idx] : undefined) ??
        (policy?.policyOptionId
          ? legacy.policyOptions?.find((opt) => opt.id === policy.policyOptionId)
          : undefined);
      const domainName = statementLabel(
        legacy.policyDomain ?? legacy.budgetCategory ?? line.category
      );
      const bonuses: ProgramBonusSpec[] = [];
      if (option?.metricEffects?.length) {
        for (const effect of option.metricEffects) {
          if (typeof effect.ratePerTurn !== "number" || effect.ratePerTurn === 0) continue;
          const fullId = `${effect.category}.${effect.metricId}`;
          bonuses.push({
            metricId: fullId,
            metricLabel:
              effectTargetLabelFromMetricId(effect.metricId) ?? statementLabel(effect.metricId),
            domain: domainName,
            kind: "policyMetric",
            baseValue: effect.ratePerTurn,
            unit: "perTurn",
            higherIsBetter: metricHigherIsBetter(effect.metricId),
            note: option.name,
          });
        }
      } else if (legacy.effectTargetsWeighted?.length) {
        for (const target of legacy.effectTargetsWeighted) {
          if (typeof target.weight !== "number" || target.weight === 0) continue;
          bonuses.push({
            metricId: target.metricId,
            metricLabel:
              effectTargetLabelFromMetricId(target.metricId) ?? statementLabel(target.metricId),
            domain: domainName,
            kind: "policyMetric",
            baseValue: target.weight * 10,
            unit: "pts",
            higherIsBetter: metricHigherIsBetter(target.metricId),
            note: option?.name ?? "Enacted statute",
          });
        }
      } else if (legacy.effectTarget?.metricId) {
        const mId = legacy.effectTarget.metricId;
        bonuses.push({
          metricId: mId,
          metricLabel: effectTargetLabelFromMetricId(mId) ?? statementLabel(mId),
          domain: domainName,
          kind: "policyMetric",
          baseValue: 10,
          unit: "pts",
          higherIsBetter: metricHigherIsBetter(mId),
          note: option?.name ?? "Enacted statute",
        });
      }
      return {
        ...line,
        domain: domainName,
        ...(option?.name ? { enactedLevelName: option.name } : {}),
        ...(option?.explanation ? { description: option.explanation } : {}),
        ...(bonuses.length ? { bonuses } : {}),
      };
    }

    return line;
  });

  return { ...statement, lines };
}
