/**
 * Bundestag holders see their direct and list mandates in one current office.
 * List-only winners gain an office; departing holders lose it. Parliamentary
 * executive roles survive reconciliation through preserveExecutiveOffice.
 */
import type { Db, AnyBulkWriteOperation, Filter } from "mongodb";
import type { Character, OfficeType } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { getExecutiveOfficeKeys } from "@/lib/elections/executiveOffice";
import { preserveExecutiveOffice } from "@/lib/elections/resolution/generalResolutionHelpers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";

export async function reconcileBundestagHolderOffices(
  db: Db,
  now: Date,
  currentTurn?: number,
  telemetryActors?: Map<string, Pick<Character, "userId" | "currentOffice">>
): Promise<ElectedOfficial[]> {
  const officials = await electedOfficialsCollection(db)
    .find(
      { countryId: "DE", officeType: "bundestag" },
      {
        projection: {
          characterId: 1,
          nppId: 1,
          state: 1,
          seatsHeld: 1,
          party: 1,
          seatSource: 1,
          legislativeAbstention: 1,
        },
      }
    )
    .toArray();
  const characterIds = officials.flatMap((o) => (o.characterId ? [o.characterId] : []));
  const nppIds = officials.flatMap((o) => (o.nppId ? [o.nppId] : []));
  const [characters, npps] = await Promise.all([
    charactersCollection(db)
      .find(
        { _id: { $in: characterIds } },
        { projection: { _id: 1, currentOffice: 1, party: 1, userId: 1 } }
      )
      .toArray(),
    nppsCollection(db)
      .find({ _id: { $in: nppIds } }, { projection: { _id: 1, currentOffice: 1 } })
      .toArray(),
  ]);
  for (const character of characters) telemetryActors?.set(character._id.toString(), character);
  const departingFilter: Filter<Character> = {
    countryId: "DE",
    "currentOffice.type": "bundestag",
    _id: { $nin: characterIds },
  };
  const departingPlayers =
    currentTurn !== undefined
      ? await charactersCollection(db)
          .find(departingFilter, { projection: { _id: 1, party: 1 } })
          .toArray()
          .catch(() => [])
      : [];
  const officeTransitions: Array<{
    officeType: string;
    transitionType: "gained" | "left" | "lost";
    partyId?: string;
  }> = [];
  const characterWrites: AnyBulkWriteOperation<Character>[] = [];
  const nppWrites: AnyBulkWriteOperation<NPP>[] = [];
  const vacancyWrites: AnyBulkWriteOperation<ElectedOfficial>[] = [];
  for (const [actors, npp] of [
    [characters, false],
    [npps, true],
  ] as const) {
    for (const actor of actors) {
      const held = officials.filter((o) => (npp ? o.nppId : o.characterId)?.equals(actor._id));
      // NPP aggregate representatives can label list blocs in several Länder.
      // Keep their existing Land when possible; currentOffice describes that
      // Land, while electedOfficials remains the full chamber's source of truth.
      const priorState =
        actor.currentOffice && "state" in actor.currentOffice
          ? actor.currentOffice.state
          : undefined;
      const state = held.some((o) => o.state === priorState) ? priorState : held[0]?.state;
      if (!state) continue;
      const seatsHeld = held
        .filter((o) => o.state === state)
        .reduce((sum, o) => sum + (o.seatsHeld ?? 0), 0);
      const office: OfficeType = { type: "bundestag", state, seatsHeld };
      const nextOffice = preserveExecutiveOffice(office, actor.currentOffice ?? null);
      if (
        !npp &&
        currentTurn !== undefined &&
        nextOffice.type === "bundestag" &&
        actor.currentOffice?.type !== "bundestag"
      ) {
        if (actor.currentOffice)
          officeTransitions.push({
            officeType: actor.currentOffice.type,
            transitionType: "left",
            partyId: actor.party ?? undefined,
          });
        officeTransitions.push({
          officeType: "bundestag",
          transitionType: "gained",
          partyId: held[0]?.party ?? actor.party ?? undefined,
        });
      }
      const identity = npp ? { nppId: actor._id } : { characterId: actor._id };
      vacancyWrites.push({
        updateMany: {
          filter: { ...identity, officeType: { $nin: [...getExecutiveOfficeKeys(), "bundestag"] } },
          update: {
            $set: { characterId: null, nppId: null, isNPP: false, updatedAt: now },
            $unset: { characterName: "", party: "", seatsHeld: "" },
          },
        },
      });
      const update = { $set: { currentOffice: nextOffice, updatedAt: now } };
      if (npp) nppWrites.push({ updateOne: { filter: { _id: actor._id }, update } });
      else characterWrites.push({ updateOne: { filter: { _id: actor._id }, update } });
    }
  }
  if (vacancyWrites.length) await electedOfficialsCollection(db).bulkWrite(vacancyWrites);
  if (characterWrites.length) await charactersCollection(db).bulkWrite(characterWrites);
  if (nppWrites.length) await nppsCollection(db).bulkWrite(nppWrites);
  await charactersCollection(db).updateMany(departingFilter, {
    $set: { currentOffice: null, updatedAt: now },
  });
  await nppsCollection(db).updateMany(
    { countryId: "DE", "currentOffice.type": "bundestag", _id: { $nin: nppIds } },
    { $set: { currentOffice: null, updatedAt: now } }
  );
  if (currentTurn !== undefined) {
    officeTransitions.push(
      ...departingPlayers.map((character) => ({
        officeType: "bundestag",
        transitionType: "lost" as const,
        partyId: character.party ?? undefined,
      }))
    );
    await Promise.all(
      officeTransitions.map((transition) =>
        captureOfficeTransition({
          db,
          ...transition,
          selectionMethod: "election",
          nationId: "DE",
          turn: currentTurn,
        })
      )
    );
  }
  return officials.filter((official) => !official.legislativeAbstention);
}
