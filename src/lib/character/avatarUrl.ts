import { getDiscordAvatarUrl } from "@/lib/discord";

/** The account-level avatar sources a linked sign-in provider can contribute. */
export interface AvatarUserSource {
  googleAvatar?: string | null;
  discordId?: string | null;
  discordAvatar?: string | null;
}

/**
 * One portrait rule for every surface that shows a player: the character's own
 * uploaded avatar first, then the linked Google picture, then the Discord
 * avatar. The wealth list already resolved this way; the profile header only
 * read `character.avatarUrl`, so a player with a linked Discord avatar saw it
 * on the leaderboard and an initial on their own profile.
 */
export function resolveCharacterAvatarUrl(
  character: { avatarUrl?: string | null } | null | undefined,
  user?: AvatarUserSource | null
): string | null {
  const charUrl = character?.avatarUrl?.trim();
  if (charUrl) return charUrl;
  const google = user?.googleAvatar?.trim();
  if (google) return google;
  if (user?.discordId) {
    return getDiscordAvatarUrl(user.discordId, user.discordAvatar ?? null);
  }
  return null;
}
