/**
 * Pure rules for legislatable national PAC / campaign-finance contribution laws.
 *
 * Legislatures may regulate:
 * - Minimum and maximum single-transaction contribution anchors
 * - Optional per-cycle contribution cap anchors (rolling 96-turn window)
 * - Explicit legality toggles for personal wealth, campaign funds, and corporate giving
 */

export const PAC_CONTRIBUTION_ANCHOR_MIN = 10;
export const PAC_CONTRIBUTION_ANCHOR_MAX = 5_000_000;
export const DEFAULT_PAC_MIN_CONTRIBUTION_ANCHOR = 100;
export const DEFAULT_PAC_MAX_CONTRIBUTION_ANCHOR = 250_000;
export const PAC_CONTRIBUTION_CYCLE_TURNS = 96;
export const PAC_COOLING_OFF_TURNS_MIN = 0;
export const PAC_COOLING_OFF_TURNS_MAX = 96;

export const PAC_CONTRIBUTION_LAW_BILL_CATEGORIES = new Set(["social", "economy", "custom"]);

export interface PacContributionLawSettings {
  minContributionAnchor: number;
  maxContributionAnchor: number;
  /** Optional rolling-cycle cap in anchor units; null means no per-cycle cap. */
  perCycleContributionCapAnchor: number | null;
  allowPersonalPacContributions: boolean;
  allowCampaignFundPacContributions: boolean;
  allowCorporatePacContributions: boolean;
  /** Optional revolving-door cooling-off turns (0..96) after leaving office; null means none. */
  coolingOffTurns?: number | null;
}

export type PacContributionLawOverride = Partial<PacContributionLawSettings>;

export interface PacContributionLawProvisionInput {
  type: "pac_contribution_law";
  minContributionAnchor?: number;
  maxContributionAnchor?: number;
  perCycleContributionCapAnchor?: number | null;
  allowPersonalPacContributions?: boolean;
  allowCampaignFundPacContributions?: boolean;
  allowCorporatePacContributions?: boolean;
  coolingOffTurns?: number | null;
}

export const DEFAULT_PAC_CONTRIBUTION_LAW: PacContributionLawSettings = {
  minContributionAnchor: DEFAULT_PAC_MIN_CONTRIBUTION_ANCHOR,
  maxContributionAnchor: DEFAULT_PAC_MAX_CONTRIBUTION_ANCHOR,
  perCycleContributionCapAnchor: null,
  allowPersonalPacContributions: true,
  allowCampaignFundPacContributions: true,
  allowCorporatePacContributions: true,
  coolingOffTurns: null,
};

const COUNTRY_DEFAULT_OVERRIDES: Record<string, PacContributionLawOverride> = {};

function clampAnchor(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(
    PAC_CONTRIBUTION_ANCHOR_MIN,
    Math.min(PAC_CONTRIBUTION_ANCHOR_MAX, Math.round(value))
  );
}

/**
 * Resolve effective PAC contribution rules for a country from defaults,
 * country-specific baselines, and any enacted legislative overrides.
 */
export function resolvePacContributionLaw(
  countryId: string,
  enactedByCountry?: Record<string, PacContributionLawOverride | undefined> | null
): PacContributionLawSettings {
  const cc = countryId.toUpperCase();
  const countryBase = COUNTRY_DEFAULT_OVERRIDES[cc];
  const enacted = enactedByCountry?.[cc];

  const merged: PacContributionLawSettings = {
    ...DEFAULT_PAC_CONTRIBUTION_LAW,
    ...(countryBase ?? {}),
    ...(enacted ?? {}),
  };

  const minContributionAnchor = clampAnchor(
    merged.minContributionAnchor,
    DEFAULT_PAC_CONTRIBUTION_LAW.minContributionAnchor
  );
  const rawMax = clampAnchor(
    merged.maxContributionAnchor,
    DEFAULT_PAC_CONTRIBUTION_LAW.maxContributionAnchor
  );
  const maxContributionAnchor = Math.max(minContributionAnchor, rawMax);

  let perCycleContributionCapAnchor: number | null = null;
  if (
    typeof merged.perCycleContributionCapAnchor === "number" &&
    Number.isFinite(merged.perCycleContributionCapAnchor) &&
    merged.perCycleContributionCapAnchor > 0
  ) {
    perCycleContributionCapAnchor = clampAnchor(
      merged.perCycleContributionCapAnchor,
      maxContributionAnchor
    );
  }
  const effectiveMaxContributionAnchor =
    perCycleContributionCapAnchor !== null
      ? Math.min(maxContributionAnchor, perCycleContributionCapAnchor)
      : maxContributionAnchor;
  const effectiveMinContributionAnchor = Math.min(
    minContributionAnchor,
    effectiveMaxContributionAnchor
  );

  let coolingOffTurns: number | null = null;
  if (typeof merged.coolingOffTurns === "number" && Number.isFinite(merged.coolingOffTurns)) {
    coolingOffTurns = Math.max(
      PAC_COOLING_OFF_TURNS_MIN,
      Math.min(PAC_COOLING_OFF_TURNS_MAX, Math.round(merged.coolingOffTurns))
    );
  }

  return {
    minContributionAnchor: effectiveMinContributionAnchor,
    maxContributionAnchor: effectiveMaxContributionAnchor,
    perCycleContributionCapAnchor,
    allowPersonalPacContributions: Boolean(merged.allowPersonalPacContributions),
    allowCampaignFundPacContributions: Boolean(merged.allowCampaignFundPacContributions),
    allowCorporatePacContributions: Boolean(merged.allowCorporatePacContributions),
    coolingOffTurns,
  };
}

