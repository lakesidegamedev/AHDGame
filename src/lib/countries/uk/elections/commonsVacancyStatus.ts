/**
 * Read model for the UK Commons vacancy/recall status surface.
 *
 * Loads the player-reachable slice in a fixed order: live vacancies, active
 * recall petitions, `special_commons` races covering vacancy states, their
 * candidates, and the viewer's held Commons seat. Plain JSON-safe data out so
 * the GET route and tests consume it without touching BSON.
 */

import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  getUkCommonsVacanciesCollection,
  getUkRecallPetitionsCollection,
} from "@/lib/countries/uk/db/ukByElection";
import { RECALL_SIGNATURES_REQUIRED } from "@/lib/countries/uk/elections/commonsRecallRules";
import {
  SPECIAL_COMMONS_ELECTION_TYPE,
  commonsByElectionGate,
  type CommonsByElectionGate,
} from "@/lib/elections/resolution/commonsByElections";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

export interface CommonsVacancyDto {
  id: string;
  state: string;
  constituency: string | null;
  seats: number;
  reason: string;
  status: string;
  vacatedTurn: number;
  electionId: string | null;
  scheduledTurn: number | null;
  priorCharacterName: string | null;
  priorParty: string | null;
  /** Watcher decision for an open vacancy (null once a race claims it). */
  byElection: CommonsByElectionGate | null;
}

export interface RecallPetitionDto {
  id: string;
  officialId: string;
  state: string;
  targetCharacterName: string;
  targetParty: string | null;
  status: string;
  trigger: string;
  signatures: number;
  signaturesRequired: number;
  openedTurn: number | null;
  checkStartTurn: number | null;
  checkEndTurn: number | null;
  turnsRemaining: number | null;
  removeDeclarations: number;
  retainDeclarations: number;
  outcome: string | null;
  vacancyId: string | null;
}

export interface CommonsElectionDto {
  id: string;
  /** Public race key the election page is addressed by, when the race has one. */
  seatId: string | null;
  state: string;
  status: string;
  /** Last turn a candidate can enter. */
  primaryEndTurn: number | null;
  endTurn: number | null;
  totalSeats: number | null;
  carve: number | null;
  vacancyIds: string[];
  candidates: Array<{
    id: string;
    characterName: string;
    party: string;
    status: string;
  }>;
}

export interface CommonsVacancyStatus {
  currentTurn: number;
  vacancies: CommonsVacancyDto[];
  petitions: RecallPetitionDto[];
  elections: CommonsElectionDto[];
  viewer: { officialId: string | null; state: string | null };
}

