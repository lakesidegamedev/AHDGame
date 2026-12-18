import { ObjectId, type Db } from "mongodb";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { usersCollection } from "@/lib/db/repositories/users";
import { getGameStateCore } from "@/lib/gameState";
import { compareTimelineItems, summarizeTimelineCounts } from "./rules/timelineRules";
import { loadConstructionTimelineItems } from "./sources/construction";
import { loadGovernmentTimelineItems } from "./sources/government";
import { loadMarketTimelineItems } from "./sources/markets";
import { loadPoliticalTimelineItems } from "./sources/politics";
import type {
  PlayerTimelineResponse,
  TimelineContext,
  TimelineItem,
  TimelineOwnedCorporation,
  TimelineSource,
} from "./types";

const DEFAULT_SOURCES: TimelineSource[] = [
  loadPoliticalTimelineItems,
  loadMarketTimelineItems,
  loadConstructionTimelineItems,
  loadGovernmentTimelineItems,
];

export async function collectPlayerTimeline(
  ctx: TimelineContext,
  sources: TimelineSource[] = DEFAULT_SOURCES
): Promise<PlayerTimelineResponse> {
  const settled = await Promise.allSettled(sources.map((source) => source(ctx)));
  const seen = new Set<string>();
  const nowMs = ctx.now.getTime();

  const items: TimelineItem[] = settled
    .flatMap((res) => (res.status === "fulfilled" ? res.value : []))
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)))
    .sort((a, b) => compareTimelineItems(a, b, ctx.currentTurn, nowMs));

  return {
    currentTurn: ctx.currentTurn,
    asOf: ctx.now.toISOString(),
    counts: summarizeTimelineCounts(items),
    corporations: ctx.ceoCorporations.map((c) => ({
      id: c._id.toString(),
      name: c.name,
    })),
    items,
  };
}

export async function loadPlayerTimeline(
  db: Db,
  userId: string
): Promise<PlayerTimelineResponse | null> {
  if (!ObjectId.isValid(userId)) return null;

  const user = await usersCollection(db).findOne(
    { _id: new ObjectId(userId) },
    { projection: { activeCharacterId: 1, activeCharacterType: 1, createdAt: 1 } }
  );
  if (!user?.activeCharacterId || user.activeCharacterType === "imperial") return null;

  const characterId = user.activeCharacterId;
  const [character, game, seats, cabinetOffices, ceoCorporations] = await Promise.all([
    charactersCollection(db).findOne(
      { _id: characterId },
      {
        projection: {
          name: 1,
          countryId: 1,
          party: 1,
          homeState: 1,
          partyJoinedTurn: 1,
          foundedPartyId: 1,
          createdAt: 1,
        },
      }
    ),
    getGameStateCore(db),
    electedOfficialsCollection(db)
      .find(
        { characterId, isNPP: { $ne: true } },
        { projection: { officeType: 1, countryId: 1, state: 1, seatsHeld: 1 } }
      )
      .limit(20)
      .toArray(),
    cabinetMembersCollection(db)
      .find({ characterId }, { projection: { countryId: 1, positionId: 1, acting: 1 } })
      .limit(10)
      .toArray(),
    corporationsCollection(db)
      .find(
        { ceoId: characterId, ceoVacant: { $ne: true } },
        {
          projection: {
            _id: 1,
            sequentialId: 1,
            name: 1,
            countryId: 1,
            pendingShareIssuance: 1,
          },
        }
      )
      .limit(20)
      .toArray(),
  ]);

  if (!character) return null;

  const currentTurn = game?.currentTurn ?? 0;
  const now = new Date();
  const ctx: TimelineContext = {
    db,
    characterId,
    characterName: character.name,
    charKey: characterId.toString(),
    countryId: character.countryId ?? null,
    currentTurn,
    preset: game?.preset,
    now,
    dueSoonCtx: {
      db,
      characterId,
      charKey: characterId.toString(),
      countryId: character.countryId ?? null,
      currentTurn,
      preset: game?.preset,
      now,
      seats,
      member: {
        party: character.party,
        homeState: character.homeState,
        partyJoinedTurn: character.partyJoinedTurn,
        foundedPartyId: character.foundedPartyId,
        createdAt: character.createdAt,
        userCreatedAt: user.createdAt,
      },
    },
    ceoCorporations: ceoCorporations as TimelineOwnedCorporation[],
    cabinetOffices: cabinetOffices.map((seat) => ({
      countryId: seat.countryId,
      positionId: seat.positionId,
      acting: seat.acting,
    })),
  };

  return collectPlayerTimeline(ctx);
}
