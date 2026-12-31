import type { DesktopNavigationLayout } from "@/lib/navigation/desktopNavigationLayout";
import type { MobileNavigationLayout } from "@/lib/navigation/mobileNavigationLayout";
import type { WidgetLayout } from "@/lib/sidebarWidgets/widgetCatalog";
import type { WatchItem } from "@/lib/sidebarWidgets/watchlist";
import type { KeirPetState } from "@/lib/sidebarWidgets/keirPet";
import type { NavCustomization } from "@/lib/navigation/navCustomization";
import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { NotificationPreferences } from "./notifications";
import type { PatreonTier, ProfileBorderKey, SupporterProvider } from "./patreon";
import type { StoredFingerprintComponents } from "@/lib/utils/fingerprint";
import type { IpDetails } from "@/lib/ip/ipteoh";
import type { CfFingerprint } from "@/lib/utils/cfFingerprint";

export type PatreonAdPreference = "ad-free" | "player-only" | "all-ads";

/** Structured mod note with author attribution. */
export interface ModNote {
  authorId: ObjectId;
  authorName: string;
  authorRole: "admin" | "moderator";
  text: string;
  createdAt: Date;
}

export interface UserNotificationSummary {
  headline: string;
  bullets: string[];
  actionCount: number;
  unreadCount: number;
  sourceFingerprint: string;
  model: string;
  generatedAt: Date;
  nextRefreshAt: Date;
}

