import { readMetricEffectMultiplier } from "@/lib/appropriations/rules/effectStrength";
import type { ResetLawProgramDocument } from "../program";

export interface LawProgramDelivery {
  familyId: string;
  implementationFactor: number;
  metricEffectMultiplier?: number;
  /** True when the program has no settlement row yet because its first annual funding round has not run. */
  awaitingFirstFunding?: boolean;
}

export function lawProgramMetricStrength(row: LawProgramDelivery | undefined): number {
  if (!row) return 0;
  const { implementationFactor, metricEffectMultiplier } = row;
  if (
    !Number.isFinite(implementationFactor) ||
    implementationFactor < 0 ||
    implementationFactor > 1
  ) {
    throw new Error(`Invalid implementation factor for ${row.familyId}`);
  }
  return readMetricEffectMultiplier(implementationFactor, metricEffectMultiplier);
}

export interface CombinedLawMetricEffect {
  metricId: string;
  favorableNormalizedPoints: number;
  contributingPrograms: string[];
}

/**
 * Portable read model for enacted-law pressure on outcomes. The observed metric
 * remains owned by its source system; this is a transparent modeled influence,
 * scaled by the program's last funded delivery.
 */
export function combineLawProgramEffects(
  programs: readonly Pick<ResetLawProgramDocument, "familyId" | "primaryMetricEffects">[],
  delivery: readonly LawProgramDelivery[]
): CombinedLawMetricEffect[] {
  const deliveryByFamily = new Map(delivery.map((row) => [row.familyId, row]));
  const combined = new Map<string, CombinedLawMetricEffect>();
  for (const program of programs) {
    const factor = lawProgramMetricStrength(deliveryByFamily.get(program.familyId));
    if (factor === 0) continue;
    for (const effect of program.primaryMetricEffects) {
      if (!/^\d{2}$/.test(effect.metricId) || !Number.isFinite(effect.favorableNormalizedPoints)) {
        throw new Error(`Invalid metric effect for ${program.familyId}`);
      }
      const current = combined.get(effect.metricId) ?? {
        metricId: effect.metricId,
        favorableNormalizedPoints: 0,
        contributingPrograms: [],
      };
      current.favorableNormalizedPoints += effect.favorableNormalizedPoints * factor;
      if (!current.contributingPrograms.includes(program.familyId)) {
        current.contributingPrograms.push(program.familyId);
      }
      combined.set(effect.metricId, current);
    }
  }
  return [...combined.values()]
    .map((effect) => ({
      ...effect,
      favorableNormalizedPoints: Math.max(
        -1,
        Math.min(1, Number(effect.favorableNormalizedPoints.toFixed(4)))
      ),
      contributingPrograms: [...effect.contributingPrograms].sort(),
    }))
    .sort((a, b) => a.metricId.localeCompare(b.metricId));
}
