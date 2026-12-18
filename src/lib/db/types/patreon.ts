/** Every paid supporter tier. Only the Supporter+ tiers include single-player and sandbox. */
export const SUPPORTER_TIERS = ["supporter", "supporter-plus", "supporter-plus-plus"] as const;

export type PatreonTier = (typeof SUPPORTER_TIERS)[number] | null;

/**
 * True when the tier is Supporter+ or higher (Supporter++). Use for gates that
 * mean "plus-level benefits or better" rather than an exact tier match.
 */
export function isPlusOrBetter(tier: PatreonTier): boolean {
  return tier === "supporter-plus" || tier === "supporter-plus-plus";
}

/**
 * Which system granted a user's current supporter benefits.
 * - "patreon": pledged via Patreon (default, legacy behaviour).
 * - "stripe": subscribed via the Lakeside account portal (Stripe).
 * - "apple": subscribed via Apple App Store in-app purchase (StoreKit 2).
 * - "bot": granted manually by the Discord bot / staff.
 * - "contest": a referral contest award, always with an expiry.
 * Used to keep the Patreon reconciler from grace-out'ing Stripe or Apple
 * subscribers, who never appear in Patreon's member list.
 */
export type SupporterProvider = "patreon" | "stripe" | "apple" | "bot" | "contest" | null;

export type BorderAccessTier = "free" | "supporter" | "supporter-plus" | "supporter-plus-plus";

export type ProfileBorderKey =
  | "default-tint"
  | "soft-glow"
  | "double-ring"
  | "etched-band"
  | "comet"
  | "signal-beacon"
  | "aurora"
  | "prism"
  | "ember-crown"
  | "ion-storm"
  | "starlight"
  | "pulse"
  | "spotlight"
  | "picture-frame"
  | "gallery-frame"
  | "silver-frame"
  | "obsidian-frame"
  | "gold-gradient"
  | "silver-etched"
  | "platinum-shine"
  | "crimson-gold"
  | "midnight-purple"
  | "emerald-wave"
  | "cosmic-nebula"
  | "party-sync"
  | "winter-evergreen"
  | "frost-glass"
  | "holiday-gold"
  | "holly-velvet"
  | "candycane-stripe"
  | "snowfall-glow"
  | "twinkle-lights"
  | "gilded-wreath"
  | "northern-solstice";

export interface PatreonBorderOption {
  key: ProfileBorderKey;
  label: string;
  group: "default" | "static" | "animated" | "frame" | "seasonal" | "legacy";
  tintable: boolean;
  /** Minimum tier required to equip this border. Defaults from group when omitted. */
  requiredTier?: BorderAccessTier;
  /** Seasonal availability window. Omitted means available year-round. */
  seasonal?: "winter";
}

export const PATREON_BORDER_OPTIONS: PatreonBorderOption[] = [
  {
    key: "winter-evergreen",
    label: "Winter Evergreen",
    group: "seasonal",
    tintable: false,
    requiredTier: "free",
    seasonal: "winter",
  },
  {
    key: "frost-glass",
    label: "Winter Frost",
    group: "seasonal",
    tintable: false,
    requiredTier: "free",
    seasonal: "winter",
  },
  {
    key: "holiday-gold",
    label: "Holiday Gold",
    group: "seasonal",
    tintable: false,
    requiredTier: "free",
    seasonal: "winter",
  },
  {
    key: "holly-velvet",
    label: "Holly & Velvet",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter",
    seasonal: "winter",
  },
  {
    key: "candycane-stripe",
    label: "Peppermint Stripe",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter",
    seasonal: "winter",
  },
  {
    key: "snowfall-glow",
    label: "Snowfall Shimmer",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter-plus",
    seasonal: "winter",
  },
  {
    key: "twinkle-lights",
    label: "Holiday Lights",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter-plus",
    seasonal: "winter",
  },
  {
    key: "gilded-wreath",
    label: "Gilded Wreath",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter-plus",
    seasonal: "winter",
  },
  {
    key: "northern-solstice",
    label: "Northern Solstice",
    group: "seasonal",
    tintable: false,
    requiredTier: "supporter-plus-plus",
    seasonal: "winter",
  },
  { key: "default-tint", label: "Default Tint", group: "default", tintable: true },
  { key: "soft-glow", label: "Soft Glow", group: "static", tintable: true },
  { key: "double-ring", label: "Double Ring", group: "static", tintable: true },
  { key: "etched-band", label: "Etched Band", group: "static", tintable: true },
  { key: "comet", label: "Comet Ring", group: "animated", tintable: true },
  { key: "signal-beacon", label: "Signal Beacon", group: "animated", tintable: true },
  { key: "aurora", label: "Aurora Ribbon", group: "animated", tintable: true },
  { key: "prism", label: "Prism", group: "animated", tintable: false },
  { key: "ember-crown", label: "Ember Crown", group: "animated", tintable: false },
  { key: "ion-storm", label: "Ion Storm", group: "animated", tintable: false },
  { key: "starlight", label: "Starlight Orbit", group: "animated", tintable: false },
  { key: "picture-frame", label: "Picture Frame", group: "frame", tintable: false },
  { key: "gallery-frame", label: "Gallery Frame", group: "frame", tintable: false },
  { key: "silver-frame", label: "Silver Frame", group: "frame", tintable: false },
  { key: "obsidian-frame", label: "Obsidian Frame", group: "frame", tintable: false },
  { key: "gold-gradient", label: "Gold Gradient", group: "legacy", tintable: false },
  { key: "silver-etched", label: "Silver Etched", group: "legacy", tintable: false },
  { key: "platinum-shine", label: "Platinum Shine", group: "legacy", tintable: false },
  { key: "crimson-gold", label: "Crimson Gold", group: "legacy", tintable: false },
  { key: "midnight-purple", label: "Midnight Purple", group: "legacy", tintable: false },
  { key: "emerald-wave", label: "Emerald Wave", group: "legacy", tintable: false },
  { key: "cosmic-nebula", label: "Cosmic Nebula", group: "legacy", tintable: false },
  { key: "party-sync", label: "Party Sync", group: "legacy", tintable: false },
] as const;

