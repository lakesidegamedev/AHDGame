import type { Db, Document } from "mongodb";
import { ObjectId } from "mongodb";
import type { SubsidyProvision, EndSubsidyProvision } from "@/lib/db/types/legislation";
import type { Subsidy } from "@/lib/db/types/subsidy";
import type { SentimentPulse } from "@/lib/db/types/sentimentPulse";
import { sectorPolicyTargetMatches, type OperatingSectorType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import { fireSubsidyCreatedPulse, fireSubsidyEndedPulse } from "@/lib/corporations/sentimentEvents";
import { sentimentPulsesCollection } from "@/lib/db/repositories/sentimentPulses";
import { subsidiesCollection } from "@/lib/db/repositories/subsidies";
import { computeConditionedSubsidyModifier } from "@/lib/politicalEconomy/rules/subsidyReform";

/** Fixed margin bonus applied per qualifying subsidy (percentage points). */
export const SUBSIDY_MARGIN_BONUS = 7.5;

/**
 * Check whether a corporation sector qualifies for a given subsidy.
 *
 * Qualification rules:
 * - scopeType "economy_wide": all sectors qualify (subject to domestic-only filter)
 * - scopeType "sector": sectorType must match targetSectorType
 * - targetStrategyId: if set, sector.strategyId (default "standard") must match
 * - domesticOnly national: corp HQ country must match subsidy countryId
 * - domesticOnly state: corp HQ state must match subsidy stateId
 */
export function corpQualifiesForSubsidy(
  subsidy: Subsidy,
  corpHqState: string,
  sectorType: OperatingSectorType,
  sectorStateId: string,
  sectorStrategyId: string | undefined,
  sectorCountryId?: CountryId,
  corpCountryId?: CountryId
): boolean {
  // Scope filter: only apply subsidies in the right territory
  if (subsidy.scope === "state") {
    // State subsidies only apply to sectors operating IN that state
    if (sectorStateId !== subsidy.stateId) return false;
  } else {
    // National subsidies only apply to sectors in the subsidy's country
    if (sectorCountryId !== subsidy.countryId) return false;
  }

  // Sector type filter
  if (
    subsidy.scopeType === "sector" &&
    !sectorPolicyTargetMatches(subsidy.targetSectorType, sectorType)
  )
    return false;

  // Strategy filter — default to "standard" when no strategyId set
  if (subsidy.targetStrategyId != null) {
    const effectiveStrategy = sectorStrategyId ?? "standard";
    if (effectiveStrategy !== subsidy.targetStrategyId) return false;
  }

  // Domestic-only filter
  if (subsidy.domesticOnly) {
    if (subsidy.scope === "state") {
      // State subsidy domestic = corp HQ'd in the same state
      if (corpHqState !== subsidy.stateId) return false;
    } else {
      // National subsidy domestic = corp HQ'd in the same country
      if (corpCountryId !== subsidy.countryId) return false;
    }
  }

  return true;
}

export interface SubsidyModifierOptions {
  politicalEconomyV2Enabled?: boolean;
  /** Physical utilization ratio in [0, 1]; idle shell firms receive zero relief under V2. */
  utilizationRatio?: number;
  /** Jurisdiction subsidy-cap fill ratio in [0, 1] when GDP ceiling binds. */
  budgetFillRatio?: number;
}

/**
 * Compute the total subsidy margin modifier (in percentage points) for a sector.
 * Federal and state subsidies stack; under V2 relief is utilization- and budget-cap-conditioned.
 */
export function getSubsidyMarginModifier(
  subsidies: Subsidy[],
  corpHqState: string,
  sectorType: OperatingSectorType,
  sectorStateId: string,
  sectorStrategyId: string | undefined,
  sectorCountryId?: CountryId,
  corpCountryId?: CountryId,
  options?: SubsidyModifierOptions
): number {
  let total = 0;
  for (const s of subsidies) {
    if (!s.active) continue;
    if (
      corpQualifiesForSubsidy(
        s,
        corpHqState,
        sectorType,
        sectorStateId,
        sectorStrategyId,
        sectorCountryId,
        corpCountryId
      )
    ) {
      total += SUBSIDY_MARGIN_BONUS * ((s.intensityPercent ?? 100) / 100);
    }
  }
  if (options?.politicalEconomyV2Enabled === true) {
    return computeConditionedSubsidyModifier({
      baseMarginBonusPp: total,
      utilizationRatio: options.utilizationRatio ?? 1,
      budgetFillRatio: options.budgetFillRatio ?? 1,
    });
  }
  return total;
}

/**
 * Upsert a subsidy document when an industry bill provision is enacted.
 * Uses a composite key so re-enacting the same scope replaces rather than duplicates.
 */
export async function applySubsidyProvision(
  db: Db,
  countryId: CountryId,
  scope: "national" | "state",
  stateId: string | undefined,
  provision: SubsidyProvision,
  sourceBillId: ObjectId
): Promise<void> {
  const now = new Date();
  const filter: Record<string, unknown> = {
    countryId,
    scope,
    stateId: stateId ?? null,
    scopeType: provision.scopeType,
    targetSectorType: provision.targetSectorType ?? null,
    targetStrategyId: provision.targetStrategyId ?? null,
  };

  await subsidiesCollection(db).updateOne(
    filter,
    {
      $set: { domesticOnly: provision.domesticOnly, active: true, sourceBillId, updatedAt: now },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  if (provision.scopeType === "sector" && provision.targetSectorType) {
    await fireSubsidyCreatedPulse(db, provision.targetSectorType, countryId);
  }
}

/**
 * Remove (deactivate) a subsidy when an end_subsidy provision is enacted.
 * Marks active=false rather than deleting, preserving the audit trail.
 */
export async function applyEndSubsidyProvision(
  db: Db,
  countryId: CountryId,
  scope: "national" | "state",
  stateId: string | undefined,
  provision: EndSubsidyProvision
): Promise<void> {
  const filter: Record<string, unknown> = {
    countryId,
    scope,
    stateId: stateId ?? null,
    scopeType: provision.scopeType,
    targetSectorType: provision.targetSectorType ?? null,
    targetStrategyId: provision.targetStrategyId ?? null,
    active: true,
  };

  await subsidiesCollection(db).updateMany(filter, {
    $set: { active: false, updatedAt: new Date() },
  });

  if (provision.scopeType === "sector" && provision.targetSectorType) {
    await fireSubsidyEndedPulse(db, provision.targetSectorType, countryId);
  }
}

/** Upsert or deactivate a national subsidy from a federal omnibus spending bill. */
export async function applyOmnibusSubsidyChange(
  db: Db,
  countryId: CountryId,
  change: {
    scopeType: "economy_wide" | "sector";
    targetSectorType?: OperatingSectorType;
    domesticOnly: boolean;
    percent: number;
  },
  sourceBillId: ObjectId
): Promise<void> {
  const now = new Date();
  const clamped = Math.max(0, Math.min(200, Math.round(change.percent)));
  const filter: Record<string, unknown> = {
    countryId,
    scope: "national",
    stateId: null,
    scopeType: change.scopeType,
    targetSectorType: change.scopeType === "sector" ? (change.targetSectorType ?? null) : null,
    targetStrategyId: null,
  };
  if (clamped <= 0) {
    await subsidiesCollection(db).updateMany(
      { ...filter, active: true },
      { $set: { active: false, intensityPercent: 0, updatedAt: now } }
    );
    if (change.scopeType === "sector" && change.targetSectorType) {
      await fireSubsidyEndedPulse(db, change.targetSectorType, countryId);
    }
    return;
  }
  await subsidiesCollection(db).updateOne(
    filter,
    {
      $set: {
        domesticOnly: change.domesticOnly,
        intensityPercent: clamped,
        active: true,
        sourceBillId,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );
  if (change.scopeType === "sector" && change.targetSectorType) {
    await fireSubsidyCreatedPulse(db, change.targetSectorType, countryId);
  }
}

/** Batch-apply all omnibus national subsidy updates in one bulkWrite + pulse insertMany. */
export async function applyOmnibusSubsidyChangesBatch(
  db: Db,
  countryId: CountryId,
  changes: readonly {
    scopeType: "economy_wide" | "sector";
    targetSectorType?: OperatingSectorType;
    domesticOnly: boolean;
    percent: number;
  }[],
  sourceBillId: ObjectId
): Promise<void> {
  if (changes.length === 0) return;
  const now = new Date();
  const bulkOps = [];
  const pulses: Omit<SentimentPulse, "_id">[] = [];

  for (const change of changes) {
    const clamped = Math.max(0, Math.min(200, Math.round(change.percent)));
    const targetSector = change.scopeType === "sector" ? (change.targetSectorType ?? null) : null;
    const baseFilter: Record<string, unknown> = {
      countryId,
      scope: "national",
      stateId: null,
      scopeType: change.scopeType,
      targetSectorType: targetSector,
      targetStrategyId: null,
    };
    if (clamped <= 0) {
      bulkOps.push({
        updateMany: {
          filter: { ...baseFilter, active: true },
          update: { $set: { active: false, intensityPercent: 0, updatedAt: now } },
        },
      });
      if (change.scopeType === "sector" && change.targetSectorType) {
        pulses.push({
          scope: "sector",
          sectorType: change.targetSectorType,
          countryId,
          initialImpact: -0.1,
          decayRate: 0.85,
          createdAt: now,
          eventType: "subsidy_ended",
        });
      }
    } else {
      bulkOps.push({
        updateOne: {
          filter: baseFilter,
          update: {
            $set: {
              domesticOnly: change.domesticOnly,
              intensityPercent: clamped,
              active: true,
              sourceBillId,
              updatedAt: now,
            },
            $setOnInsert: { createdAt: now },
          },
          upsert: true,
        },
      });
      if (change.scopeType === "sector" && change.targetSectorType) {
        pulses.push({
          scope: "sector",
          sectorType: change.targetSectorType,
          countryId,
          initialImpact: 0.1,
          decayRate: 0.85,
          createdAt: now,
          eventType: "subsidy_created",
        });
      }
    }
  }

  await subsidiesCollection<Document>(db).bulkWrite(bulkOps);
  if (pulses.length > 0) {
    await sentimentPulsesCollection<Document>(db).insertMany(pulses as SentimentPulse[]);
  }
}

/** Load all active subsidies for the current turn. */
export async function getActiveSubsidies(db: Db): Promise<Subsidy[]> {
  return subsidiesCollection(db).find({ active: true }).toArray();
}