export function validatePacContributionLawProvision(
  raw: unknown,
  category: string
): { ok: true; provision: PacContributionLawProvisionInput } | { ok: false; error: string } {
  if (!PAC_CONTRIBUTION_LAW_BILL_CATEGORIES.has(category)) {
    return {
      ok: false,
      error:
        "PAC contribution law provisions can only be included in social, economy, or multi-domain bills.",
    };
  }
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Invalid PAC contribution law provision." };
  }
  const input = raw as Record<string, unknown>;
  const provision: PacContributionLawProvisionInput = { type: "pac_contribution_law" };
  let fieldCount = 0;

  if (input.minContributionAnchor !== undefined) {
    if (
      typeof input.minContributionAnchor !== "number" ||
      !Number.isFinite(input.minContributionAnchor) ||
      !Number.isInteger(input.minContributionAnchor) ||
      input.minContributionAnchor < PAC_CONTRIBUTION_ANCHOR_MIN ||
      input.minContributionAnchor > PAC_CONTRIBUTION_ANCHOR_MAX
    ) {
      return {
        ok: false,
        error: `Minimum contribution anchor must be a whole number between ${PAC_CONTRIBUTION_ANCHOR_MIN} and ${PAC_CONTRIBUTION_ANCHOR_MAX}.`,
      };
    }
    provision.minContributionAnchor = input.minContributionAnchor;
    fieldCount += 1;
  }

  if (input.maxContributionAnchor !== undefined) {
    if (
      typeof input.maxContributionAnchor !== "number" ||
      !Number.isFinite(input.maxContributionAnchor) ||
      !Number.isInteger(input.maxContributionAnchor) ||
      input.maxContributionAnchor < PAC_CONTRIBUTION_ANCHOR_MIN ||
      input.maxContributionAnchor > PAC_CONTRIBUTION_ANCHOR_MAX
    ) {
      return {
        ok: false,
        error: `Maximum contribution anchor must be a whole number between ${PAC_CONTRIBUTION_ANCHOR_MIN} and ${PAC_CONTRIBUTION_ANCHOR_MAX}.`,
      };
    }
    provision.maxContributionAnchor = input.maxContributionAnchor;
    fieldCount += 1;
  }

  if (input.perCycleContributionCapAnchor !== undefined) {
    if (input.perCycleContributionCapAnchor === null) {
      provision.perCycleContributionCapAnchor = null;
      fieldCount += 1;
    } else if (
      typeof input.perCycleContributionCapAnchor === "number" &&
      Number.isFinite(input.perCycleContributionCapAnchor) &&
      Number.isInteger(input.perCycleContributionCapAnchor) &&
      input.perCycleContributionCapAnchor >= PAC_CONTRIBUTION_ANCHOR_MIN &&
      input.perCycleContributionCapAnchor <= PAC_CONTRIBUTION_ANCHOR_MAX
    ) {
      provision.perCycleContributionCapAnchor = input.perCycleContributionCapAnchor;
      fieldCount += 1;
    } else {
      return {
        ok: false,
        error: `Per-cycle contribution cap must be null or a whole number between ${PAC_CONTRIBUTION_ANCHOR_MIN} and ${PAC_CONTRIBUTION_ANCHOR_MAX}.`,
      };
    }
  }

  const toggleFields = [
    "allowPersonalPacContributions",
    "allowCampaignFundPacContributions",
    "allowCorporatePacContributions",
  ] as const;

  for (const field of toggleFields) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== "boolean") {
        return { ok: false, error: `${field} must be a boolean.` };
      }
      provision[field] = input[field] as boolean;
      fieldCount += 1;
    }
  }

  if (input.coolingOffTurns !== undefined) {
    if (input.coolingOffTurns === null) {
      provision.coolingOffTurns = null;
      fieldCount += 1;
    } else if (
      typeof input.coolingOffTurns === "number" &&
      Number.isFinite(input.coolingOffTurns) &&
      Number.isInteger(input.coolingOffTurns) &&
      input.coolingOffTurns >= PAC_COOLING_OFF_TURNS_MIN &&
      input.coolingOffTurns <= PAC_COOLING_OFF_TURNS_MAX
    ) {
      provision.coolingOffTurns = input.coolingOffTurns;
      fieldCount += 1;
    } else {
      return {
        ok: false,
        error: `Cooling-off period must be null or a whole number of turns between ${PAC_COOLING_OFF_TURNS_MIN} and ${PAC_COOLING_OFF_TURNS_MAX}.`,
      };
    }
  }

  if (fieldCount === 0) {
    return {
      ok: false,
      error: "PAC contribution law provision must specify at least one cap or funding-source rule.",
    };
  }

  if (
    provision.minContributionAnchor !== undefined &&
    provision.maxContributionAnchor !== undefined &&
    provision.minContributionAnchor > provision.maxContributionAnchor
  ) {
    return {
      ok: false,
      error: "Minimum PAC contribution cannot exceed maximum PAC contribution.",
    };
  }

  if (
    provision.maxContributionAnchor !== undefined &&
    typeof provision.perCycleContributionCapAnchor === "number" &&
    provision.perCycleContributionCapAnchor < provision.maxContributionAnchor
  ) {
    return {
      ok: false,
      error: "Per-cycle PAC contribution cap cannot be lower than the single-contribution cap.",
    };
  }

  return { ok: true, provision };
}

