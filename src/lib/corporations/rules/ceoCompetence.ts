/**
 * Pure CEO-level operational competence profile for NPP executives (levels 1-10),
 * modulated by dynamic parent-CEO alignment and compensation tier.
 *
 * Higher-level, well-aligned CEOs make sharper operational decisions (faster
 * pricing posture tuning, proactive logistics headroom, tighter M&A valuation
 * discipline, and quicker strategy adaptation) without fabricating revenue or
 * breaking market clearing physics.
 */
import { CEO_MAX_LEVEL } from "./nppCeoCareer";
import { ceoAlignmentEffects, type CeoCompensationTier } from "./subsidiaryGovernance";

export interface CeoCompetenceProfile {
  /** Normalized level in [1, 10]. */
  level: number;
  /** Smooth scaling factor in [0, 1] after alignment modulation. */
  skillFactor: number;
  /** Scales pricing posture step responsiveness within safe anti-oscillation bounds. */
  pricingStepScale: number;
  /** Extra sector slots of logistics headroom a senior CEO builds ahead of expansion. */
  logisticsHeadroomTarget: number;
  /** Max asking-price ratio to greenfield replacement cost when evaluating listed sectors. */
  mnaMaxReplacementRatio: number;
  /** Capital deployment multiplier on verified shortage reinvestment (bounded around 1). */
  reinvestDisciplineMult: number;
  /** Turn adjustment applied to non-capacity strategy review cadence (-2 faster to +4 slower). */
  strategyCadenceDelta: number;
}

export function ceoCompetenceProfile(
  rawLevel: number | undefined,
  alignment?: number,
  compensationTier: CeoCompensationTier = "market"
): CeoCompetenceProfile {
  const safe =
    typeof rawLevel === "number" && Number.isFinite(rawLevel)
      ? Math.min(CEO_MAX_LEVEL, Math.max(1, Math.round(rawLevel)))
      : 1;
  const baseSkill = (safe - 1) / (CEO_MAX_LEVEL - 1);
  const effects =
    alignment != null || compensationTier !== "market"
      ? ceoAlignmentEffects(alignment, compensationTier)
      : null;
  const skillFactor = effects ? baseSkill * effects.competenceScale : baseSkill;
  return {
    level: safe,
    skillFactor,
    pricingStepScale: 0.5 + 0.5 * skillFactor,
    logisticsHeadroomTarget: safe >= 6 && (effects?.competenceScale ?? 1) >= 0.85 ? 1 : 0,
    mnaMaxReplacementRatio: 0.7 + 0.15 * skillFactor,
    reinvestDisciplineMult: 1.0 + 0.25 * skillFactor,
    strategyCadenceDelta: effects?.strategyCadenceDelta ?? 0,
  };
}
