import type { Db } from "mongodb";
import type { Notification } from "@/lib/db/types/notifications";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { US_SENATE_2020 } from "@/lib/countries/us/data/historicalSeats2020";

export function isFilledOfficial(official: Pick<ElectedOfficial, "characterId" | "nppId"> | null) {
  return Boolean(official?.characterId || official?.nppId);
}

/** A deliberately unseated mandate is held open for its elected term. */
export function canAppointToSenateSeat(
  official: Pick<ElectedOfficial, "characterId" | "nppId" | "legislativeAbstention"> | null
) {
  return !isFilledOfficial(official) && !official?.legislativeAbstention;
}

export async function getVacantUSSenateClasses(db: Db, state: string) {
  const officials = await electedOfficialsCollection(db)
    .find({ ...officialsCountryScope("US"), officeType: "senate", state })
    .project<
      Pick<ElectedOfficial, "senateClass" | "characterId" | "nppId" | "legislativeAbstention">
    >({
      senateClass: 1,
      characterId: 1,
      nppId: 1,
      legislativeAbstention: 1,
    })
    .toArray();
  const filled = new Set(
    officials
      .filter((official) => !canAppointToSenateSeat(official))
      .map((official) => official.senateClass)
  );

  return US_SENATE_2020.flatMap((seat) =>
    seat.state === state && seat.senateClass && !filled.has(seat.senateClass)
      ? [seat.senateClass]
      : []
  ).sort((a, b) => a - b);
}

export async function notifyGovernorOfSenateVacancy(
  db: Db,
  state: string | undefined,
  senateClass: 1 | 2 | 3 | undefined
): Promise<void> {
  if (!state || !senateClass) return;

  const governorOfficial = await electedOfficialsCollection(db).findOne({
    officeType: "governor",
    state,
    characterId: { $ne: null },
  });

  if (!governorOfficial?.characterId) return;

  const governorChar = await charactersCollection(db).findOne({
    _id: governorOfficial.characterId,
  });

  if (!governorChar?.userId) return;

  await notificationsCollection<Omit<Notification, "_id">>(db).insertOne({
    userId: governorChar.userId,
    title: "Senate Seat Vacant",
    message: `A Senate seat in ${state} (Class ${senateClass}) has become vacant. You may appoint a replacement.`,
    type: "system",
    read: false,
    metadata: {
      officeType: "senate",
      state,
      senateClass,
    },
    createdAt: new Date(),
  });
}