export function describePacContributionLawProvision(
  provision: PacContributionLawProvisionInput
): string {
  const parts: string[] = [];
  if (provision.minContributionAnchor !== undefined) {
    parts.push(`min ${provision.minContributionAnchor.toLocaleString()} anchors`);
  }
  if (provision.maxContributionAnchor !== undefined) {
    parts.push(`max ${provision.maxContributionAnchor.toLocaleString()} anchors/gift`);
  }
  if (provision.perCycleContributionCapAnchor === null) {
    parts.push("no per-cycle cap");
  } else if (typeof provision.perCycleContributionCapAnchor === "number") {
    parts.push(`cycle cap ${provision.perCycleContributionCapAnchor.toLocaleString()} anchors`);
  }
  if (provision.allowPersonalPacContributions !== undefined) {
    parts.push(`personal giving ${provision.allowPersonalPacContributions ? "allowed" : "banned"}`);
  }
  if (provision.allowCampaignFundPacContributions !== undefined) {
    parts.push(
      `campaign-fund giving ${provision.allowCampaignFundPacContributions ? "allowed" : "banned"}`
    );
  }
  if (provision.allowCorporatePacContributions !== undefined) {
    parts.push(
      `corporate giving ${provision.allowCorporatePacContributions ? "allowed" : "banned"}`
    );
  }
  if (provision.coolingOffTurns === null || provision.coolingOffTurns === 0) {
    parts.push("no cooling-off period");
  } else if (typeof provision.coolingOffTurns === "number") {
    parts.push(
      `cooling-off ${provision.coolingOffTurns} turn${provision.coolingOffTurns === 1 ? "" : "s"} after leaving office`
    );
  }
  return parts.length > 0 ? parts.join(", ") : "PAC contribution rules";
}

/**
 * Compute a quick-fill contribution amount for 25%, 50%, or Max Legal buttons.
 * Respects single-transaction legal cap, remaining per-cycle cap, available
 * balance, and minimum legal threshold.
 */
export function computeQuickFillContributionAmount(args: {
  fraction: number;
  minLegal: number;
  maxLegal: number;
  availableBalance: number;
  remainingCycleCap?: number | null;
}): number {
  const effectiveMax = Math.floor(
    Math.min(
      Math.max(0, args.maxLegal),
      Math.max(0, args.availableBalance),
      args.remainingCycleCap != null
        ? Math.max(0, args.remainingCycleCap)
        : Number.POSITIVE_INFINITY
    )
  );
  if (effectiveMax <= 0) return 0;
  const clampedFraction = Math.max(0, Math.min(1, args.fraction));
  const raw = Math.floor(effectiveMax * clampedFraction);
  const minFloor = Math.max(1, Math.floor(args.minLegal));
  if (effectiveMax < minFloor) return effectiveMax;
  return Math.max(minFloor, Math.min(effectiveMax, raw));
}

/** Turn from which someone who left office may give to a PAC again, or null when free now. */
export function pacCoolingOffEndsTurn(input: {
  coolingOffTurns: number | null | undefined;
  leftOfficeTurn: number | null;
  currentTurn: number;
}): number | null {
  if (!input.coolingOffTurns || input.leftOfficeTurn === null) return null;
  const ends = input.leftOfficeTurn + input.coolingOffTurns;
  return ends > input.currentTurn ? ends : null;
}
