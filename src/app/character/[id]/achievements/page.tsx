import { ObjectId } from "mongodb";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/mongodb";
import { parseCharacterId } from "@/lib/utils/profileUrls";
import { AchievementsShowcaseClient } from "./AchievementsShowcaseClient";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function AchievementsShowcasePage({ params }: PageProps) {
  const { id } = await params;
  const parsed = parseCharacterId(id);
  if (!parsed) notFound();

  const db = await getDb();
  const character =
    parsed.type === "sequential"
      ? await charactersCollection(db).findOne({ sequentialId: parsed.value })
      : await charactersCollection(db).findOne({ _id: new ObjectId(parsed.value) });
  if (!character) notFound();
  const border = character.userId
    ? (await fetchBordersByUserIds(db, [character.userId])).get(character.userId.toString())
    : undefined;

  return (
    <AchievementsShowcaseClient
      characterId={character._id.toString()}
      characterName={character.name}
      avatarUrl={character.avatarUrl}
      borderKey={border?.borderKey ?? null}
      tintColor={border?.tintColor ?? null}
    />
  );
}
