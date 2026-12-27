import { DESKTOP_NAVIGATION_LAYOUTS } from "@/lib/navigation/desktopNavigationLayout";
import { MOBILE_NAVIGATION_LAYOUTS } from "@/lib/navigation/mobileNavigationLayout";
import {
  MAX_TRAY_WIDGETS,
  WIDGET_KEY_PATTERN,
  WIDGET_MENUS,
} from "@/lib/sidebarWidgets/widgetCatalog";
import { MAX_WATCHLIST, WATCH_ID_PATTERNS } from "@/lib/sidebarWidgets/watchlist";
import { MAX_NAV_PINS } from "@/lib/navigation/navCustomization";
import { z } from "zod";
import {
  MAX_GOTV_PERCENT,
  MAX_ORG_BUILDING_PERCENT,
  MAX_TAX_RATE,
} from "@/lib/parties/rules/stateOrgLimits";

export { MAX_GOTV_PERCENT, MAX_ORG_BUILDING_PERCENT, MAX_TAX_RATE };
import { containsBlockedName } from "@/lib/moderation";

function isAllowedCharacterNameCodePoint(code: number): boolean {
  if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  if (code === 0x20 || code === 0x27 || code === 0x2d || code === 0x2019) return true;
  if (code >= 0x30 && code <= 0x39) return true;
  if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return true;
  if (
    (code >= 0x00c0 && code <= 0x00d6) ||
    (code >= 0x00d8 && code <= 0x00f6) ||
    (code >= 0x00f8 && code <= 0x024f) ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x0370 && code <= 0x03ff) ||
    (code >= 0x0400 && code <= 0x052f) ||
    (code >= 0x0530 && code <= 0x058f) ||
    (code >= 0x0590 && code <= 0x05ff) ||
    (code >= 0x0600 && code <= 0x06ff) ||
    (code >= 0x0750 && code <= 0x077f) ||
    (code >= 0x08a0 && code <= 0x08ff) ||
    (code >= 0x0900 && code <= 0x0dff) ||
    (code >= 0x0e00 && code <= 0x0e7f) ||
    (code >= 0x10a0 && code <= 0x10ff) ||
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x1e00 && code <= 0x1eff) ||
    (code >= 0x3040 && code <= 0x309f) ||
    (code >= 0x30a0 && code <= 0x30ff) ||
    (code >= 0x3130 && code <= 0x318f) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff)
  ) {
    return true;
  }
  return false;
}

/** Allows Unicode letters and numbers across scripts plus spaces, hyphens, and apostrophes. */
export function isAllowedCharacterName(value: string): boolean {
  if (!value) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (code === undefined || !isAllowedCharacterNameCodePoint(code)) {
      return false;
    }
  }
  return true;
}

function moderatedNameSchema(label: string, minLength: number, maxLength: number) {
  return z
    .string()
    .trim()
    .min(minLength, `${label} must be at least ${minLength} characters`)
    .max(maxLength, `${label} must be at most ${maxLength} characters`)
    .refine((value) => !containsBlockedName(value), {
      message: `${label} contains prohibited language`,
    });
}

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password required"),
  newPassword: z.string().min(6, "New password must be at least 6 characters"),
});

export const setPasswordSchema = z.object({
  newPassword: z.string().min(6, "Password must be at least 6 characters"),
});

export const changeEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email").max(254),
  // Required by the route when the account has a password; social-only accounts omit it.
  currentPassword: z.string().max(200).optional(),
});

export const confirmEmailChangeSchema = z.object({
  token: z.string().min(1, "Confirmation token required").max(256),
});

export const characterNameSchema = z.object({
  name: moderatedNameSchema("Name", 3, 30).refine(isAllowedCharacterName, {
    message: "Name can only contain letters, numbers, spaces, hyphens, and apostrophes",
  }),
});

export const characterDemographicsSchema = z.object({
  race: z.enum(["white", "black", "hispanic", "asian", "other"]).optional().default("other"),
  gender: z.enum(["male", "female", "nonbinary"]).optional().default("nonbinary"),
  education: z.enum(["no_college", "college", "graduate"]).optional().default("college"),
  wealth: z.enum(["low", "middle", "high"]),
});

