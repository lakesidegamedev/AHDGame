import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import { ensureGovernmentApproval } from "@/lib/approval/ensureGovernmentApproval";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { type Db, ObjectId } from "mongodb";
import type { CrisisEffect } from "@/lib/db/types/crisis";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import { boardDeltaForLegacyEffect } from "@/lib/politicalLegislation/legacyEffectBridge";
import {
  applyBoardValueDeltasByRegion,
  type BoardDelta,
} from "@/lib/politicalLegislation/boardWrite";
import type { CharacterStats, StatKey } from "@/lib/stats/statsConstants";
import { STAT_MIN, STAT_MAX } from "@/lib/stats/statsConstants";
import { resolveCrisisMetricPath } from "@/lib/crises/rules/metricPath";
import { approvalGroupBuckets, isTargetedApprovalGroup } from "@/lib/crises/rules/approvalGroups";
import { clampCrisisInteractionInflationDelta } from "@/lib/crises/rules/inflationShock";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Document } from "mongodb";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";

/**
 * Clamp a stat value to the legal [STAT_MIN, STAT_MAX] range.
 */
function clampStat(value: number): number {
  return Math.min(STAT_MAX, Math.max(STAT_MIN, value));
}

/**
 * Apply crisis effects to the actual game collections:
 * - macroMetrics + politicalMetrics (for metric effects)
 * - governmentApproval (for approval effects)
 * - corporateSectors (for profitMargin effects)
 * - federalBudget (for inflation effects)
 * - characters (for stat effects)
 */
export async function applyCrisisEffects(
  db: Db,
  effects: CrisisEffect[],
  targetStateIds: string[],
  affectedCountries: string[],
  affectedCharacterIds?: ObjectId[]
): Promise<void> {
  const metricEffects = effects.filter((e) => e.targetType === "metric");
  const approvalEffects = effects.filter((e) => e.targetType === "approval");
  const profitMarginEffects = effects.filter((e) => e.targetType === "profitMargin");
  const inflationEffects = effects.filter((e) => e.targetType === "inflation");
  const statEffects = effects.filter((e) => e.targetType === "stat");

  if (metricEffects.length > 0) {
    await applyMetricEffects(db, targetStateIds, metricEffects);
  }

  if (approvalEffects.length > 0) {
    await applyApprovalEffects(db, affectedCountries, approvalEffects, affectedCharacterIds);
  }

  if (profitMarginEffects.length > 0) {
    await applyProfitMarginEffects(db, targetStateIds, profitMarginEffects);
  }

  if (inflationEffects.length > 0) {
    await applyInflationEffects(db, affectedCountries, inflationEffects);
  }

  if (statEffects.length > 0 && affectedCharacterIds && affectedCharacterIds.length > 0) {
    await applyStatEffects(db, affectedCharacterIds, statEffects);
  }
}

/**
 * Crisis inflation shock, bounded so one-shot hits cannot jump CPI by multiple points
 * outside the per-turn inflation engine.
 */
async function applyInflationEffects(
  db: Db,
  affectedCountries: string[],
  effects: CrisisEffect[]
): Promise<void> {
  const rawDelta = effects.reduce((sum, e) => sum + e.value, 0);
  const delta = clampCrisisInteractionInflationDelta(rawDelta);
  if (affectedCountries.length === 0 || delta === 0) return;

  await federalBudgetCollection(db).updateMany(
    { countryId: { $in: affectedCountries } },
    {
      $inc: { "economicFactors.inflationRate": delta },
      $set: { "economicFactors.lastUpdated": new Date() },
    }
  );
}