export async function loadCommonsVacancyStatus(
  db: Db,
  options?: { state?: string; viewer?: Character | null }
): Promise<CommonsVacancyStatus> {
  const currentTurn = await getCurrentTurn(db);
  const stateFilter =
    typeof options?.state === "string" && options.state.length > 0 ? { state: options.state } : {};

  const vacancies = await getUkCommonsVacanciesCollection(db)
    .find({ countryId: "UK", status: { $in: ["open", "scheduled"] }, ...stateFilter })
    .toArray();
  const petitions = await getUkRecallPetitionsCollection(db)
    .find({ countryId: "UK", status: { $in: ["watch", "open", "check"] }, ...stateFilter })
    .toArray();

  const states = [...new Set([...vacancies.map((v) => v.state), ...petitions.map((p) => p.state)])];
  const elections =
    states.length > 0
      ? await electionsCollection(db)
          .find({
            countryId: "UK",
            electionType: SPECIAL_COMMONS_ELECTION_TYPE,
            state: { $in: states },
          })
          .toArray()
      : [];
  // Live general races decide whether an open vacancy waits for the general
  // or gets its own by-election (same gate the watcher spawns on).
  const openStates = [...new Set(vacancies.filter((v) => v.status === "open").map((v) => v.state))];
  const liveGenerals =
    openStates.length > 0
      ? await electionsCollection(db)
          .find(
            {
              countryId: "UK",
              electionType: { $in: ["commons", "snap_commons"] },
              state: { $in: openStates },
              status: { $in: ["active", "upcoming"] },
            },
            { projection: { _id: 1, state: 1, electionType: 1, endTurn: 1 } }
          )
          .toArray()
      : [];
  const gateByState = new Map<string, CommonsByElectionGate>();
  for (const state of openStates) {
    const specials = elections.filter((e) => e.state === state);
    const isLive = (e: Election) => e.status === "active" || e.status === "upcoming";
    const finishedEnds = specials
      .filter((e) => !isLive(e) && typeof e.endTurn === "number")
      .map((e) => e.endTurn as number);
    gateByState.set(
      state,
      commonsByElectionGate({
        liveRaces: [...specials.filter(isLive), ...liveGenerals.filter((e) => e.state === state)],
        lastSpecialEndTurn: finishedEnds.length > 0 ? Math.max(...finishedEnds) : undefined,
        currentTurn,
      })
    );
  }

  const electionIds = elections.map((e) => e._id);
  const candidates =
    electionIds.length > 0
      ? await electionCandidatesCollection(db)
          .find({ electionId: { $in: electionIds } })
          .toArray()
      : [];
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of candidates) {
    const key = c.electionId.toString();
    const list = candidatesByElection.get(key) ?? [];
    list.push(c);
    candidatesByElection.set(key, list);
  }

  let viewer: CommonsVacancyStatus["viewer"] = { officialId: null, state: null };
  if (options?.viewer) {
    const held = await electedOfficialsCollection(db).findOne({
      officeType: "commons",
      countryId: "UK",
      characterId: options.viewer._id,
    });
    if (held) {
      viewer = {
        officialId: held._id.toString(),
        state: typeof held.state === "string" ? held.state : null,
      };
    }
  }

  return {
    currentTurn,
    vacancies: vacancies.map((v) => ({
      id: v._id.toString(),
      state: v.state,
      constituency: v.constituency ?? null,
      seats: v.seats,
      reason: v.reason,
      status: v.status,
      vacatedTurn: v.vacatedTurn,
      electionId: v.electionId ? (v.electionId as ObjectId).toString() : null,
      scheduledTurn: v.scheduledTurn ?? null,
      priorCharacterName: v.priorCharacterName ?? null,
      priorParty: v.priorParty ?? null,
      byElection: v.status === "open" ? (gateByState.get(v.state) ?? null) : null,
    })),
    petitions: petitions.map((p) => ({
      id: p._id.toString(),
      officialId: (p.officialId as ObjectId).toString(),
      state: p.state,
      targetCharacterName: p.targetCharacterName,
      targetParty: p.targetParty ?? null,
      status: p.status,
      trigger: p.trigger,
      signatures: p.signatures.length,
      signaturesRequired: RECALL_SIGNATURES_REQUIRED,
      openedTurn: p.openedTurn ?? null,
      checkStartTurn: p.checkStartTurn ?? null,
      checkEndTurn: p.checkEndTurn ?? null,
      turnsRemaining:
        p.status === "check" && typeof p.checkEndTurn === "number"
          ? Math.max(0, p.checkEndTurn - currentTurn)
          : null,
      removeDeclarations: p.declarations.filter((d) => d.side === "remove").length,
      retainDeclarations: p.declarations.filter((d) => d.side === "retain").length,
      outcome: p.outcome ?? null,
      vacancyId: p.vacancyId ? (p.vacancyId as ObjectId).toString() : null,
    })),
    elections: elections.map((e) => ({
      id: e._id.toString(),
      seatId: e.seatId ?? null,
      state: e.state,
      status: e.status,
      primaryEndTurn: e.primaryEndTurn ?? null,
      endTurn: e.endTurn ?? null,
      totalSeats: e.totalSeats ?? null,
      carve: e.byElectionCarve ?? null,
      vacancyIds: (e.byElectionVacancyIds ?? []).map((id) => (id as ObjectId).toString()),
      candidates: (candidatesByElection.get(e._id.toString()) ?? []).map((c) => ({
        id: c._id.toString(),
        characterName: c.characterName,
        party: c.party,
        status: c.status,
      })),
    })),
    viewer,
  };
}
