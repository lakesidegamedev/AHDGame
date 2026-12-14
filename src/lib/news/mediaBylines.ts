import { ObjectId, type Db } from "mongodb";
import { badRequest, forbidden, notFound } from "@/lib/api/errors";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { Character } from "@/lib/db/types/character";
import { activeNewsCharacter } from "./activeNewsCharacter";

type Writer = Pick<Character, "_id" | "userId">;

function mediaCeo(character: Writer) {
  return {
    type: "media" as const,
    ceoId: character._id,
    userId: character.userId,
    ceoVacant: { $ne: true },
    ceoType: { $nin: ["npp", "imperial"] as const },
  };
}

function bylineAccess(character: Writer) {
  return {
    type: "media" as const,
    $or: [mediaCeo(character), { mediaWriterIds: character._id }],
  };
}

export async function resolveMediaByline(db: Db, character: Writer, publisherId: string) {
  if (!ObjectId.isValid(publisherId)) throw badRequest("Invalid media company.");
  const company = await corporationsCollection(db).findOne(
    { _id: new ObjectId(publisherId), ...bylineAccess(character) },
    { projection: { name: 1 } }
  );
  if (!company) throw forbidden("You do not have permission to publish for this media company.");
  return { id: company._id.toString(), name: company.name };
}

export async function listMediaBylines(db: Db, userId: string) {
  const character = await activeNewsCharacter(db, userId);
  if (!character) return [];
  const companies = await corporationsCollection(db)
    .find(bylineAccess(character), {
      projection: { name: 1, mediaWriterIds: 1, ceoId: 1, userId: 1, ceoType: 1, ceoVacant: 1 },
    })
    .sort({ name: 1 })
    .toArray();
  const outlets = companies.map((company) => {
    const canManage =
      company.ceoId?.equals(character._id) &&
      company.userId?.equals(character.userId) &&
      !company.ceoVacant &&
      company.ceoType !== "npp" &&
      company.ceoType !== "imperial";
    return {
      id: company._id.toString(),
      name: company.name,
      writerIds: canManage ? (company.mediaWriterIds ?? []) : null,
    };
  });
  const ids = outlets.flatMap((outlet) => outlet.writerIds ?? []);
  const writers = ids.length
    ? await charactersCollection(db)
        .find({ _id: { $in: ids } }, { projection: { name: 1 } })
        .toArray()
    : [];
  const names = new Map(writers.map((writer) => [writer._id.toString(), writer.name]));
  return outlets.map(({ id, name, writerIds }) => ({
    id,
    name,
    writers:
      writerIds?.map((writerId) => ({
        id: writerId.toString(),
        name: names.get(writerId.toString()) ?? "Former character",
      })) ?? null,
  }));
}

export async function changeMediaWriter(
  db: Db,
  userId: string,
  input: { publisherId: string; characterId: string; action: "appoint" | "remove" }
) {
  const ceo = await activeNewsCharacter(db, userId);
  if (!ceo) throw forbidden("A character is required to manage a byline.");
  if (!ObjectId.isValid(input.publisherId) || !ObjectId.isValid(input.characterId))
    throw badRequest("Invalid company or character.");
  const writerId = new ObjectId(input.characterId);
  if (input.action === "appoint") {
    if (writerId.equals(ceo._id)) throw badRequest("The CEO can already publish.");
    const writer = await charactersCollection(db).findOne(
      { _id: writerId },
      { projection: { _id: 1 } }
    );
    if (!writer) throw notFound("Character not found.");
  }
  const result = await corporationsCollection(db).updateOne(
    { _id: new ObjectId(input.publisherId), ...mediaCeo(ceo) },
    input.action === "appoint"
      ? { $addToSet: { mediaWriterIds: writerId } }
      : { $pull: { mediaWriterIds: writerId } }
  );
  if (!result.matchedCount) throw forbidden("Only the media company CEO can manage writers.");
  return listMediaBylines(db, userId);
}