async function applyMetricEffects(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  const inc: Record<string, number> = {};
  for (const effect of effects) {
    if (effect.metricCategory && effect.metricField) {
      const metricPath = resolveCrisisMetricPath(effect.metricCategory, effect.metricField);
      const path = `${metricPath.category}.${metricPath.field}.value`;
      inc[path] = (inc[path] ?? 0) + effect.value;
    }
  }
  if (Object.keys(inc).length === 0 || targetStateIds.length === 0) return;

  // Macro paths land on macroMetrics; political paths land on each target
  // region's political board.
  const macroInc: Record<string, number> = {};
  const politicalInc: Record<string, number> = {};
  for (const [path, delta] of Object.entries(inc)) {
    (isMacroMetricPath(path) ? macroInc : politicalInc)[path] = delta;
  }

  const writes: Array<Promise<unknown>> = [];
  if (Object.keys(macroInc).length > 0) {
    writes.push(
      macroMetricsCollection(db).updateMany(
        { _id: { $in: targetStateIds } },
        { $inc: macroInc, $set: { lastUpdated: new Date() } }
      )
    );
  }
  // Political effects move the BOARD, as a VALUE shift.
  //
  // A crisis is an EVENT: it damages something and the damage heals. Shifting
  // the value gives exactly that, because the dynamics phase drifts the value
  // back toward its composed target each turn — the board's analogue of the
  // decay the legacy `$inc` relied on. A residual would instead move the
  // country's equilibrium, so one earthquake would permanently redefine how
  // good its infrastructure is. Same reasoning, and the same mode, as the
  // sovereign-default trust hit.
  //
  // Through `applyBoardDelta`, never a dotted `$inc`: board docs key `values`
  // by literal dotted strings, so `{ $inc: { "values.order.safety": d } }` is
  // read as a PATH and quietly creates a nested object nothing reads.
  //
  // The paths are stripped of their trailing `.value` because the bridge takes
  // "category.metricId" — the legacy `$inc` shape carries a third segment.
  const politicalDeltas: BoardDelta[] = [];
  for (const [path, delta] of Object.entries(politicalInc)) {
    const [category, metricId] = path.split(".");
    const hit = boardDeltaForLegacyEffect(category, metricId, delta);
    if (!hit) continue;
    politicalDeltas.push({ familyId: hit.familyId, scoreDelta: hit.scoreDelta });
  }
  if (politicalDeltas.length > 0)
    writes.push(
      applyBoardValueDeltasByRegion(db, new Map(targetStateIds.map((id) => [id, politicalDeltas])))
    );

  await Promise.all(writes);
}

async function applyApprovalEffects(
  db: Db,
  affectedCountries: string[],
  effects: CrisisEffect[],
  affectedCharacterIds?: ObjectId[]
): Promise<void> {
  const nationalEffects = effects.filter((e) => !isTargetedApprovalGroup(e.metricCategory));
  const groupEffects = effects.filter((e) => isTargetedApprovalGroup(e.metricCategory));

  if (nationalEffects.length > 0 && affectedCountries.length > 0) {
    await ensureGovernmentApproval(db, affectedCountries);
    const approvalDelta = nationalEffects.reduce((sum, e) => sum + e.value, 0);
    if (approvalDelta !== 0) {
      await governmentApprovalsCollection<
        Pick<GovernmentApproval, "approvalRating"> & { _id: string }
      >(db).updateMany({ _id: { $in: affectedCountries } }, approvalDeltaUpdate(approvalDelta));
    }
  }

  if (groupEffects.length > 0 && affectedCountries.length > 0) {
    await applyGroupBucketApprovalEffects(
      db,
      affectedCountries,
      groupEffects,
      affectedCharacterIds
    );
  }
}

/**
 * Route group-tagged approval effects (workers, business, reformers, etc.) onto
 * real `Character.bucketApprovals` for the deciding or governing executives,
 * clamped to [-100, 100], instead of collapsing them into national approval.
 */
