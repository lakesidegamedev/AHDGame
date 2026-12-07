import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

export type DirectiveAction =
  | { kind: "tier"; value: string }
  | { kind: "keyedTier"; key: string; value: string }
  | { kind: "region"; value: string | null };

export interface DirectiveSettings {
  tierSetting?: string | null;
  tierSettings?: Record<string, string>;
  targetRegionId?: string | null;
}

export function validDirectiveAction(
  action: DirectiveAction,
  mechanics: CabinetPositionMechanics,
  regionIds: readonly string[]
): boolean {
  if (action.kind === "region") {
    return (
      !!mechanics.regionalTarget && (action.value === null || regionIds.includes(action.value))
    );
  }
  const tier =
    action.kind === "tier"
      ? mechanics.tierSetting
      : mechanics.tierSettings?.find((setting) => setting.key === action.key);
  return !!tier?.options.some((option) => option.id === action.value);
}

export function isDirectiveActionEffective(
  action: DirectiveAction,
  current: DirectiveSettings | null,
  mechanics: CabinetPositionMechanics
): boolean {
  if (action.kind === "region") return (current?.targetRegionId ?? null) === action.value;
  if (action.kind === "tier")
    return (current?.tierSetting ?? mechanics.tierSetting?.defaultTier) === action.value;
  const fallback = mechanics.tierSettings?.find(
    (setting) => setting.key === action.key
  )?.defaultTier;
  return (current?.tierSettings?.[action.key] ?? fallback) === action.value;
}

export function directiveActionChanged(
  action: DirectiveAction,
  before: DirectiveSettings | null,
  requested: DirectiveSettings,
  mechanics: CabinetPositionMechanics
): boolean {
  if (action.kind === "region") {
    return (
      requested.targetRegionId !== undefined &&
      requested.targetRegionId === action.value &&
      (before?.targetRegionId ?? null) !== action.value
    );
  }
  if (action.kind === "tier") {
    return (
      requested.tierSetting === action.value &&
      (before?.tierSetting ?? mechanics.tierSetting?.defaultTier) !== action.value
    );
  }
  const defaultTier = mechanics.tierSettings?.find(
    (setting) => setting.key === action.key
  )?.defaultTier;
  return (
    requested.tierSettings?.[action.key] === action.value &&
    (before?.tierSettings?.[action.key] ?? defaultTier) !== action.value
  );
}
