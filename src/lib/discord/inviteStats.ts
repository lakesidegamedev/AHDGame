import { COMMUNITY_DISCORD_INVITE_CODE } from "@/lib/communityLinks";

export type DiscordInviteStats = {
  guildName: string;
  memberCount: number;
  onlineCount: number;
};

type DiscordInviteApiResponse = {
  guild?: { name?: string };
  approximate_member_count?: number;
  approximate_presence_count?: number;
};

const INVITE_CODE = COMMUNITY_DISCORD_INVITE_CODE;
const DISCORD_INVITE_API = `https://discord.com/api/v10/invites/${INVITE_CODE}?with_counts=true`;
const CACHE_TTL_MS = 5 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 2_000;
const LANDING_RETRY_MS = 30_000;

let cachedStats: DiscordInviteStats | null = null;
let cachedAt = 0;
let requestVersion = 0;
let cachedVersion = 0;
let landingRefreshInFlight: Promise<DiscordInviteStats | null> | null = null;
let nextLandingAttempt = 0;

function parseInviteStats(payload: DiscordInviteApiResponse): DiscordInviteStats | null {
  const memberCount = payload.approximate_member_count;
  const onlineCount = payload.approximate_presence_count;
  if (typeof memberCount !== "number" || typeof onlineCount !== "number") {
    return null;
  }

  return {
    guildName: payload.guild?.name?.trim() || "A House Divided",
    memberCount,
    onlineCount,
  };
}

async function requestInviteStats(forceRefresh: boolean, signal?: AbortSignal) {
  try {
    const response = await fetch(DISCORD_INVITE_API, {
      headers: { Accept: "application/json" },
      signal,
      ...(forceRefresh ? { cache: "no-store" } : { next: { revalidate: CACHE_TTL_MS / 1000 } }),
    });
    if (!response.ok) return null;
    return parseInviteStats((await response.json()) as DiscordInviteApiResponse);
  } catch {
    return null;
  }
}

async function requestLandingInviteStats(): Promise<DiscordInviteStats | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  const deadline = new Promise<null>((resolve) => {
    controller.signal.addEventListener("abort", () => resolve(null), { once: true });
  });

  try {
    return await Promise.race([requestInviteStats(false, controller.signal), deadline]);
  } finally {
    clearTimeout(timeout);
  }
}

async function refreshInviteStats(
  request: () => Promise<DiscordInviteStats | null>
): Promise<DiscordInviteStats | null> {
  const version = ++requestVersion;
  const stats = await request();
  if (stats && version > cachedVersion) {
    cachedStats = stats;
    cachedAt = Date.now();
    cachedVersion = version;
  }
  return cachedStats;
}

function hasFreshInviteStats(now: number) {
  return cachedStats !== null && now - cachedAt < CACHE_TTL_MS;
}

/** Fetch approximate Discord guild stats via the public invite API. */
export async function fetchDiscordInviteStats(options?: {
  forceRefresh?: boolean;
}): Promise<DiscordInviteStats | null> {
  const forceRefresh = options?.forceRefresh ?? false;
  if (!forceRefresh && hasFreshInviteStats(Date.now())) return cachedStats;
  return refreshInviteStats(() => requestInviteStats(forceRefresh));
}

export function getCachedDiscordInviteStats(): DiscordInviteStats | null {
  return cachedStats;
}

export async function refreshLandingDiscordInviteStats(): Promise<void> {
  if (landingRefreshInFlight) {
    await landingRefreshInFlight;
    return;
  }
  const now = Date.now();
  if (hasFreshInviteStats(now) || now < nextLandingAttempt) return;
  nextLandingAttempt = now + LANDING_RETRY_MS;
  landingRefreshInFlight = refreshInviteStats(requestLandingInviteStats).finally(() => {
    landingRefreshInFlight = null;
  });
  await landingRefreshInFlight;
}