async function applyGroupBucketApprovalEffects(
  db: Db,
  affectedCountries: string[],
  effects: CrisisEffect[],
  affectedCharacterIds?: ObjectId[]
): Promise<void> {
  const filter: Record<string, unknown> =
    affectedCharacterIds && affectedCharacterIds.length > 0
      ? { _id: { $in: affectedCharacterIds } }
      : {
          countryId: { $in: affectedCountries },
          active: { $ne: false },
          currentOffice: { $ne: null },
        };

  const targets = await charactersCollection<{
    _id: ObjectId;
    countryId?: string;
    bucketApprovals?: Record<string, number>;
  }>(db)
    .find(filter, { projection: { _id: 1, countryId: 1, bucketApprovals: 1 } })
    .toArray();
  if (targets.length === 0) return;

  const ops: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { bucketApprovals: Record<string, number>; updatedAt: Date } };
    };
  }> = [];

  const now = new Date();
  for (const char of targets) {
    const countryId = char.countryId ?? affectedCountries[0];
    if (!countryId) continue;
    const nextBuckets: Record<string, number> = { ...(char.bucketApprovals ?? {}) };
    let changed = false;
    for (const effect of effects) {
      if (!effect.metricCategory || effect.value === 0) continue;
      const buckets = approvalGroupBuckets(effect.metricCategory, countryId);
      for (const bucketId of buckets) {
        const current = nextBuckets[bucketId] ?? 0;
        const clamped = Math.max(-100, Math.min(100, current + effect.value));
        if (clamped !== current) {
          nextBuckets[bucketId] = clamped;
          changed = true;
        }
      }
    }
    if (changed) {
      ops.push({
        updateOne: {
          filter: { _id: char._id },
          update: { $set: { bucketApprovals: nextBuckets, updatedAt: now } },
        },
      });
    }
  }

  if (ops.length > 0) {
    await charactersCollection(db).bulkWrite(ops);
  }
}

async function applyProfitMarginEffects(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  for (const effect of effects) {
    const filter: Record<string, unknown> = { stateId: { $in: targetStateIds } };
    if (effect.sectorType) Object.assign(filter, { sectorType: effect.sectorType });
    if (effect.strategyId) filter.strategyId = effect.strategyId;

    await corporateSectorsCollection<Document>(db).updateMany(filter, [
      {
        $set: {
          profitMargin: {
            $max: [0, { $min: [100, { $add: ["$profitMargin", effect.value] }] }],
          },
        },
      },
    ]);
  }
}

/**
 * Apply stat-loss effects to characters affected by a crisis.
 * Each matching stat is decremented by the effect's value, clamped to [1, 10].
 * Characters without stats are skipped silently.
 */
async function applyStatEffects(
  db: Db,
  characterIds: ObjectId[],
  effects: CrisisEffect[]
): Promise<void> {
  // Build a map: statKey -> total drop
  const dropsByStat: Record<string, number> = {};
  for (const effect of effects) {
    if (!effect.statKey) continue;
    dropsByStat[effect.statKey] = (dropsByStat[effect.statKey] ?? 0) + Math.abs(effect.value);
  }

  const statKeys = Object.keys(dropsByStat);
  if (statKeys.length === 0 || characterIds.length === 0) return;

  // Pull current stats, apply drops, write back
  const chars = await charactersCollection<{ _id: ObjectId; stats?: CharacterStats }>(db)
    .find({ _id: { $in: characterIds } }, { projection: { _id: 1, stats: 1 } })
    .toArray();

  const ops: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { stats: CharacterStats; updatedAt: Date } };
    };
  }> = [];

  for (const char of chars) {
    if (!char.stats) continue;
    const nextStats = { ...char.stats };
    for (const key of statKeys) {
      if (nextStats[key as StatKey] != null) {
        nextStats[key as StatKey] = clampStat(nextStats[key as StatKey] - dropsByStat[key]);
      }
    }
    ops.push({
      updateOne: {
        filter: { _id: char._id },
        update: { $set: { stats: nextStats, updatedAt: new Date() } },
      },
    });
  }

  if (ops.length > 0) {
    await charactersCollection(db).bulkWrite(ops);
  }
}
