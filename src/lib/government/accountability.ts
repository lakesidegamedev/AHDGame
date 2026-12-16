import { subNationalChamberSeats } from "@/lib/states/rules/seatSelectors";
/** Batched government responsibility and continuous party-tenure observation. */
import type { Db, ObjectId } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import {
  getLowerChamberOfficeType,
  getUpperChamberOfficeType,
} from "@/lib/legislature/chamberOfficeType";

import type { GovernmentAccountability } from "@/lib/db/types/governmentAccountability";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { GameState } from "@/lib/db/types/gameState";
import {
  responsibilityShares,
  accountabilityDrain,
  continuingPartySinceTurn,
} from "./rules/accountability";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { countryStateCollection } from "@/lib/db/repositories/countryState";
import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";
import { governmentAccountabilityCollection } from "@/lib/db/repositories/governmentAccountability";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";

/** Parties holding a country's national executive, with that government's approval. */
export interface NationalExecutiveParties {
  parties: ReadonlySet<string>;
  approval: number;
}

export interface AccountabilityGovernmentRows {
  officials: ElectedOfficial[];
  formations: GovernmentFormation[];
}

interface AccountabilityPreloads {
  game?: Pick<GameState, "currentTurn" | "preset"> | null;
  characterParty?: ReadonlyMap<string, string | undefined>;
  nppParty?: ReadonlyMap<string, string | undefined>;
}

type ActorParty = { _id: ObjectId; party?: string };

async function loadActorParties(
  ids: ObjectId[],
  load: (ids: ObjectId[]) => Promise<ActorParty[]>,
  preloaded?: ReadonlyMap<string, string | undefined>
): Promise<ReadonlyMap<string, string | undefined>> {
  const missing = preloaded ? ids.filter((id) => !preloaded.has(String(id))) : ids;
  if (preloaded && missing.length === 0) return preloaded;
  const rows = await load(missing);
  const parties = new Map(preloaded);
  for (const row of rows) parties.set(String(row._id), row.party);
  return parties;
}

/**
 * Observe government accountability for every country and return the
 * per-party favorability drains. When `executives` is passed it is filled with
 * each country's governing parties and approval, for callers that scale other
 * consequences by who holds power.
 */
