import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NotificationType } from "@/lib/db/types/notifications";
import type { NotificationInput } from "@/lib/notifications";
import { createNotifications } from "@/lib/notifications";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export interface BoardRecipient {
  userId: ObjectId;
  characterId?: string;
}

function addCharacter(
  map: Map<string, BoardRecipient>,
  characterId: string | undefined,
  userIdByCharacter: Map<string, ObjectId>
): void {
  if (!characterId) return;
  const userId = userIdByCharacter.get(characterId);
  if (!userId || map.has(userId.toString())) return;
  map.set(userId.toString(), { userId, characterId });
}

/**
 * Load who should hear about a corporation's board votes: shareholders,
 * directors, CEOs of corporate shareholders, and the owning account as a
 * fallback. All lookups are batched across the given corporations.
 */
const MAJOR_SHAREHOLDER_NOTIFY_PCT = 0.05;

export async function loadBoardRecipients(
  db: Db,
  corporations: Corporation[]
): Promise<Map<string, BoardRecipient[]>> {
  const holdingCorpIds = new Set<string>();
  for (const corp of corporations) {
    for (const sh of corp.shareholders ?? []) {
      if (sh.corporationId) holdingCorpIds.add(sh.corporationId.toString());
    }
  }

  const holdingCorpCeos = new Map<string, string>();
  if (holdingCorpIds.size > 0) {
    const validIds = [...holdingCorpIds]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const holdings = await corporationsCollection(db)
      .find({ _id: { $in: validIds } }, { projection: { _id: 1, ceoId: 1, ceoType: 1 } })
      .toArray();
    for (const holding of holdings) {
      if (holding.ceoId && (holding.ceoType ?? "character") === "character") {
        holdingCorpCeos.set(holding._id.toString(), holding.ceoId.toString());
      }
    }
  }

  const characterIds = new Set<string>();
  for (const corp of corporations) {
    for (const sh of corp.shareholders ?? []) {
      if (sh.characterId) characterIds.add(sh.characterId.toString());
      if (sh.corporationId) {
        const ceoId = holdingCorpCeos.get(sh.corporationId.toString());
        if (ceoId) characterIds.add(ceoId);
      }
    }
    for (const seat of corp.boardOfDirectors ?? []) {
      if (seat.directorCharacterId) characterIds.add(seat.directorCharacterId.toString());
    }
    if (corp.ceoId && (corp.ceoType ?? "character") === "character") {
      characterIds.add(corp.ceoId.toString());
    }
  }

  const userIdByCharacter = new Map<string, ObjectId>();
  if (characterIds.size > 0) {
    const validIds = [...characterIds]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const characters = await charactersCollection(db)
      .find({ _id: { $in: validIds } }, { projection: { _id: 1, userId: 1 } })
      .toArray();
    for (const character of characters) {
      if (character.userId) {
        userIdByCharacter.set(character._id.toString(), character.userId);
      }
    }
  }

  const result = new Map<string, BoardRecipient[]>();
  for (const corp of corporations) {
    const recipients = new Map<string, BoardRecipient>();
    const totalShares = corp.totalShares ?? 0;
    const minNotifyShares = totalShares > 0 ? totalShares * MAJOR_SHAREHOLDER_NOTIFY_PCT : 0;
    for (const sh of corp.shareholders ?? []) {
      const shares = sh.shares ?? 0;
      if (shares <= 0 || shares < minNotifyShares) continue;
      if (sh.characterId) {
        addCharacter(recipients, sh.characterId.toString(), userIdByCharacter);
      } else if (sh.corporationId) {
        addCharacter(
          recipients,
          holdingCorpCeos.get(sh.corporationId.toString()),
          userIdByCharacter
        );
      }
    }
    for (const seat of corp.boardOfDirectors ?? []) {
      if (seat.directorCharacterId) {
        addCharacter(recipients, seat.directorCharacterId.toString(), userIdByCharacter);
      }
    }
    if (corp.userId && !recipients.has(corp.userId.toString())) {
      const characterId =
        corp.ceoId && (corp.ceoType ?? "character") === "character"
          ? corp.ceoId.toString()
          : undefined;
      recipients.set(corp.userId.toString(), { userId: corp.userId, characterId });
    }
    result.set(corp._id.toString(), [...recipients.values()]);
  }
  return result;
}

export function boardNotificationInputs(opts: {
  recipients: BoardRecipient[];
  type: NotificationType;
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  excludeCharacterId?: string;
  excludeUserId?: string;
}): NotificationInput[] {
  const inputs: NotificationInput[] = [];
  for (const recipient of opts.recipients) {
    if (opts.excludeUserId && recipient.userId.toString() === opts.excludeUserId) continue;
    if (opts.excludeCharacterId && recipient.characterId === opts.excludeCharacterId) continue;
    inputs.push({
      userId: recipient.userId,
      type: opts.type,
      title: opts.title,
      message: opts.message,
      metadata: {
        ...opts.metadata,
        ...(recipient.characterId ? { recipientCharacterId: recipient.characterId } : {}),
      },
    });
  }
  return inputs;
}

export async function notifyBoardVoteOpened(opts: {
  db: Db;
  corporation: Corporation;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
  actorCharacterId?: string;
  actorUserId?: string;
}): Promise<void> {
  const recipients = await loadBoardRecipients(opts.db, [opts.corporation]);
  const inputs = boardNotificationInputs({
    recipients: recipients.get(opts.corporation._id.toString()) ?? [],
    type: "board_vote_opened",
    title: opts.title,
    message: opts.message,
    metadata: { corporationId: opts.corporation._id.toString(), ...opts.metadata },
    excludeCharacterId: opts.actorCharacterId,
    excludeUserId: opts.actorUserId,
  });
  if (inputs.length > 0) await createNotifications(inputs, opts.db);
}
