import type { Db, ObjectId } from "mongodb";
import { ObjectId as MongoObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { withSessionDb } from "@/lib/db/sessionDb";
import { plainDashes } from "@/lib/notifications";

const COOLDOWN_MS = 12 * 60 * 60 * 1000;

export async function canAnnounce(db: Db, countryId: CountryId, characterId: ObjectId) {
  const head = await getHeadOfGovernmentCharacterId(db, countryId);
  if (head?.equals(characterId)) return true;
  const cabinet = await getCabinetMembersCollection(db).findOne({ countryId, characterId });
  if (cabinet) return true;
  return !!(await electedOfficialsCollection(db).findOne({
    countryId,
    characterId,
    officeType: "vicePresident",
  }));
}

export async function sendAnnouncement(
  db: Db,
  input: {
    countryId: CountryId;
    characterId: ObjectId;
    title: string;
    message: string;
  },
  now = new Date()
): Promise<"sent" | "forbidden" | "cooldown"> {
  return withSessionDb(db, async (tx) => {
    const sender = await charactersCollection(tx).findOne({
      _id: input.characterId,
      countryId: input.countryId,
    });
    if (!sender || !(await canAnnounce(tx, input.countryId, input.characterId))) return "forbidden";
    const claim = await charactersCollection(tx).updateOne(
      {
        _id: input.characterId,
        countryId: input.countryId,
        $or: [
          { lastCountryAnnouncementAt: { $exists: false } },
          { lastCountryAnnouncementAt: { $lte: new Date(now.getTime() - COOLDOWN_MS) } },
        ],
      },
      { $set: { lastCountryAnnouncementAt: now } }
    );
    if (claim.modifiedCount !== 1) return "cooldown";
    const recipients = await charactersCollection(tx)
      .find(
        {
          countryId: input.countryId,
          userId: { $exists: true, $ne: new MongoObjectId("000000000000000000000000") },
        },
        { projection: { _id: 1, userId: 1 } }
      )
      .toArray();
    const deliverable = recipients.filter((recipient) => recipient.userId instanceof MongoObjectId);
    for (let i = 0; i < deliverable.length; i += 1000) {
      await notificationsCollection(tx).insertMany(
        deliverable.slice(i, i + 1000).map((recipient) => ({
          _id: new MongoObjectId(),
          userId: recipient.userId,
          type: "system" as const,
          title: plainDashes(input.title, "title"),
          message: plainDashes(`${sender.name}: ${input.message}`, "message"),
          read: false,
          createdAt: now,
          metadata: {
            type: "executive_announcement",
            recipientCharacterId: recipient._id.toString(),
            senderCharacterId: sender._id.toString(),
            senderName: sender.name,
            countryId: input.countryId,
          },
        }))
      );
    }
    return "sent";
  });
}