export interface User {
  /**
   * Coarse first-party record of where the account came from (referring
   * domain and campaign tags only), copied from the acquisition cookie at
   * signup. Absent for accounts created before it existed or with no
   * external source. See @/lib/analytics/acquisition.
   */
  acquisition?: import("@/lib/analytics/acquisition").Acquisition;
  /** Start of the last UTC day the account loaded the game (written at most daily). */
  lastSeenAt?: Date;
  /** Bounded game navigation context for support, without raw device identifiers. */
  supportRecentVisits?: import("@/lib/tickets/intakeContext").TicketVisit[];
  _id: ObjectId;
  email: string;
  /** When the current `email` was proven by a confirmation link (POST /api/auth/confirm-email). */
  emailVerifiedAt?: Date;
  /** Earlier addresses, newest last, recorded when the central account changes the email. */
  emailHistory?: { email: string; changedAt: Date; source: "central" }[];
  /** Lowercase sign-in key; the display form lives in `displayName`. */
  username: string;
  /** Earlier usernames, newest last, recorded when the central account renames the player. */
  usernameHistory?: { username: string; changedAt: Date; source: "central" }[];
  displayName: string;
  password: string;
  role: "admin" | "moderator" | "junior_dev" | "player";
  isAdmin?: boolean;
  isBanned?: boolean;
  banReason?: string;
  bannedAt?: Date;
  /**
   * Any auth token issued at or before this timestamp is invalid and must re-authenticate.
   * Legacy rows may store an explicit null, which revocation checks treat as no cutoff.
   */
  authRevokedAt?: Date | null;
  /**
   * Permanent source migration fence marker. Absent means unfenced legacy auth.
   * Any present value (including null or malformed) denies legacy login and
   * session grants plus credential/provider mutations. Fence creation belongs
   * to the trusted migration coordinator.
   */
  authMigrationFence?: unknown;
  /**
   * Durable account-deletion command marker. Absent means no deletion in
   * flight. Any present value (including null or malformed) blocks new
   * admission; only a well-formed command held by its reservation id can be
   * advanced by the trusted server worker. Never stores credentials, tokens,
   * or password hashes: `requestedBySessionIat` is audit metadata only and
   * never re-authorizes. Terminal `complete` keeps the receipt on the row;
   * row removal is a separate track, not part of this marker.
   */
  accountDeletion?: AccountDeletionCommand;
  /** Last time the password was set via change-password or reset-password. */
  passwordChangedAt?: Date;
  /** Set when the central account took over the password and the local hash was cleared. */
  passwordSupersededAt?: Date;
  /** When the 48-hour banned shareholder/CEO grace cleanup was applied. */
  bannedShareReleaseProcessedAt?: Date;
  /** CEO-held corporations snapshotted at ban time so share release survives later seat changes. */
  bannedShareReleaseCorporationIds?: ObjectId[];
  hasCompletedSetup: boolean;
  activeCharacterId?: ObjectId;
  activeImperialCharacterId?: ObjectId;
  activeCharacterType?: "character" | "imperial";
  activeCharacterCount?: number;
  /**
   * Character whose party, office, CEO, and investor status drive Discord auto-role
   * sync for multi-profile accounts. When unset (or pointing to a retired/missing
   * character), sync defaults deterministically to the user's first (oldest) character.
   */
  discordRoleCharacterId?: ObjectId;
  walletStimulusClaims?: import("@/lib/walletStimulus/rules").WalletStimulusStageId[];
  /** Turn this user's most recent corporation ended; gates refounding cooldown (legacy field name, Bug #0728). */
  lastCorporationFoundedTurn?: number;
  createdAt: Date;
  updatedAt: Date;
  lastLogin?: Date;
  lastLogout?: Date;
  lastActivity?: Date;
  registrationIp?: string;
  lastKnownIp?: string;
  lastAuthToken?: string;
  registrationFingerprint?: string;
  lastFingerprint?: string;
  fingerprintHistory?: string[];
  /** Normalized ThumbmarkJS components captured at registration (advisory; never used for blocking). */
  registrationFingerprintComponents?: StoredFingerprintComponents;
  /** Normalized ThumbmarkJS components from the most recent login/capture. */
  lastFingerprintComponents?: StoredFingerprintComponents;
  trackingId?: string;
  /** Per-device key persisted in the browser's localStorage; survives cookie clears. */
  deviceKey?: string;
  // ── Per-signal observation timestamps ────────────────────────────────────
  // Each identity signal is dated by its OWN stamp, written at the same sites
  // that write the signal. Proxy timestamps do not work: `lastActivity` is
  // refreshed by /api/client-nav on every authenticated page load without
  // re-observing any of these, and `lastLogin` is written unconditionally where
  // `deviceKey`/`lastFingerprint` are written conditionally. Absent on rows
  // predating these fields — consumers fall back per the design spec's
  // timestamp table (`max(lastLogin, createdAt)`, or `createdAt` for
  // registration values). See `src/lib/auth/identitySignals.ts`.
  /** When `trackingId` was last observed. */
  trackingIdAt?: Date;
  /** When `deviceKey` was last observed. Only stamped when the client sent one. */
  deviceKeyAt?: Date;
  /** When `lastFingerprint` was last observed. Only stamped when the client sent one. */
  lastFingerprintAt?: Date;
  /** When `lastKnownIp` was last observed. */
  lastKnownIpAt?: Date;
  /** When `registrationFingerprint` was captured — NOT necessarily `createdAt`,
   * because `/api/auth/record-fingerprint` backfills it for OAuth accounts. */
  registrationFingerprintAt?: Date;
  /** Coarse device class derived from the last login's User-Agent. */
  lastDevice?: "mobile" | "tablet" | "desktop";
  /** Immutable nationality for the account, set from the first country the player enters. */
  accountCountryId?: CountryId;
  /**
   * Which life's name to show on the cross-iteration Hall of Fame leaderboard:
   * "current" (active character), a characterId (must belong to this user, current
   * or retired), or unset (defaults to the user's current or most recent character).
   */
  legacyDisplayCharacterId?: string;
  /**
   * Users this player has blocked: their mail is hidden and refused, and their
   * profile bio and campaign song are hidden from this player. Capped at
   * MAX_BLOCKED_USERS.
   */
  blockedUserIds?: ObjectId[];
  discordId?: string;
  discordUsername?: string;
  discordAvatar?: string;
  discordLinkedAt?: Date;
  googleId?: string;
  googleEmail?: string;
  googleName?: string;
  googleAvatar?: string;
  googleLinkedAt?: Date;
  /** Sign in with Apple subject (`sub`), stable per Apple ID and Services ID team. */
  appleId?: string;
  /** Email Apple shared at sign-in; often a private relay address. */
  appleEmail?: string;
  appleLinkedAt?: Date;
  /**
   * Sealed Apple refresh token (see `sealAppleRefreshToken`). Kept only so
   * account deletion can revoke the grant, which App Store review requires.
   */
  appleRefreshToken?: string;
  theme?:
    | "light"
    | "default"
    | "oled"
    | "usa"
    | "pastel"
    | "dark-pastel"
    | "retro"
    | "solarized"
    | "cloakroom"
    | "broadsheet"
    | "coldwar"
    | "command-1953";
  statusBarLayout?: "standard" | "corp" | "elections" | "full" | "minimal";
  /** @deprecated Campaign songs no longer autoplay; legacy documents may still carry it. */
  disableAutoplayOnOtherProfiles?: boolean;
  /**
   * The modern interface is the default for everyone. This legacy-named flag
   * now controls the full presentation mode: an explicit `false` selects the
   * classic interface. Absent/`true` selects the modern interface.
   */
  enableExperimentalUI?: boolean;
  /** Opt-in to experimental features (Settings). Off unless explicitly true. */
  experimentalFeatures?: boolean;
  /** Staff-granted VPN access: a whitelisted account is never VPN-gated. */
  vpnWhitelisted?: boolean;
  vpnWhitelistedAt?: Date;
  vpnWhitelistedBy?: string;
  /** Account presentation preference, preserved across world resets. Defaults to cards. */
  desktopNavigationLayout?: DesktopNavigationLayout;
  /** Account presentation preference, preserved across world resets. Defaults to dock. */
  mobileNavigationLayout?: MobileNavigationLayout;
  /** Experimental sidebar and menu widgets. Absent means the role-based defaults. */
  widgetLayout?: WidgetLayout;
  /** Whether the experimental side tray was last left open. */
  widgetTrayOpen?: boolean;
  /** Corporations and commodities starred for the experimental watchlist widget. */
  widgetWatchlist?: WatchItem[];
  /** The Andy pet widget: bond, visit streak, care cooldowns and the current tip. */
  keirPet?: KeirPetState;
  /** Which edge of the screen the experimental Ask drawer docks to. */
  askDrawerSide?: "left" | "right";
  /** Hides the Ask Andy drawer and its edge tab. Off unless explicitly true. */
  askDrawerHidden?: boolean;
  /** Pins and per-group order for the grouped-cards desktop navigation. */
  navCustomization?: NavCustomization;
  actionsViewMode?: "cards" | "compact";
  /** Corporation Overview layout: a short at-a-glance view or the full table view. */
  corpOverviewMode?: "simple" | "pro";
  notificationPreferences?: NotificationPreferences;
  referredBy?: ObjectId;
  referralCount?: number;
  /** Referrals credited since `gameConfig.referralContestStartedAt` (character creation milestones). */
  referralContestCount?: number;
  patreonTier?: PatreonTier;
  /**
   * Which system granted the current supporter benefits ("patreon" | "stripe" |
   * "bot"). Absent on legacy records is treated as "patreon". Stripe subscribers
   * (Lakeside portal) are skipped by the Patreon reconciler.
   */
  supporterProvider?: SupporterProvider;
  patreonExpiresAt?: Date | null;
  patreonSince?: Date;
  patreonUserId?: string;
  appleOriginalTransactionId?: string;
  appleAppAccountToken?: string;
  appleEnvironment?: string;
  appleLastTransactionSignedAt?: Date;
  appleLastNotificationSignedAt?: Date;
  appleLastNotificationUuid?: string;
  adsDisabled?: boolean;
  patreonAdPreference?: PatreonAdPreference;
  /** Banner ads this account has chosen not to see. */
  hiddenPlayerBannerAdIds?: ObjectId[];
  patreonHighlightColor?: string;
  patreonProfileBorder?: ProfileBorderKey;
  /** Server-side access grant for the official desktop singleplayer client. */
  singleplayerEntitledAt?: Date;
  /** Admin username that last granted desktop singleplayer access. */
  singleplayerEntitledBy?: string;
  /** Temporary singleplayer cutoff (Discord `/temp-sp-access`, later keys/referrals). */
  clientAccessExpiresAt?: Date;
  /** What wrote `clientAccessExpiresAt`. `bot` is the Discord grant. */
  clientAccessSource?: "bot" | "key" | "referral";
  /** Discord tag or admin name that last granted temporary access. */
  clientAccessGrantedBy?: string;
  /**
   * Admin grant that lets a non-supporter tester reach the sandbox while
   * `gameConfig.sandboxTesterAccessEnabled` is on. Independent of every
   * supporter field: it unlocks no supporter perk.
   */
  sandboxAccessGrantedAt?: Date;
  /** Admin username that last granted sandbox tester access. */
  sandboxAccessGrantedBy?: string;
  /** When this account received access to an invite-gated Realpolitik world. */
  worldAccessGrantedAt?: Date;
  /** Who or what granted access (for example `invite:<username>` or an operator name). */
  worldAccessGrantedBy?: string;
  /** Access or invite code redeemed by this account. */
  worldAccessCodeUsed?: string;
  /** Account ID of the player whose invite code admitted this account. */
  worldAccessInvitedByUserId?: string;
  /** Hop count from an operator-issued code in the invite chain. */
  worldAccessChainDepth?: number;
  /** Moderator-approved name shown on the public supporter wall. */
  supporterWallName?: string | null;
  /** Set when the account's one-time Supporter++ NPP rename has been used. */
  nppRenameUsedAt?: Date | null;
  /** Admin-only mod note, viewable only from the admin users panel. */
  modNote?: string;
  /**
   * Optional alt user accounts whose notifications appear in a unified inbox for this login.
   * Configured by ops/admin (same human, multiple site accounts).
   */
  notificationBundleUserIds?: ObjectId[];
  /** Cached DeepSeek / local digest of recent notifications, refreshed every 6h for 24h-active logins. */
  notificationSummary?: UserNotificationSummary;
  /** Short-lived lock preventing duplicate summary generation across concurrent requests. */
  notificationSummaryLockUntil?: Date;
  /** Structured mod notes with attribution, replaces legacy modNote string. */
  modNotes?: ModNote[];
  /** When moderator role was assigned. */
  moderatorSince?: Date;
  /** When the junior dev (read-only staff) role was assigned. */
  juniorDevSince?: Date;
  /** When this user last voluntarily retired a character (player_deleted). Used to enforce creation cooldown. */
  lastRetiredAt?: Date;
  /** Cumulative anchor-unit amount wired in the current 24h quota window. */
  wireQuotaUsed?: number;
  /** Start of the current 24h wire quota window. */
  wireQuotaWindowStart?: Date;
  /** IP intelligence from ipapi.co — populated at registration or backfill. */
  ipDetails?: IpDetails;
  /** Cloudflare edge fingerprint (country/ASN/colo/JA4-JA3/bot-threat scores)
   * captured at registration — mirrors `registrationFingerprint`. All
   * sub-fields optional; absent when the request carried no Cloudflare
   * headers (local dev) or the zone's plan doesn't expose them. */
  registrationCf?: CfFingerprint;
  /** Cloudflare edge fingerprint from the most recent login/capture —
   * mirrors `lastFingerprint`. */
  lastCf?: CfFingerprint;
}

/** Durable account-deletion command states: admission receipt, cascade in flight, done. */
export type AccountDeletionState = "reserved" | "cascading" | "complete";

/**
 * Single-document deletion command stored on the user row. `requestedAt` is
 * frozen at admission and keys every idempotent cascade retry; `workerId` +
 * `workerGeneration` + `leaseExpiresAt` fence concurrent server resumers.
 */
export interface AccountDeletionCommand {
  state: AccountDeletionState;
  reservationId: string;
  requestedAt: Date;
  /** Issue time of the authorizing session. Audit only, never re-authorizes. */
  requestedBySessionIat: number;
  updatedAt: Date;
  /** Lease holder. Absent only before the first worker claim. */
  workerId?: string;
  /** Monotonic fencing generation, incremented on every lease reclaim. */
  workerGeneration?: number;
  /** Lease deadline. Absent only before the first worker claim. */
  leaseExpiresAt?: Date;
}

/** Re-export IpDetails for consumers of this module. */
export type { IpDetails } from "@/lib/ip/ipteoh";
