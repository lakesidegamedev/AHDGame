import type { Db, ObjectId, UpdateFilter } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { withSessionDb } from "@/lib/db/sessionDb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Election } from "@/lib/db/types/election";
import {
  automaticPresidentialDebateResponse,
  PRESIDENTIAL_POLICY_DEBATE_PHASES,
  presidentialDebateFavorability,
  presidentialPolicyDebateWindow,
  type PresidentialDebateResponse,
  type PresidentialPolicyDebatePhase,
} from "./rules/presidentialPolicyDebates";

const countryId = COUNTRY_CONFIGS.US.id;
const activeRace = { countryId, electionType: "president", status: "active" } as const;
const neutral = { economic: 0, social: 0 };

function coveringPhase(election: Election, turn: number): PresidentialPolicyDebatePhase {
  return turn < (election.primaryEndTurn ?? 0) ? "primary" : "general";
}

function awaitsNomination(election: Election, phase: PresidentialPolicyDebatePhase): boolean {
  return phase === "general" && election.usDualNominationPending === true;
}

export async function getPresidentialPolicyDebates(db: Db, characterId: ObjectId) {
  const [election, state] = await Promise.all([
    electionsCollection(db).findOne(activeRace, { sort: { startTurn: -1 } }),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
  ]);
  if (!election || !state) return [];
  const candidate = await electionCandidatesCollection(db).findOne({
    electionId: election._id,
    characterId,
    isNPP: { $ne: true },
  });
  if (!candidate) return [];
  const id = candidate._id.toHexString();
  return PRESIDENTIAL_POLICY_DEBATE_PHASES.flatMap((phase) => {
    const window = presidentialPolicyDebateWindow(election, phase);
    if (!window) return [];
    const stored = election.presidentialPolicyDebates?.[phase];
    const delta = stored?.results?.[id];
    if (candidate.status !== "active" && delta === undefined) return [];
    return [
      {
        electionId: election._id.toHexString(),
        phase,
        ...window,
        currentTurn: state.currentTurn,
        response: stored?.responses?.[id] ?? null,
        delta: delta ?? null,
        canSubmit:
          candidate.status === "active" &&
          !awaitsNomination(election, phase) &&
          state.currentTurn >= window.opensTurn &&
          state.currentTurn < window.closesTurn &&
          stored?.resolvedTurn === undefined,
      },
    ];
  });
}

export async function submitPresidentialPolicyDebate(
  db: Db,
  electionId: ObjectId,
  characterId: ObjectId,
  phase: PresidentialPolicyDebatePhase,
  response: PresidentialDebateResponse
) {
  return withSessionDb(db, async (db) => {
    const election = await electionsCollection(db).findOne({ ...activeRace, _id: electionId });
    const state = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, isProcessing: 1 } }
    );
    const window = election && presidentialPolicyDebateWindow(election, phase);
    if (
      !state ||
      state.isProcessing ||
      !election ||
      awaitsNomination(election, phase) ||
      !window ||
      state.currentTurn < window.opensTurn ||
      state.currentTurn >= window.closesTurn
    ) {
      return false;
    }
    const candidate = await electionCandidatesCollection(db).findOne({
      electionId,
      characterId,
      status: "active",
      isNPP: { $ne: true },
    });
    if (!candidate) return false;
    const path = `presidentialPolicyDebates.${phase}`;
    const written = await electionsCollection(db).updateOne(
      {
        _id: electionId,
        status: "active",
        [`${path}.resolvedTurn`]: { $exists: false },
      },
      { $set: { [`${path}.responses.${candidate._id.toHexString()}`]: response } }
    );
    return written.matchedCount === 1;
  });
}

async function loadNationalAudience(db: Db) {
  const [states, leans] = await Promise.all([
    statesCollection(db)
      .find({ countryId }, { projection: { population: 1 } })
      .toArray(),
    stateDemographicsCollection(db)
      .find({ countryId }, { projection: { cachedEconomicLean: 1, cachedSocialLean: 1 } })
      .toArray(),
  ]);
  const byState = new Map(leans.map((row) => [row._id, row]));
  let population = 0;
  let economic = 0;
  let social = 0;
  for (const state of states) {
    const lean = byState.get(state._id);
    if (
      !lean ||
      !(state.population > 0) ||
      !Number.isFinite(lean.cachedEconomicLean) ||
      !Number.isFinite(lean.cachedSocialLean)
    )
      continue;
    population += state.population;
    economic += lean.cachedEconomicLean! * state.population;
    social += lean.cachedSocialLean! * state.population;
  }
  return population > 0
    ? { economic: economic / population, social: social / population }
    : neutral;
}

