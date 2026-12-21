import type { Db, Filter, ObjectId } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statesCollection } from "@/lib/db/repositories/states";
import { computeElectionPhase } from "@/lib/elections/phases";
import { primaryCandidateColor } from "@/lib/campaignManager/rules/projection";
import {
  clampSupportScore,
  computeSignedMomentum,
  orderMomentumBars,
  type MomentumBarCandidate,
} from "@/lib/maps/momentumBars";
import { getGameTime } from "@/lib/time/gameTime";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { getPartyHex } from "@/lib/utils/politics";

export interface MomentumMapParty {
  id: string;
  name: string;
  abbr: string;
  color: string;
}

export interface MomentumMapTypeOption {
  type: string;
  label: string;
  isNational: boolean;
}

export interface MomentumMapRace {
  key: string;
  electionId: string;
  electionType: string;
  raceLabel: string;
  regionId: string;
  regionLabel: string;
  stage: "primary" | "general" | "upcoming";
  isPrimary: boolean;
  isNational: boolean;
  primaryPartyId: string | null;
  primaryPartyName: string | null;
  classNum: number | null;
  cycle: number;
  bars: MomentumBarCandidate[];
}

export interface MomentumMapResponse {
  countryId: CountryId;
  types: MomentumMapTypeOption[];
  parties: MomentumMapParty[];
  races: MomentumMapRace[];
}

function initialsOf(name: string): string {
  return name
    .split(" ")
    .filter((word) => word.length > 0)
    .map((word) => word[0])
    .join("")
    .slice(0, 4)
    .toUpperCase();
}

function toVoteShareMap(votes: Record<string, number> | undefined): Map<string, number> {
  const shares = new Map<string, number>();
  if (!votes) return shares;
  let total = 0;
  for (const v of Object.values(votes)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) total += v;
  }
  if (total <= 0) return shares;
  for (const [id, v] of Object.entries(votes)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      shares.set(id, (v / total) * 100);
    }
  }
  return shares;
}

