import { AsyncLocalStorage } from "node:async_hooks";
import { readEnv } from "@/lib/config/read";
import { runtimeConfig } from "@/lib/config/runtime";

export interface AppropriationsRuntimeFlags {
  startTurn: number | null;
  enforceAnnualAppropriations: boolean;
  universalTaxesEnabled: boolean;
}

export interface AppropriationsGameStateSlice {
  preset?: string;
  appropriationsEnabled?: boolean;
  appropriationsStartTurn?: number;
  annualAppropriationsEnforcementEnabled?: boolean;
  universalTaxesEnabled?: boolean;
  currentTurn?: number;
}

const runtimeScope = new AsyncLocalStorage<AppropriationsRuntimeFlags>();

export function isAnnualAppropriationsDefaultPreset(preset: unknown): boolean {
  return (
    typeof preset === "string" &&
    (preset === "2027" || preset === "2027-default" || preset.startsWith("2027-"))
  );
}

export function envAppropriationsStartTurn(): number | null {
  const raw = readEnv("AHD_APPROPRIATIONS_START_TURN");
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const turn = Number(raw);
  return Number.isSafeInteger(turn) ? turn : null;
}

export function envUniversalTaxesEnabled(): boolean {
  return readEnv("AHD_UNIVERSAL_TAXES_ENABLED") === "true";
}

export function resolveAppropriationsFlagsFromGameState(
  state: AppropriationsGameStateSlice | null | undefined
): AppropriationsRuntimeFlags {
  const presetDefaultsOn = isAnnualAppropriationsDefaultPreset(state?.preset);
  const validStoredStartTurn =
    typeof state?.appropriationsStartTurn === "number" &&
    Number.isSafeInteger(state.appropriationsStartTurn) &&
    state.appropriationsStartTurn >= 1
      ? state.appropriationsStartTurn
      : null;

  const startTurn =
    state?.appropriationsEnabled === true
      ? (validStoredStartTurn ??
        Math.max(1, typeof state.currentTurn === "number" ? state.currentTurn : 1))
      : state?.appropriationsEnabled === false
        ? null
        : (envAppropriationsStartTurn() ?? (presetDefaultsOn ? (validStoredStartTurn ?? 1) : null));

  const enforceAnnualAppropriations =
    typeof state?.annualAppropriationsEnforcementEnabled === "boolean"
      ? state.annualAppropriationsEnforcementEnabled
      : runtimeConfig.annualAppropriationsEnforcement() || presetDefaultsOn;

  const universalTaxes =
    typeof state?.universalTaxesEnabled === "boolean"
      ? state.universalTaxesEnabled
      : envUniversalTaxesEnabled();

  return {
    startTurn,
    enforceAnnualAppropriations,
    universalTaxesEnabled: universalTaxes,
  };
}

export function runWithAppropriationsFlags<T>(flags: AppropriationsRuntimeFlags, work: () => T): T {
  return runtimeScope.run(flags, work);
}

export function getScopedAppropriationsFlags(): AppropriationsRuntimeFlags | undefined {
  return runtimeScope.getStore();
}

export function annualAppropriationsEnforcement(): boolean {
  const scoped = runtimeScope.getStore();
  if (scoped !== undefined) return scoped.enforceAnnualAppropriations;
  return runtimeConfig.annualAppropriationsEnforcement();
}

export function universalTaxesEnabled(): boolean {
  const scoped = runtimeScope.getStore();
  if (scoped !== undefined) return scoped.universalTaxesEnabled;
  return envUniversalTaxesEnabled();
}