export async function resolvePresidentialPolicyDebate(db: Db, turn: number, now: Date) {
  const open = await electionsCollection(db).findOne(activeRace, { sort: { startTurn: -1 } });
  if (!open) return;
  const phase = coveringPhase(open, turn);
  const window = presidentialPolicyDebateWindow(open, phase);
  if (
    !window ||
    awaitsNomination(open, phase) ||
    turn !== window.closesTurn ||
    open.presidentialPolicyDebates?.[phase]?.resolvedTurn !== undefined
  )
    return;

  return withSessionDb(db, async (db) => {
    const election = await electionsCollection(db).findOne({ ...activeRace, _id: open._id });
    const path = `presidentialPolicyDebates.${phase}`;
    if (
      !election ||
      awaitsNomination(election, phase) ||
      election.presidentialPolicyDebates?.[phase]?.resolvedTurn !== undefined ||
      presidentialPolicyDebateWindow(election, phase)?.closesTurn !== turn
    )
      return;
    const candidates = await electionCandidatesCollection(db)
      .find(
        { electionId: election._id, status: "active" },
        {
          projection: { _id: 1, characterId: 1, nppId: 1, isNPP: 1, party: 1 },
        }
      )
      .toArray();
    const charIds = candidates.flatMap((row) =>
      !row.isNPP && row.characterId ? [row.characterId] : []
    );
    const nppIds = candidates.flatMap((row) => (row.isNPP && row.nppId ? [row.nppId] : []));
    const [players, npcs, parties, nationalAudience] = await Promise.all([
      charactersCollection(db)
        .find({ _id: { $in: charIds } }, { projection: { policies: 1, stats: 1, favorability: 1 } })
        .toArray(),
      nppsCollection(db)
        .find({ _id: { $in: nppIds } }, { projection: { policies: 1, favorability: 1 } })
        .toArray(),
      phase === "primary"
        ? politicalPartiesCollection(db)
            .find(
              { countryId },
              { projection: { sequentialId: 1, economicPosition: 1, socialPosition: 1 } }
            )
            .toArray()
        : [],
      loadNationalAudience(db),
    ]);
    const playersById = new Map(players.map((row) => [row._id.toHexString(), row]));
    const npcsById = new Map(npcs.map((row) => [row._id.toHexString(), row]));
    const byParty = new Map(parties.map((row) => [String(row.sequentialId), row]));
    const results: Record<string, number> = {};
    const playerOps = [];
    const nppOps = [];
    for (const candidate of candidates) {
      const id = candidate._id.toHexString();
      const player =
        !candidate.isNPP && candidate.characterId
          ? playersById.get(candidate.characterId.toHexString())
          : undefined;
      const npc =
        candidate.isNPP && candidate.nppId
          ? npcsById.get(candidate.nppId.toHexString())
          : undefined;
      const participant = player ?? npc;
      if (!participant) continue;
      const platform = participant.policies ?? neutral;
      const response =
        election.presidentialPolicyDebates?.[phase]?.responses?.[id] ??
        (npc ? automaticPresidentialDebateResponse(platform) : undefined);
      if (!response) continue;
      const party = byParty.get(candidate.party);
      const audience = party
        ? {
            economic: (nationalAudience.economic + 2 * party.economicPosition) / 3,
            social: (nationalAudience.social + 2 * party.socialPosition) / 3,
          }
        : nationalAudience;
      const shift = presidentialDebateFavorability({
        platform,
        audience,
        response,
        debateStat: player?.stats?.debate,
      });
      const favorability = participant.favorability ?? 50;
      const next = Math.max(0, Math.min(100, favorability + shift));
      results[id] = next - favorability;
      if (next !== favorability) {
        const operation = {
          updateOne: {
            filter: { _id: participant._id },
            update: { $set: { favorability: next, updatedAt: now } },
          },
        };
        if (player) playerOps.push(operation);
        else nppOps.push(operation);
      }
    }
    const update: UpdateFilter<Election> = {
      $set: { [`${path}.resolvedTurn`]: turn, [`${path}.results`]: results },
    };
    const receipt = await electionsCollection(db).updateOne(
      {
        _id: election._id,
        status: "active",
        [`${path}.resolvedTurn`]: { $exists: false },
      },
      update
    );
    if (!receipt.matchedCount) return;
    if (playerOps.length) await charactersCollection(db).bulkWrite(playerOps);
    if (nppOps.length) await nppsCollection(db).bulkWrite(nppOps);
  });
}