export const createCharacterSchema = z.object({
  expectedUserId: z
    .string()
    .regex(/^[a-f0-9]{24}$/i)
    .optional(),
  analyticsConsent: z.boolean().optional().default(false),
  name: moderatedNameSchema("Name", 2, 50),
  homeState: z.string().min(1, "Home state required"),
  // The country picked by the user at character creation. Used to scope the
  // state lookup so cross-country state-ID collisions (e.g. CN HB / DE HB)
  // can't accidentally home a character in the wrong country.
  countryId: z.string().min(2).max(3),
  party: z.string().min(1).optional().default("independent"),
  policies: z.object({
    economic: z.number().min(-5).max(5),
    social: z.number().min(-5).max(5),
    domainPositions: z.record(z.string(), z.number()).optional(),
  }),
  demographics: characterDemographicsSchema,
  // RPG stat allocation (28 points). Shape-validated here; the exact 28-sum /
  // 1–10 contract is enforced by validateStatAllocation in the route. Optional
  // so legacy/automated creation paths still work (those chars are grandfathered).
  stats: z.record(z.string(), z.number()).optional(),
  // @deprecated The pre-plan tutorial axis. The tutorial choice now happens in
  // the welcome flow after creation and is written to `Character.tutorial` by
  // PUT /api/tutorial/plan. Still accepted so older clients and automated
  // creation paths do not 400; absent means the full experience.
  tutorialTrack: z.enum(["politics", "complete"]).optional(),
});

export const characterTransferSchema = z.object({
  // `amount` is in the sender's local home currency (same unit as their balance).
  amount: z.coerce.number().int().min(1000, "Minimum transfer is 1,000"),
  // Optional client idempotency key: same key + same transfer replays the
  // stored outcome instead of moving money again (issue #1672).
  idempotencyKey: z.string().min(1).max(128).optional(),
});

export const partyTransferSchema = z.object({
  stateId: z.string().min(1, "stateId is required"),
  amount: z.coerce.number().int().min(1000, "Transfer amount must be at least $1,000"),
});

export const themeSchema = z.object({
  theme: z.enum([
    "light",
    "default",
    "oled",
    "usa",
    "pastel",
    "dark-pastel",
    "retro",
    "solarized",
    "cloakroom",
    "broadsheet",
    "coldwar",
    "command-1953",
  ]),
});

export const statusBarLayoutSchema = z.object({
  layout: z.enum(["standard", "corp", "elections", "full", "minimal"]),
});

export const policyShiftSchema = z.object({
  axis: z.enum(["economic", "social"]),
  direction: z.union([z.literal(-1), z.literal(1)]),
  useVoucher: z.boolean().optional(),
});

export const profileBioSchema = z.object({
  bio: z
    .string()
    .max(500, "Bio must be 500 characters or fewer")
    .transform((s) => s.trim()),
});

export const campaignSongSchema = z.object({
  campaignSongUrl: z.string().max(300, "URL too long").optional().or(z.literal("")),
});

export const experimentalUiSchema = z.object({
  enableExperimentalUI: z.boolean(),
});

const NAV_ID = /^[A-Za-z0-9._:-]+$/;

export const experimentalFeaturesSchema = z
  .object({
    experimentalFeatures: z.boolean().optional(),
    desktopNavigationLayout: z.enum(DESKTOP_NAVIGATION_LAYOUTS).optional(),
    mobileNavigationLayout: z.enum(MOBILE_NAVIGATION_LAYOUTS).optional(),
    widgetLayout: z
      .object({
        tray: z.array(z.string().regex(WIDGET_KEY_PATTERN).max(40)).max(MAX_TRAY_WIDGETS),
        nav: z
          .object(
            Object.fromEntries(
              WIDGET_MENUS.map((menu) => [
                menu,
                z.string().regex(WIDGET_KEY_PATTERN).max(40).optional(),
              ])
            )
          )
          .strict(),
      })
      .optional(),
    widgetTrayOpen: z.boolean().optional(),
    widgetWatchlist: z
      .array(
        z.discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("corporation"),
              id: z.string().regex(WATCH_ID_PATTERNS.corporation),
            })
            .strict(),
          z
            .object({
              kind: z.literal("commodity"),
              id: z.string().regex(WATCH_ID_PATTERNS.commodity),
            })
            .strict(),
        ])
      )
      .max(MAX_WATCHLIST)
      .optional(),
    askDrawerSide: z.enum(["left", "right"]).optional(),
    askDrawerHidden: z.boolean().optional(),
    navCustomization: z
      .object({
        pinned: z.array(z.string().regex(NAV_ID).max(80)).max(MAX_NAV_PINS),
        order: z
          .record(
            z.string().regex(NAV_ID).max(80),
            z.array(z.string().regex(NAV_ID).max(80)).max(60)
          )
          .refine((order) => Object.keys(order).length <= 40, "Too many groups"),
      })
      .optional(),
  })
  .refine(
    (v) =>
      v.experimentalFeatures !== undefined ||
      v.askDrawerSide !== undefined ||
      v.askDrawerHidden !== undefined ||
      v.navCustomization !== undefined ||
      v.desktopNavigationLayout !== undefined ||
      v.mobileNavigationLayout !== undefined ||
      v.widgetLayout !== undefined ||
      v.widgetTrayOpen !== undefined ||
      v.widgetWatchlist !== undefined,
    {
      message: "Nothing to update",
    }
  );

