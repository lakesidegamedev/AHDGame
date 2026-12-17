import type { User } from "@/lib/db/types/user";

/**
 * Process-local cache for user profile documents. Auth checks account deletion
 * on the primary before admitting a session with a cached profile.
 */
const TTL_MS = 10_000;
const MAX_ENTRIES = 3_000;

// Disable the process cache in tests to isolate user state across cases.
const ENABLED = process.env.NODE_ENV !== "test";

type Entry = { user: User; expiresAt: number };

const cache = new Map<string, Entry>();

export function hasAccountDeletion(user: object): boolean {
  return Object.hasOwn(user, "accountDeletion");
}

export function getCachedUser(userId: string): User | undefined {
  if (!ENABLED) return undefined;
  const entry = cache.get(userId);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt || hasAccountDeletion(entry.user)) {
    cache.delete(userId);
    return undefined;
  }

  // Map preserves insertion order, so reinsert cache hits to keep the least
  // recently used key at the front for bounded eviction.
  cache.delete(userId);
  cache.set(userId, entry);
  return entry.user;
}

export function setCachedUser(userId: string, user: User): void {
  if (!ENABLED) return;
  cache.delete(userId);
  if (hasAccountDeletion(user)) return;
  cache.set(userId, { user, expiresAt: Date.now() + TTL_MS });
  if (cache.size > MAX_ENTRIES) {
    const oldestUserId = cache.keys().next().value;
    if (oldestUserId !== undefined) cache.delete(oldestUserId);
  }
}

/**
 * Drop a user from the cache so the next auth resolution re-reads from the DB.
 * Call this from any path that bans, unbans, or revokes a user's tokens.
 */
export function invalidateCachedUser(userId: string): void {
  cache.delete(userId);
}