export async function observeGovernmentAccountability(
  db: Db,
  executives?: Map<CountryId, NationalExecutiveParties>,
  sharedRows?: AccountabilityGovernmentRows,
  preloaded?: AccountabilityPreloads
): Promise<Map<string, number>> {
  const [game, officials, formations, approvals, regionalApprovals, previous, states, runtimes] =
    await Promise.all([
      preloaded?.game !== undefined
        ? preloaded.game
        : gameStateCollection(db).findOne(
            { _id: "current" },
            { projection: { currentTurn: 1, preset: 1 } }
          ),
      sharedRows?.officials ??
        electedOfficialsCollection(db)
          .find(
            {},
            {
              projection: {
                countryId: 1,
                officeType: 1,
                state: 1,
                party: 1,
                characterId: 1,
                nppId: 1,
                seatsHeld: 1,
              },
            }
          )
          .toArray(),
      sharedRows?.formations.filter((formation) => formation.status === "formed") ??
        governmentFormationsCollection(db)
          .find(
            { status: "formed" },
            {
              projection: {
                countryId: 1,
                pmCharacterId: 1,
                pmNppId: 1,
                governingPartyId: 1,
                formationType: 1,
                coalitionPartyIds: 1,
                coalitionId: 1,
              },
            }
          )
          .toArray(),
      governmentApprovalsCollection<{ _id: CountryId; approvalRating: number }>(db)
        .find({}, { projection: { approvalRating: 1 } })
        .toArray(),
      stateApprovalHistoryCollection(db)
        .find({}, { projection: { countryId: 1, stateId: 1, approvalRating: 1 } })
        .toArray(),
      governmentAccountabilityCollection(db).find({}).toArray(),
      statesCollection(db)
        .find({}, { projection: { countryId: 1, stateSenateSeats: 1 } })
        .toArray(),
      countryStateCollection<{ _id: CountryId; governmentType: string }>(db)
        .find({}, { projection: { governmentType: 1 } })
        .toArray(),
    ]);
  const turn = game?.currentTurn ?? 0;
  const charIds = [
    ...formations.flatMap((g) => (g.pmCharacterId ? [g.pmCharacterId] : [])),
    ...officials.flatMap((o) =>
      o.officeType === "president" && o.characterId ? [o.characterId] : []
    ),
  ];
  const nppIds = [
    ...formations.flatMap((g) => (g.pmNppId ? [g.pmNppId] : [])),
    ...officials.flatMap((o) => (o.officeType === "president" && o.nppId ? [o.nppId] : [])),
  ];
  const [characterParty, nppParty, coalitions] = await Promise.all([
    loadActorParties(
      charIds,
      (ids) =>
        charactersCollection<ActorParty>(db)
          .find({ _id: { $in: ids } }, { projection: { party: 1 } })
          .toArray(),
      preloaded?.characterParty
    ),
    loadActorParties(
      nppIds,
      (ids) =>
        nppsCollection<ActorParty>(db)
          .find({ _id: { $in: ids } }, { projection: { party: 1 } })
          .toArray(),
      preloaded?.nppParty
    ),
    coalitionsCollection<{
      sequentialId: number;
      countryId: CountryId;
      members: { partySequentialId: number }[];
    }>(db)
      .find(
        {
          sequentialId: {
            $in: formations.flatMap((g) => (g.coalitionId != null ? [g.coalitionId] : [])),
          },
        },
        { projection: { sequentialId: 1, countryId: 1, members: 1 } }
      )
      .toArray(),
  ]);
  const approvalByCountry = new Map(approvals.map((a) => [a._id, a.approvalRating]));
  const prior = new Map(previous.map((p) => [p._id, p]));
  const types = new Map(runtimes.map((r) => [r._id, r.governmentType]));
  const officialsByCountry = new Map<CountryId, typeof officials>();
  const officialsByState = new Map<string, typeof officials>();
  for (const official of officials) {
    if (!official.countryId) continue;
    const countryRows = officialsByCountry.get(official.countryId) ?? [];
    countryRows.push(official);
    officialsByCountry.set(official.countryId, countryRows);
    if (!official.state) continue;
    const key = `${official.countryId}:${official.state}`;
    const stateRows = officialsByState.get(key) ?? [];
    stateRows.push(official);
    officialsByState.set(key, stateRows);
  }
  const stateByCountryAndId = new Map(
    states.map((state) => [`${state.countryId}:${state._id}`, state])
  );
  const responsibilityKey = (party: string | undefined, identity: string | undefined) =>
    party === "independent" || !party ? (identity ? `@${identity}` : null) : party;
  const drains = new Map<string, number>();
  const observations: GovernmentAccountability[] = [];
  const attributionRepairs: {
    countryId: CountryId;
    fields: { governingPartyId?: string; formationType?: null };
  }[] = [];
  const observe = (
    countryId: CountryId,
    stateId: string | null,
    shares: Record<string, number>,
    approval: number,
    nationalGoverningParties?: ReadonlySet<string>
  ) => {
    for (const [partyId, responsibility] of Object.entries(shares)) {
      if (responsibility <= 0) continue;
      const id = `${countryId}:${stateId ?? "national"}:${partyId}`;
      const sinceTurn = continuingPartySinceTurn(prior.get(id), turn);
      observations.push({
        _id: id,
        countryId,
        stateId,
        partyId,
        sinceTurn,
        lastObservedTurn: turn,
        responsibility,
        approval,
      });
      drains.set(
        id,
        accountabilityDrain(
          approval,
          responsibility,
          turn - sinceTurn,
          nationalGoverningParties?.has(partyId)
        )
      );
    }
  };
  const countries = new Set([
    ...officials.flatMap((o) => (o.countryId ? [o.countryId] : [])),
    ...formations.map((g) => g.countryId),
  ]);
  for (const countryId of countries) {
    const config = getCountryConfig(countryId, game?.preset);
    const formation = formations.find((g) => g.countryId === countryId);
    const countryOfficials = officialsByCountry.get(countryId) ?? [];
    const president = countryOfficials.find(
      (o) => o.officeType === "president" && (o.characterId || o.nppId)
    );
    const parliamentary =
      (types.get(countryId) ?? config.governmentType) !== "presidential" ||
      config.electionSystems.headOfGovernment === "parliamentary";
    const executiveParty = parliamentary
      ? formation?.pmCharacterId
        ? characterParty.get(String(formation.pmCharacterId))
        : nppParty.get(String(formation?.pmNppId))
      : ((president?.characterId
          ? characterParty.get(String(president.characterId))
          : nppParty.get(String(president?.nppId))) ?? president?.party);
    if (formation) {
      const fields: { governingPartyId?: string; formationType?: null } = {};
      if (executiveParty && formation.governingPartyId !== executiveParty)
        fields.governingPartyId = executiveParty;
      if (!parliamentary && formation.formationType != null) fields.formationType = null;
      if (Object.keys(fields).length) attributionRepairs.push({ countryId, fields });
    }
    const executiveIdentity = parliamentary
      ? formation?.pmCharacterId
        ? `character:${formation.pmCharacterId}`
        : formation?.pmNppId
          ? `npp:${formation.pmNppId}`
          : undefined
      : president?.characterId
        ? `character:${president.characterId}`
        : president?.nppId
          ? `npp:${president.nppId}`
          : undefined;
    const lower = countryOfficials.filter(
      (o) =>
        o.officeType === getLowerChamberOfficeType(countryId, game?.preset) &&
        (o.characterId || o.nppId)
    );
    const seats: Record<string, number> = {};
    for (const o of lower)
      if (o.party && o.party !== "independent")
        seats[o.party] = (seats[o.party] ?? 0) + (o.seatsHeld ?? 1);
    const legislativeChambers = [
      { seatsByParty: seats, chamberSize: config.legislature.lowerChamber.seats },
    ];
    const upperOffice = getUpperChamberOfficeType(countryId, game?.preset);
    if (upperOffice && config.legislature.upperChamber) {
      const upperSeats: Record<string, number> = {};
      for (const official of countryOfficials) {
        if (
          official.officeType === upperOffice &&
          (official.characterId || official.nppId) &&
          official.party &&
          official.party !== "independent"
        )
          upperSeats[official.party] =
            (upperSeats[official.party] ?? 0) + (official.seatsHeld ?? 1);
      }
      legislativeChambers.push({
        seatsByParty: upperSeats,
        chamberSize: config.legislature.upperChamber.seats,
      });
    }
    const coalition = coalitions.find(
      (c) => c.countryId === countryId && c.sequentialId === formation?.coalitionId
    );
    const coalitionParties = parliamentary
      ? (formation?.coalitionPartyIds ??
        coalition?.members.map((m) => String(m.partySequentialId)) ??
        [])
      : [];
    const executiveKey = responsibilityKey(executiveParty, executiveIdentity);
    const nationalGoverningParties = new Set(coalitionParties);
    if (executiveParty && executiveParty !== "independent")
      nationalGoverningParties.add(executiveParty);
    const approval = approvalByCountry.get(countryId) ?? 50;
    if (executives && nationalGoverningParties.size > 0) {
      executives.set(countryId, { parties: nationalGoverningParties, approval });
    }
    observe(
      countryId,
      null,
      responsibilityShares({
        executiveParty: executiveKey,
        coalitionParties,
        seatsByParty: seats,
        chamberSize: config.legislature.lowerChamber.seats,
        legislativeChambers,
      }),
      approval,
      nationalGoverningParties
    );
  }
  for (const a of regionalApprovals) {
    const stateId = a.stateId ?? a._id;
    const regional = (officialsByState.get(`${a.countryId}:${stateId}`) ?? []).filter(
      (o) => o.characterId || o.nppId
    );
    const executive = regional.find((o) =>
      ["governor", "ministerPresident", "firstSecretary"].includes(o.officeType)
    );
    const seats: Record<string, number> = {};
    for (const o of regional)
      if (
        o.party &&
        o.party !== "independent" &&
        [
          "stateSenate",
          "regionalCouncil",
          "landtag",
          "peoplesCongress",
          "stateAssembly",
          "provincialLegislature",
        ].includes(o.officeType)
      )
        seats[o.party] = (seats[o.party] ?? 0) + (o.seatsHeld ?? 1);
    observe(
      a.countryId,
      stateId,
      responsibilityShares({
        executiveParty: responsibilityKey(
          executive?.party,
          executive?.characterId
            ? `character:${executive.characterId}`
            : executive?.nppId
              ? `npp:${executive.nppId}`
              : undefined
        ),
        seatsByParty: seats,
        chamberSize:
          subNationalChamberSeats(
            a.countryId,
            {
              _id: stateId,
              stateSenateSeats: stateByCountryAndId.get(`${a.countryId}:${stateId}`)
                ?.stateSenateSeats,
            },
            game?.preset
          ) || Object.values(seats).reduce((sum, value) => sum + value, 0),
      }),
      a.approvalRating
    );
  }
  const changedObservations = observations.filter((doc) => {
    const old = prior.get(doc._id);
    return (
      !old || Object.entries(doc).some(([key, value]) => old[key as keyof typeof old] !== value)
    );
  });
  if (changedObservations.length) {
    const writeObservations = () =>
      governmentAccountabilityCollection(db).bulkWrite(
        changedObservations.map((doc) => ({
          updateOne: { filter: { _id: doc._id }, update: { $set: doc }, upsert: true },
        })),
        { ordered: false }
      );
    if (sharedRows)
      deferAfterTurn("actionRefresh:governmentAccountability", async () => {
        await writeObservations();
      });
    else await writeObservations();
  }
  if (attributionRepairs.length) {
    const writeRepairs = () =>
      governmentFormationsCollection(db).bulkWrite(
        attributionRepairs.map(({ countryId, fields }) => ({
          updateOne: {
            filter: { _id: countryId, status: "formed" },
            update: { $set: fields },
          },
        }))
      );
    if (sharedRows)
      deferAfterTurn("actionRefresh:attributionRepairs", async () => {
        await writeRepairs();
      });
    else await writeRepairs();
  }
  return drains;
}

/** National and regional consequences overlap; apply only the greater cost. */
export function memberAccountabilityDrain(
  drains: Map<string, number>,
  countryId: string,
  stateId: string | undefined,
  partyId: string | null | undefined,
  actorIdentity?: string
): number {
  const key =
    partyId === "independent" || !partyId ? (actorIdentity ? `@${actorIdentity}` : null) : partyId;
  if (!key) return 0;
  return Math.max(
    drains.get(`${countryId}:national:${key}`) ?? 0,
    stateId ? (drains.get(`${countryId}:${stateId}:${key}`) ?? 0) : 0
  );
}