export const autoRunForReelectionSchema = z.object({
  autoRunForReelection: z.boolean(),
});

export const actionsViewModeSchema = z.object({
  actionsViewMode: z.enum(["cards", "compact"]),
});

export const corpOverviewModeSchema = z.object({
  corpOverviewMode: z.enum(["simple", "pro"]),
});

export const displayCurrencyPreferenceSchema = z.object({
  displayCurrencyPreference: z.enum([
    "local",
    "home",
    "internal",
    "USD",
    "GBP",
    "JPY",
    "CAD",
    "EUR",
    "BRL",
    "CNY",
    "NGN",
  ]),
});

// state tax bound in @/lib/parties/rules/stateOrgLimits

export const taxRateSchema = z.object({
  taxRate: z.coerce
    .number()
    .int()
    .min(0, "Tax rate must be at least 0")
    .max(MAX_TAX_RATE, `Tax rate must be at most ${MAX_TAX_RATE}%`),
});

export const statePartyTransferSchema = z.object({
  amount: z.coerce.number().int().min(1000, "Transfer amount must be at least $1,000"),
});

export const partyDonateSchema = z.object({
  amount: z.coerce.number().int().min(1000, "Donation amount must be at least 1,000"),
});

// GOTV/suppression bound in @/lib/parties/rules/stateOrgLimits

// Valid GOTV/suppression target categories: the census bucket dimensions.
const demographicCategories = [
  "race",
  "age",
  "education",
  "wealth",
  "ethnicity",
  "income",
  "religion",
  "urbanization",
] as [string, ...string[]];

export const gotvBudgetSchema = z.object({
  gotvBudgetPercent: z.coerce
    .number()
    .int()
    .min(0, "GOTV budget must be at least 0%")
    .max(MAX_GOTV_PERCENT, `GOTV budget cannot exceed ${MAX_GOTV_PERCENT}%`),
  gotvTargetCategory: z.enum(demographicCategories).optional(),
  gotvTargetGroup: z.string().optional(),
});

export const suppressionBudgetSchema = z.object({
  suppressionBudgetPercent: z.coerce
    .number()
    .int()
    .min(0, "Suppression budget must be at least 0%")
    .max(MAX_GOTV_PERCENT, `Suppression budget cannot exceed ${MAX_GOTV_PERCENT}%`),
  suppressionTargetCategory: z.enum(demographicCategories).optional(),
  suppressionTargetGroup: z.string().optional(),
});

// Voter-registration drive budget (player suggestion #81). Same 0-25 bounds
// shape as GOTV; no demographic target — registration is a per-party-per-state
// lane with no demographic dimension.
export const registrationBudgetSchema = z.object({
  registrationBudgetPercent: z.coerce
    .number()
    .int()
    .min(0, "Registration budget must be at least 0%")
    .max(MAX_GOTV_PERCENT, `Registration budget cannot exceed ${MAX_GOTV_PERCENT}%`),
});

// org-building bound in @/lib/parties/rules/stateOrgLimits

export const orgBuildingBudgetSchema = z.object({
  orgBuildingPercent: z.coerce
    .number()
    .int()
    .min(0, "Org building budget must be at least 0%")
    .max(
      MAX_ORG_BUILDING_PERCENT,
      `Org building budget cannot exceed ${MAX_ORG_BUILDING_PERCENT}%`
    ),
});

export const discordRoleCharacterSchema = z.object({
  characterId: z.string().trim().min(1).nullable(),
});