export async function computeMomentumMap(
  db: Db,
  countryId: CountryId
): Promise<MomentumMapResponse> {
  const electionFilter: Filter<Election> =
    countryId === COUNTRY_CONFIGS.US.id
      ? {
          $or: [{ countryId: COUNTRY_CONFIGS.US.id }, { countryId: { $exists: false } }],
        }
      : { countryId };

  const elections = await electionsCollection(db)
    .find(
      { ...electionFilter, status: { $in: ["active", "upcoming"] } },
      {
        projection: {
          _id: 1,
          electionType: 1,
          state: 1,
          status: 1,
          senateClass: 1,
          chamberClass: 1,
          cycle: 1,
          startTime: 1,
          primaryEndTime: 1,
          endTime: 1,
          startTurn: 1,
          primaryEndTurn: 1,
          endTurn: 1,
        },
      }
    )
    .sort({ state: 1, electionType: 1, senateClass: 1 })
    .toArray();

  if (elections.length === 0) {
    return { countryId, types: [], parties: [], races: [] };
  }

  const electionIds = elections.map((e) => e._id);
  const [candidates, parties, states, tallies, gameTime] = await Promise.all([
    electionCandidatesCollection(db)
      .find(
        { electionId: { $in: electionIds }, status: "active" },
        {
          projection: {
            _id: 1,
            electionId: 1,
            characterId: 1,
            characterName: 1,
            nppId: 1,
            isNPP: 1,
            party: 1,
            support: 1,
          },
        }
      )
      .toArray(),
    politicalPartiesCollection(db)
      .find({ countryId }, { projection: { sequentialId: 1, name: 1, abbreviation: 1, color: 1 } })
      .toArray(),
    statesCollection(db)
      .find({ countryId }, { projection: { _id: 1, name: 1 } })
      .toArray(),
    electionVoteTalliesCollection(db)
      .find(
        { electionId: { $in: electionIds } },
        { projection: { electionId: 1, totalVotes: 1, primaryVotes: 1 } }
      )
      .toArray(),
    getGameTime(),
  ]);

  const charIds: ObjectId[] = [];
  const seenCharIds = new Set<string>();
  const nppIds: ObjectId[] = [];
  const seenNppIds = new Set<string>();
  for (const cand of candidates) {
    if (!cand.isNPP && cand.characterId) {
      const hex = cand.characterId.toString();
      if (!seenCharIds.has(hex)) {
        seenCharIds.add(hex);
        charIds.push(cand.characterId);
      }
    } else if (cand.isNPP && cand.nppId) {
      const hex = cand.nppId.toString();
      if (!seenNppIds.has(hex)) {
        seenNppIds.add(hex);
        nppIds.push(cand.nppId);
      }
    }
  }

  const [characters, npps] = await Promise.all([
    charIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: charIds } }, { projection: { _id: 1, name: 1, party: 1 } })
          .toArray()
      : Promise.resolve([]),
    nppIds.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, name: 1, party: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  const charById = new Map(characters.map((c) => [c._id.toString(), c]));
  const nppById = new Map(npps.map((n) => [n._id.toString(), n]));
  const partyById = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const stateNameById = new Map(states.map((s) => [s._id, s.name]));
  const tallyByElectionId = new Map(tallies.map((t) => [t.electionId.toString(), t]));

  const candsByElectionId = new Map<string, typeof candidates>();
  for (const cand of candidates) {
    const eid = cand.electionId.toString();
    const list = candsByElectionId.get(eid) ?? [];
    list.push(cand);
    candsByElectionId.set(eid, list);
  }

  const races: MomentumMapRace[] = [];
  const typeMap = new Map<string, MomentumMapTypeOption>();
  const usedPartyMap = new Map<string, MomentumMapParty>();

  for (const election of elections) {
    const eid = election._id.toString();
    const rawCands = candsByElectionId.get(eid);
    if (!rawCands || rawCands.length === 0) continue;

    const phase = computeElectionPhase(
      election.startTime ?? null,
      election.primaryEndTime ?? null,
      election.endTime ?? null,
      election.status,
      gameTime,
      {
        startTurn: election.startTurn,
        primaryEndTurn: election.primaryEndTurn,
        endTurn: election.endTurn,
      }
    );
    if (phase.isEnded) continue;

    const stage: MomentumMapRace["stage"] = phase.isUpcoming
      ? "upcoming"
      : phase.inPrimary
        ? "primary"
        : "general";
    const isNational = election.state === countryId || election.electionType === "president";
    const regionLabel = isNational
      ? COUNTRY_CONFIGS[countryId].name
      : (stateNameById.get(election.state) ?? election.state);
    const baseTypeLabel = formatElectionTypeLabel(election.electionType, countryId);
    const classNum = election.senateClass ?? election.chamberClass ?? null;
    const raceLabel = isNational ? baseTypeLabel : `${regionLabel} ${baseTypeLabel}`;

    const tally = tallyByElectionId.get(eid);
    const shareMap = toVoteShareMap(stage === "primary" ? tally?.primaryVotes : tally?.totalVotes);

    const barCandidates: MomentumBarCandidate[] = rawCands.map((raw) => {
      const owner = raw.isNPP
        ? raw.nppId
          ? nppById.get(raw.nppId.toString())
          : undefined
        : raw.characterId
          ? charById.get(raw.characterId.toString())
          : undefined;
      const partyId = String(owner?.party ?? raw.party ?? "independent");
      const partyObj = partyById.get(partyId);
      const partyName = partyObj?.name ?? partyId;
      const partyAbbr = partyObj?.abbreviation || initialsOf(partyName);
      const color = getPartyHex(partyId, partyObj?.color);
      const support = clampSupportScore(raw.support);
      const momentum = computeSignedMomentum(support);
      const cid = raw._id.toString();

      if (!usedPartyMap.has(partyId)) {
        usedPartyMap.set(partyId, {
          id: partyId,
          name: partyName,
          abbr: partyAbbr,
          color,
        });
      }

      return {
        id: cid,
        name: owner?.name ?? raw.characterName,
        partyId,
        partyAbbr,
        color,
        support,
        momentum,
        sharePct: shareMap.get(cid),
      };
    });

    if (!typeMap.has(election.electionType)) {
      typeMap.set(election.electionType, {
        type: election.electionType,
        label: baseTypeLabel,
        isNational,
      });
    }

    if (stage === "primary") {
      const byParty = new Map<string, MomentumBarCandidate[]>();
      for (const bar of barCandidates) {
        const list = byParty.get(bar.partyId) ?? [];
        list.push(bar);
        byParty.set(bar.partyId, list);
      }
      for (const [partyId, group] of byParty) {
        const ordered = orderMomentumBars(group, { isPrimary: true }).map((cand, idx) => ({
          ...cand,
          color: primaryCandidateColor(cand.color, idx),
        }));
        const partyInfo = usedPartyMap.get(partyId);
        races.push({
          key: `${eid}:${partyId}`,
          electionId: eid,
          electionType: election.electionType,
          raceLabel: partyInfo ? `${raceLabel} (${partyInfo.abbr} Primary)` : raceLabel,
          regionId: election.state,
          regionLabel,
          stage: "primary",
          isPrimary: true,
          isNational,
          primaryPartyId: partyId,
          primaryPartyName: partyInfo?.name ?? partyId,
          classNum,
          cycle: election.cycle,
          bars: ordered,
        });
      }
    } else {
      races.push({
        key: eid,
        electionId: eid,
        electionType: election.electionType,
        raceLabel,
        regionId: election.state,
        regionLabel,
        stage,
        isPrimary: false,
        isNational,
        primaryPartyId: null,
        primaryPartyName: null,
        classNum,
        cycle: election.cycle,
        bars: orderMomentumBars(barCandidates, { isPrimary: false }),
      });
    }
  }

  return {
    countryId,
    types: [...typeMap.values()],
    parties: [...usedPartyMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    races,
  };
}
