/**
 * Pure scaling of healthcare and education spending categories from enacted
 * mechanical law levers (`healthSpendingScaleMult`, `educationSpendingScaleMult`).
 */
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";

const HEALTH_CATEGORIES = new Set(["healthcare", "health"]);
const EDUCATION_CATEGORIES = new Set(["education"]);

const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

export function applyLawSpendingScale(
  byCategory: Record<string, number>,
  lawLevers: Partial<LawLevers> | null | undefined
): Record<string, number> {
  if (!lawLevers) return byCategory;
  const healthMult = clamp(lawLever(lawLevers, "healthSpendingScaleMult"), 0.82, 1.18);
  const educationMult = clamp(lawLever(lawLevers, "educationSpendingScaleMult"), 0.85, 1.15);
  if (healthMult === 1 && educationMult === 1) return byCategory;
  const out: Record<string, number> = {};
  for (const [key, amount] of Object.entries(byCategory)) {
    if (amount > 0 && HEALTH_CATEGORIES.has(key)) {
      out[key] = amount * healthMult;
    } else if (amount > 0 && EDUCATION_CATEGORIES.has(key)) {
      out[key] = amount * educationMult;
    } else {
      out[key] = amount;
    }
  }
  return out;
}
