/** What a game setting can hold and still be worth recording by value. */
export type SwitchValue = boolean | number | string;
export type SwitchReading = Record<string, SwitchValue>;

export interface SwitchChange {
  key: string;
  /** null when the setting did not exist before, or no longer exists. */
  from: SwitchValue | null;
  to: SwitchValue | null;
}

/** Numbers the turn itself keeps in gameConfig. They move every turn and nobody sets them. */
const ENGINE_KEPT_NUMBERS: ReadonlySet<string> = new Set([
  "commodityNominalPriceIndex",
  "commodityNominalPriceIndexTurn",
  "marketGuardReferenceMcap",
  "marketGuardReferenceFundamentalMcap",
  "marketGuardReferenceTurn",
  "marketSystemModeUpdatedTurn",
]);

/** Text settings that choose a mode. Every other text field is left out: some hold webhook secrets. */
const MODE_KEYS: ReadonlySet<string> = new Set([
  "electricityNetworkMode",
  "legacyTechMode",
  "maintenanceMode",
  "marketGovernorGlideMode",
  "marketSystemMode",
  "outputBasis",
  "savingsAccountsMode",
  "simTurnPhaseMode",
  "turnEngineVersion",
]);

/** Pick out the settings whose value decides how the world behaves. */
export function readSwitches(config: object | null | undefined): SwitchReading {
  const reading: SwitchReading = {};
  for (const [key, value] of Object.entries(config ?? {})) {
    if (typeof value === "boolean") reading[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) {
      if (!ENGINE_KEPT_NUMBERS.has(key)) reading[key] = value;
    } else if (typeof value === "string" && MODE_KEYS.has(key)) reading[key] = value;
  }
  return reading;
}

/** Every setting that differs between two readings, in name order. */
export function diffSwitches(before: SwitchReading, after: SwitchReading): SwitchChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.flatMap((key) => {
    const from = Object.hasOwn(before, key) ? before[key]! : null;
    const to = Object.hasOwn(after, key) ? after[key]! : null;
    return from === to ? [] : [{ key, from, to }];
  });
}

/** One plain line per change, for the admin log. */
export function describeSwitchChanges(changes: readonly SwitchChange[]): string {
  const show = (value: SwitchValue | null) => (value === null ? "not set" : String(value));
  return changes.map(({ key, from, to }) => `${key}: ${show(from)} to ${show(to)}`).join("; ");
}
