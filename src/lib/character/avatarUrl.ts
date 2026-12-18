import { getDiscordAvatarUrl } from "@/lib/discord";

/** The account-level avatar source a linked sign-in provider can contribute. */
export interface AvatarUserSource {
  discordId?: string | null;
  discordAvatar?: string | null;
}

/**
 * One portrait rule for every surface that shows a player: the character's own
 * uploaded avatar first, then the linked Discord avatar. Social sign-in pictures
 * (Google) are deliberately not used — they often carry a real name or face the
 * player did not choose to publish in the game.
 *
 * The wealth list already fell back to Discord; the profile header only read
 * `character.avatarUrl`, so a player with a linked Discord avatar saw it on
 * the leaderboard and an initial on their own profile.
 */
export function resolveCharacterAvatarUrl(
  character: { avatarUrl?: string | null } | null | undefined,
  user?: AvatarUserSource | null
): string | null {
  const charUrl = character?.avatarUrl?.trim();
  if (charUrl) return charUrl;
  if (user?.discordId) {
    return getDiscordAvatarUrl(user.discordId, user.discordAvatar ?? null);
  }
  return null;
}