const BORDER_OPTIONS_BY_KEY = new Map<ProfileBorderKey, PatreonBorderOption>(
  PATREON_BORDER_OPTIONS.map((option) => [option.key, option])
);

export function isWinterHolidayDate(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 1) || (month === 0 && day <= 6);
}

export function getBorderRequiredTier(option: PatreonBorderOption): BorderAccessTier {
  if (option.requiredTier) return option.requiredTier;
  if (option.group === "default" || option.group === "static") return "supporter";
  return "supporter-plus";
}

export function isBorderSeasonallyActive(
  borderKey: ProfileBorderKey | string | null | undefined,
  date: Date = new Date()
): boolean {
  if (!borderKey) return false;
  const option = BORDER_OPTIONS_BY_KEY.get(borderKey as ProfileBorderKey);
  if (!option) return true;
  if (!option.seasonal) return true;
  if (option.seasonal === "winter") return isWinterHolidayDate(date);
  return true;
}

export function isFreeProfileBorder(
  borderKey: ProfileBorderKey | string | null | undefined
): boolean {
  if (!borderKey) return false;
  const option = BORDER_OPTIONS_BY_KEY.get(borderKey as ProfileBorderKey);
  if (!option) return false;
  return getBorderRequiredTier(option) === "free";
}

export function canUseProfileBorder(
  borderKey: ProfileBorderKey | string | null | undefined,
  params: {
    tier: PatreonTier;
    isActive: boolean;
    isAdmin?: boolean;
    date?: Date;
  }
): boolean {
  if (!borderKey) return false;
  const option = BORDER_OPTIONS_BY_KEY.get(borderKey as ProfileBorderKey);
  if (!option) return false;

  const { tier, isActive, isAdmin = false, date = new Date() } = params;
  if (option.seasonal && !isAdmin && !isBorderSeasonallyActive(option.key, date)) {
    return false;
  }

  const requiredTier = getBorderRequiredTier(option);
  if (requiredTier === "free") return true;
  if (isAdmin) return true;
  if (!isActive || tier === null) return false;
  if (requiredTier === "supporter") return true;
  if (requiredTier === "supporter-plus") return isPlusOrBetter(tier);
  if (requiredTier === "supporter-plus-plus") return tier === "supporter-plus-plus";
  return false;
}

export function resolveVisibleProfileBorder(
  borderKey: ProfileBorderKey | null | undefined,
  params: {
    tier: PatreonTier;
    isActive: boolean;
    isAdmin?: boolean;
    date?: Date;
  }
): ProfileBorderKey | null {
  if (!borderKey) return null;
  return canUseProfileBorder(borderKey, params) ? borderKey : null;
}

export const PATREON_HIGHLIGHT_COLORS = {
  default: "#d4a24c",
} as const;

export const PATREON_GRACE_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export function isPatreonActive(tier: PatreonTier, expiresAt?: Date | null): boolean {
  if (tier === null) return false;
  if (expiresAt == null) return true;
  return expiresAt.getTime() > Date.now();
}

/** Single-player is included with active Supporter+ and Champion, not plain Supporter. */
export function tierIncludesSingleplayer(tier: PatreonTier, expiresAt?: Date | null): boolean {
  return isPlusOrBetter(tier) && isPatreonActive(tier, expiresAt);
}
