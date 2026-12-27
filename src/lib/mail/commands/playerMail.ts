import { ApiError, badRequest, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { PlayerMail, PlayerMailReport } from "@/lib/db/types/playerMail";
import type { User } from "@/lib/db/types/user";
import { ObjectId, type Db } from "mongodb";
import { createNotifications } from "@/lib/notifications";
import { containsSlurInTextOrTranslation } from "@/lib/translation/moderateNonEnglish";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { playerMailCollection } from "@/lib/db/repositories/playerMail";
import { playerMailReportsCollection } from "@/lib/db/repositories/playerMailReports";

type MailSender = Pick<Character, "_id" | "name" | "sequentialId" | "userId">;

export async function sendPlayerMail(
  db: Db,
  sender: MailSender,
  toCharacterId: string,
  subject: string,
  body: string
): Promise<void> {
  if (toCharacterId === sender._id.toString()) {
    throw badRequest("Cannot send mail to yourself");
  }
  // Same slur filter as news posts and discussions (App Store rule 1.2).
  if (await containsSlurInTextOrTranslation(db, `${subject} ${body}`)) {
    throw badRequest("Your message contains prohibited language and cannot be sent.");
  }

  const toCharOid = new ObjectId(toCharacterId);
  const toChar = await charactersCollection(db).findOne({ _id: toCharOid });
  if (!toChar) {
    throw notFound("Recipient not found");
  }

  const toUser = await usersCollection(db).findOne({ _id: toChar.userId });
  // Same message for banned and blocking recipients: a blocked sender is not
  // told they were blocked.
  if (toUser?.isBanned || toUser?.blockedUserIds?.some((id) => id.equals(sender.userId))) {
    throw badRequest("Cannot send mail to this player");
  }

  const now = new Date();
  const mail: Omit<PlayerMail, "_id"> = {
    fromCharacterId: sender._id,
    fromCharacterName: sender.name,
    fromCharacterSequentialId: sender.sequentialId ?? 0,
    toUserId: toChar.userId,
    toCharacterId: toCharOid,
    toCharacterName: toChar.name,
    toCharacterSequentialId: toChar.sequentialId ?? 0,
    subject,
    body,
    read: false,
    deletedByRecipient: false,
    deletedBySender: false,
    createdAt: now,
  };

  await playerMailCollection<Omit<PlayerMail, "_id">>(db).insertOne(mail);
}

export async function markReceivedMailRead(db: Db, userId: string, mailId: string): Promise<void> {
  if (!ObjectId.isValid(mailId)) {
    throw notFound("Mail not found");
  }

  const mailOid = new ObjectId(mailId);
  const userOid = new ObjectId(userId);
  const mail = await playerMailCollection(db).findOne({
    _id: mailOid,
    toUserId: userOid,
    deletedByRecipient: false,
  });

  if (!mail) {
    throw notFound("Mail not found");
  }

  await playerMailCollection(db).updateOne(
    { _id: mailOid, toUserId: userOid },
    { $set: { read: true } }
  );
}

/**
 * Marks many received mails read in one write. Unknown, foreign or deleted ids
 * are ignored rather than failing the batch, since the caller is clearing a
 * list that may have changed since it was loaded.
 */
export async function markReceivedMailReadMany(
  db: Db,
  userId: string,
  mailIds: string[]
): Promise<void> {
  const mailOids = mailIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (mailOids.length === 0) return;

  await playerMailCollection(db).updateMany(
    { _id: { $in: mailOids }, toUserId: new ObjectId(userId), deletedByRecipient: false },
    { $set: { read: true } }
  );
}

export async function deleteReceivedMail(db: Db, userId: string, mailId: string): Promise<void> {
  if (!ObjectId.isValid(mailId)) {
    throw notFound("Mail not found");
  }

  const mailOid = new ObjectId(mailId);
  const userOid = new ObjectId(userId);
  const mail = await playerMailCollection(db).findOne({
    _id: mailOid,
    toUserId: userOid,
    deletedByRecipient: false,
  });

  if (!mail) {
    throw notFound("Mail not found");
  }

  await playerMailCollection(db).updateOne(
    { _id: mailOid, toUserId: userOid },
    { $set: { deletedByRecipient: true } }
  );

  if (mail.deletedBySender) {
    await playerMailCollection(db).deleteOne({ _id: mailOid });
  }
}

export async function deleteSentMail(db: Db, characterId: ObjectId, mailId: string): Promise<void> {
  if (!ObjectId.isValid(mailId)) {
    throw notFound("Mail not found");
  }

  const mailOid = new ObjectId(mailId);
  const mail = await playerMailCollection(db).findOne({
    _id: mailOid,
    fromCharacterId: characterId,
    deletedBySender: false,
  });

  if (!mail) {
    throw notFound("Mail not found");
  }

  await playerMailCollection(db).updateOne(
    { _id: mailOid, fromCharacterId: characterId },
    { $set: { deletedBySender: true } }
  );

  if (mail.deletedByRecipient) {
    await playerMailCollection(db).deleteOne({ _id: mailOid });
  }
}

export async function reportReceivedMail(db: Db, userId: string, mailId: string): Promise<void> {
  if (!ObjectId.isValid(mailId)) {
    throw forbidden("Forbidden");
  }

  const mailOid = new ObjectId(mailId);
  const userOid = new ObjectId(userId);
  const mail = await playerMailCollection(db).findOne({
    _id: mailOid,
    toUserId: userOid,
    deletedByRecipient: false,
  });

  if (!mail) {
    throw forbidden("Forbidden");
  }

  const existing = await playerMailReportsCollection(db).findOne({ mailId: mailOid });
  if (existing) {
    throw new ApiError(409, "Already reported");
  }

  const report: Omit<PlayerMailReport, "_id"> = {
    mailId: mailOid,
    mailSnapshot: {
      fromCharacterId: mail.fromCharacterId,
      fromCharacterName: mail.fromCharacterName,
      fromCharacterSequentialId: mail.fromCharacterSequentialId,
      toUserId: mail.toUserId,
      toCharacterId: mail.toCharacterId,
      toCharacterName: mail.toCharacterName,
      toCharacterSequentialId: mail.toCharacterSequentialId,
      subject: mail.subject,
      body: mail.body,
      createdAt: mail.createdAt,
    },
    reportedByUserId: userOid,
    status: "pending",
    createdAt: new Date(),
  };

  await playerMailReportsCollection<Omit<PlayerMailReport, "_id">>(db).insertOne(report);

  const staffUsers = await usersCollection(db)
    .find(
      { $or: [{ isAdmin: true }, { role: "admin" }, { role: "moderator" }] },
      { projection: { _id: 1 } }
    )
    .toArray();

  await createNotifications(
    staffUsers.map((u) => ({
      userId: u._id,
      type: "system" as const,
      title: "New Mail Report",
      message: `A player reported a message. Review it under Mail Reports in the moderator or admin panel.`,
    }))
  );
}
