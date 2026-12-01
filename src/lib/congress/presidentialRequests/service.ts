import { ObjectId, type Db, type Document } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import type { ProposeNationalBillInput } from "@/lib/legislature/commands/proposeNationalBill";
import { proposeNationalBill } from "@/lib/legislature/commands/proposeNationalBill";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { createNotifications } from "@/lib/notifications";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { presidentialBillRequestsCollection } from "@/lib/db/repositories/presidentialBillRequests";

interface RequestRow extends Document {
  _id: ObjectId;
  title: string;
  summary: string;
  status: "open" | "sponsoring" | "sponsored";
  presidentId: ObjectId;
  presidentName: string;
  createdAt: Date;
  billId?: ObjectId;
}

export async function createPresidentialRequest(
  db: Db,
  user: AuthUser,
  title: string,
  summary: string
) {
  return withAtomicStatusResult(db, async (tx) => {
    const character = await getCharacterByUserId(tx, user.userId);
    if (!character)
      return { status: 403, body: { error: "Only the sitting US President can request a bill." } };
    const officials = electedOfficialsCollection<Document>(tx);
    const office = await officials.findOne({
      officeType: "president",
      characterId: character._id,
      $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
    });
    if (!office)
      return { status: 403, body: { error: "Only the sitting US President can request a bill." } };
    const fence = await officials.updateOne(
      { _id: office._id, characterId: character._id },
      { $inc: { billRequestRevision: 1 } }
    );
    if (!fence.matchedCount)
      return { status: 409, body: { error: "The President changed. Refresh and try again." } };
    const row: RequestRow = {
      _id: new ObjectId(),
      title,
      summary,
      presidentId: character._id,
      presidentName: character.name,
      status: "open",
      createdAt: new Date(),
    };
    await presidentialBillRequestsCollection<RequestRow>(tx).insertOne(row);
    const seats = await officials
      .find(
        {
          officeType: { $in: ["house", "senate"] },
          $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
          isNPP: { $ne: true },
          characterId: { $ne: null },
        },
        { projection: { characterId: 1 } }
      )
      .toArray();
    const members = await charactersCollection(tx)
      .find({ _id: { $in: seats.map((s) => s.characterId) } }, { projection: { userId: 1 } })
      .toArray();
    await createNotifications(
      members.map((member) => ({
        userId: member.userId,
        type: "system",
        title: "Presidential sponsorship request",
        message: `The President has asked Congress to introduce "${title}". Review the request on the Bills tab.`,
        metadata: {
          type: "presidential_sponsorship_requested",
          countryId: "US",
          requestId: row._id.toString(),
          recipientCharacterId: member._id.toString(),
        },
      })),
      tx
    );
    return { status: 201, body: { id: String(row._id) } };
  });
}

export async function sponsorPresidentialRequest(
  db: Db,
  user: AuthUser,
  id: ObjectId,
  input: ProposeNationalBillInput
) {
  return withAtomicStatusResult(db, async (tx) => {
    const character = await getCharacterByUserId(tx, user.userId);
    if (!character)
      return {
        status: 403,
        body: { error: "Only a sitting member of Congress can sponsor a request." },
      };
    const official = await electedOfficialsCollection(tx).findOne({
      characterId: character._id,
      officeType: { $in: ["house", "senate"] },
      $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
    });
    if (!official)
      return {
        status: 403,
        body: { error: "Only a sitting member of Congress can sponsor a request." },
      };
    const fence = await electedOfficialsCollection<Document>(tx).updateOne(
      { _id: official._id, characterId: character._id, officeType: official.officeType },
      { $inc: { billRequestRevision: 1 } }
    );
    if (!fence.matchedCount)
      return {
        status: 409,
        body: { error: "Your Congressional seat changed. Refresh and try again." },
      };
    const requests = presidentialBillRequestsCollection<RequestRow>(tx);
    const claim = await requests.updateOne(
      { _id: id, status: "open" },
      { $set: { status: "sponsoring" } }
    );
    if (!claim.matchedCount)
      return {
        status: 409,
        body: { error: "This request has already been sponsored or is unavailable." },
      };
    const result = await proposeNationalBill(
      tx,
      "US",
      { ...user, isAdmin: false },
      { ...input, proposeViaPartyNpp: false }
    );
    if (result.status !== 201) return result;
    if (typeof result.body.billId !== "string" || !ObjectId.isValid(result.body.billId))
      return { status: 500, body: { error: "The bill could not be linked to the request." } };
    const billId = new ObjectId(result.body.billId);
    const linked = await requests.updateOne(
      { _id: id, status: "sponsoring" },
      {
        $set: {
          status: "sponsored",
          billId,
          sponsorId: character._id,
          sponsorName: character.name,
          sponsoredAt: new Date(),
        },
      }
    );
    if (!linked.matchedCount)
      return { status: 409, body: { error: "The request changed. Refresh and try again." } };
    return result;
  });
}
