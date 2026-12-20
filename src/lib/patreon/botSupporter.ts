import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { statusResponse } from "@/lib/api/errors";
import { createAdminLog } from "@/lib/adminLog";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Character } from "@/lib/db/types/character";
import type { PatreonTier } from "@/lib/db/types/patreon";
import type { User } from "@/lib/db/types/user";
import { applyPatreonStatus } from "@/lib/patreon/service";
import { escapeRegex } from "@/lib/utils/escapeRegex";

export interface BotSupporterTargetInput {
  discordId?: string;
  name?: string;
}

export interface BotSupporterUpdateConfig {
  tier: PatreonTier | null;
  expiresAt: Date | null;
  adsDisabledDefault: boolean;
  provider?: "bot";
  logDetails: string;
  responseTier: string | null;
}

/**
 * Shared resolution and supporter-tier update flow for Discord bot supporter routes.
 */
export async function applyBotSupporterUpdate(
  db: Db,
  target: BotSupporterTargetInput,
  config: BotSupporterUpdateConfig
): Promise<NextResponse> {
  const { discordId, name } = target;
  let user: User | null = null;
  let character: Character | null = null;

  if (discordId) {
    user = await usersCollection(db).findOne({ discordId });
    if (user) {
      character = await charactersCollection(db).findOne(
        { userId: user._id },
        { projection: { _id: 1, name: 1 } }
      );
    }
  } else if (name) {
    character = await charactersCollection(db).findOne(
      {
        name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
      },
      { projection: { _id: 1, name: 1, userId: 1 } }
    );
    if (character) {
      user = await usersCollection(db).findOne({ _id: character.userId });
    }
  }

  if (!user) {
    return statusResponse(404, {
      found: false,
      message: discordId
        ? `No linked account found for Discord user ${discordId}.`
        : `No character found matching "${name}".`,
    });
  }

  if (!character) {
    return statusResponse(404, {
      found: false,
      message: "User found but has no character.",
    });
  }

  await applyPatreonStatus(db, {
    userId: user._id,
    tier: config.tier,
    expiresAt: config.expiresAt,
    adsDisabledDefault: config.adsDisabledDefault,
    ...(config.provider ? { provider: config.provider } : {}),
  });

  await createAdminLog({
    category: "account",
    action: "patreon_status_set",
    username: user.username,
    characterName: character.name,
    adminUsername: "Discord Bot",
    details: config.logDetails,
  });

  return NextResponse.json({
    found: true,
    characterId: character._id.toString(),
    characterName: character.name,
    discordId: user.discordId ?? null,
    discordUsername: user.discordUsername ?? null,
    tier: config.responseTier,
  });
}
