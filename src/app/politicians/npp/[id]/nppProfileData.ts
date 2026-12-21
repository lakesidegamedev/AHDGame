import { ObjectId } from "mongodb";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/mongodb";
import { parseNppId, buildCharacterHref, buildNppHref } from "@/lib/utils/profileUrls";
import { partyUrl } from "@/lib/urls";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { CountryId } from "@/lib/constants/countriesCore";
import { ceoLevel } from "@/lib/corporations/rules/nppCeoCareer";
import {
  DEFAULT_CEO_ALIGNMENT,
  effectiveSubsidiaryGovernanceGrade,
  type CeoCompensationTier,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { corporationLane } from "@/lib/corporations/caretakerCeo";
import { loadPublicFinancialDisclosures } from "@/lib/character/financialDisclosures";
import { buildActiveVisibleNppEndorsementFilter } from "@/lib/nppEndorsements";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { STARTING_YEAR } from "@/lib/constants/calendar";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { nppEndorsementsCollection } from "@/lib/db/repositories/nppEndorsements";
import { charactersCollection } from "@/lib/db/repositories/characters";
import type { TurnDateContext } from "./nppProfileUtils";

export interface NppActiveRace {
  electionId: string;
  label: string;
  regionLabel: string;
  cycle: number;
  status: string;
  electionType: string;
}

export interface NppActiveEndorsement {
  id: string;
  candidateName: string;
  candidateHref: string;
  electionId: string;
  electionLabel: string;
  source: "organic" | "arranged";
}

export interface ResolvedMemoryActor {
  name: string;
  href: string;
}

export async function getNPPData(id: string) {
  const parsed = parseNppId(id);
  if (!parsed) return null;

  const db = await getDb();

  let npp: NPP | null = null;
  if (parsed.type === "sequential") {
    npp = await nppsCollection(db).findOne({ sequentialId: parsed.value });
  } else {
    if (!ObjectId.isValid(parsed.value)) return null;
    npp = await nppsCollection(db).findOne({ _id: new ObjectId(parsed.value) });
    if (npp?.sequentialId) {
      redirect(`/politicians/npp/${npp.sequentialId}`);
    }
  }

  if (!npp) return null;

  const nppCountry = (npp.countryId ?? "US") as CountryId;
  const partySeqId =
    npp.party && npp.party !== "independent" ? Number.parseInt(npp.party, 10) : Number.NaN;

  const [homeState, party, ledCorp, disclosures, gameStateDoc, activeCandidacies, endorsementDocs] =
    await Promise.all([
      statesCollection(db).findOne({ _id: npp.homeState, countryId: npp.countryId }),
      !Number.isNaN(partySeqId)
        ? politicalPartiesCollection(db).findOne({
            sequentialId: partySeqId,
            countryId: nppCountry,
          })
        : Promise.resolve(null as PoliticalParty | null),
      corporationsCollection(db).findOne(
        { ceoType: "npp", ceoId: npp._id, ceoVacant: { $ne: true } },
        {
          projection: {
            name: 1,
            sequentialId: 1,
            type: 1,
            ceoHistory: 1,
            ceoPay: 1,
            ceoSalary: 1,
            operatorPolicy: 1,
            governanceRating: 1,
            managementOverheadPp: 1,
            boardOfDirectors: 1,
            boardReputation: 1,
            boardScandals: 1,
          },
        }
      ),
      loadPublicFinancialDisclosures(db, {
        subjectKind: "npp",
        subjectId: npp._id,
        countryId: nppCountry,
      }),
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            currentYear: 1,
            startingYear: 1,
            preIterationTurns: 1,
            preIteration: 1,
          },
        }
      ),
      electionCandidatesCollection(db)
        .find({ characterId: npp._id, status: "active" })
        .project<{ _id: ObjectId; electionId: ObjectId }>({ _id: 1, electionId: 1 })
        .toArray(),
      nppEndorsementsCollection(db)
        .find(buildActiveVisibleNppEndorsementFilter({ nppId: npp._id }))
        .sort({ createdAt: -1 })
        .limit(8)
        .toArray(),
    ]);

  const electionIds = [
    ...new Set([
      ...activeCandidacies.map((c) => c.electionId.toString()),
      ...endorsementDocs.map((e) => e.electionId.toString()),
    ]),
  ].map((eid) => new ObjectId(eid));

  const endorsementCandidateCharIds = endorsementDocs
    .filter((e) => !e.candidateIsNPP)
    .map((e) => e.candidateId);
  const endorsementCandidateNppIds = endorsementDocs
    .filter((e) => e.candidateIsNPP)
    .map((e) => e.candidateId);

  const memoryCharIds: ObjectId[] = [];
  const memoryNppIds: ObjectId[] = [];
  const memoryPartySeqIds: number[] = [];
  for (const event of npp.politicalMemory ?? []) {
    if (event.actorKind === "character" && ObjectId.isValid(event.actorId)) {
      memoryCharIds.push(new ObjectId(event.actorId));
    } else if (event.actorKind === "npp" && ObjectId.isValid(event.actorId)) {
      memoryNppIds.push(new ObjectId(event.actorId));
    } else if (event.actorKind === "party") {
      const num = Number.parseInt(event.actorId, 10);
      if (!Number.isNaN(num)) memoryPartySeqIds.push(num);
    }
  }

  const allCharIds = [...endorsementCandidateCharIds, ...memoryCharIds];
  const allNppIds = [...endorsementCandidateNppIds, ...memoryNppIds];

  const [electionDocs, linkedChars, linkedNpps, linkedParties] = await Promise.all([
    electionIds.length > 0
      ? electionsCollection(db)
          .find({ _id: { $in: electionIds } })
          .project<{
            _id: ObjectId;
            electionType: string;
            state: string;
            senateClass?: number;
            cycle: number;
            status: string;
            countryId: CountryId;
          }>({
            _id: 1,
            electionType: 1,
            state: 1,
            senateClass: 1,
            cycle: 1,
            status: 1,
            countryId: 1,
          })
          .toArray()
      : Promise.resolve([]),
    allCharIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: allCharIds } })
          .project<{ _id: ObjectId; sequentialId?: number; name: string }>({
            _id: 1,
            sequentialId: 1,
            name: 1,
          })
          .toArray()
      : Promise.resolve([]),
    allNppIds.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: allNppIds } })
          .project<{ _id: ObjectId; sequentialId?: number; name: string }>({
            _id: 1,
            sequentialId: 1,
            name: 1,
          })
          .toArray()
      : Promise.resolve([]),
    memoryPartySeqIds.length > 0
      ? politicalPartiesCollection(db)
          .find({ sequentialId: { $in: memoryPartySeqIds }, countryId: nppCountry })
          .project<{ sequentialId: number; name: string; countryId: CountryId }>({
            sequentialId: 1,
            name: 1,
            countryId: 1,
          })
          .toArray()
      : Promise.resolve([]),
  ]);

  const electionMap = new Map(electionDocs.map((e) => [e._id.toString(), e]));
  const charMap = new Map(linkedChars.map((c) => [c._id.toString(), c]));
  const nppMap = new Map(linkedNpps.map((n) => [n._id.toString(), n]));

  const activeRaces: NppActiveRace[] = activeCandidacies
    .map((c) => {
      const el = electionMap.get(c.electionId.toString());
      if (!el) return null;
      const baseLabel = formatElectionTypeLabel(el.electionType, el.countryId);
      const classSuffix =
        el.electionType === "senate" && el.senateClass ? ` (Class ${el.senateClass})` : "";
      return {
        electionId: el._id.toString(),
        label: `${baseLabel}${classSuffix}`,
        regionLabel: displayCanadianRegionCode(el.state),
        cycle: el.cycle,
        status: el.status,
        electionType: el.electionType,
      };
    })
    .filter((item): item is NppActiveRace => item !== null);

  const activeEndorsements: NppActiveEndorsement[] = endorsementDocs
    .map((e) => {
      const el = electionMap.get(e.electionId.toString());
      if (!el) return null;
      const charMatch = !e.candidateIsNPP ? charMap.get(e.candidateId.toString()) : undefined;
      const nppMatch = e.candidateIsNPP ? nppMap.get(e.candidateId.toString()) : undefined;
      const candidateHref = e.candidateIsNPP
        ? buildNppHref(nppMatch ?? { _id: e.candidateId })
        : buildCharacterHref(charMatch ?? { _id: e.candidateId });
      const baseLabel = formatElectionTypeLabel(el.electionType, el.countryId);
      const classSuffix =
        el.electionType === "senate" && el.senateClass ? ` (Class ${el.senateClass})` : "";
      return {
        id: e._id.toString(),
        candidateName: e.candidateName,
        candidateHref,
        electionId: el._id.toString(),
        electionLabel: `${displayCanadianRegionCode(el.state)} ${baseLabel}${classSuffix}`,
        source: e.source ?? "arranged",
      };
    })
    .filter((item): item is NppActiveEndorsement => item !== null);

  const memoryActors: Record<string, ResolvedMemoryActor> = {};
  for (const c of linkedChars) {
    memoryActors[`character:${c._id.toString()}`] = {
      name: c.name,
      href: buildCharacterHref(c),
    };
  }
  for (const n of linkedNpps) {
    memoryActors[`npp:${n._id.toString()}`] = {
      name: n.name,
      href: buildNppHref(n),
    };
  }
  for (const p of linkedParties) {
    memoryActors[`party:${p.sequentialId}`] = {
      name: p.name,
      href: partyUrl(p.countryId, p.sequentialId),
    };
  }

  let ledCorporation: {
    name: string;
    sequentialId?: number;
    type?: string;
    lane?: string;
    tenureStartTurn?: number;
    ceoSalary?: number;
    ceoLevel?: number;
    alignment?: number;
    compensationTier?: CeoCompensationTier;
    governanceGrade?: string;
    managementOverheadPp?: number;
  } | null = null;
  if (ledCorp) {
    const openTenure = (ledCorp.ceoHistory ?? []).find(
      (t) =>
        t.ceoType === "npp" && t.holderId?.toString() === npp._id.toString() && t.endTurn == null
    );
    const lane = corporationLane(ledCorp);
    const laneRec = lane ? npp.ceoTrackRecord?.[lane] : undefined;
    const boardSeats = ledCorp.boardOfDirectors ?? [];
    ledCorporation = {
      name: ledCorp.name,
      sequentialId: ledCorp.sequentialId,
      type: ledCorp.type,
      lane: lane ?? undefined,
      tenureStartTurn: openTenure?.startTurn,
      ceoSalary: ledCorp.ceoSalary,
      ceoLevel: ledCorp.ceoPay?.level ?? ceoLevel(laneRec),
      alignment: ledCorp.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT,
      compensationTier: ledCorp.operatorPolicy?.compensationTier ?? "market",
      governanceGrade: effectiveSubsidiaryGovernanceGrade({
        storedRating: ledCorp.governanceRating,
        boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
        boardSeatTotal: boardSeats.length,
        boardReputation: ledCorp.boardReputation,
        boardScandals: ledCorp.boardScandals,
        kpisMet: laneRec?.kpisMet,
        kpisMissed: laneRec?.kpisMissed,
      }),
      managementOverheadPp: ledCorp.managementOverheadPp ?? 0,
    };
  }

  const currentTurn = gameStateDoc?.currentTurn ?? disclosures.currentTurn ?? 0;
  const dateCtx: TurnDateContext = {
    currentTurn: currentTurn > 0 ? currentTurn : null,
    startingYear: gameStateDoc?.startingYear ?? STARTING_YEAR,
    clock: {
      preIterationActive: gameStateDoc?.preIteration?.active,
      preIterationTurns: gameStateDoc?.preIterationTurns,
    },
  };

  return {
    npp,
    homeState,
    party,
    ledCorporation,
    disclosures,
    currentTurn,
    currentYear: gameStateDoc?.currentYear ?? null,
    dateCtx,
    activeRaces,
    activeEndorsements,
    memoryActors,
    db,
  };
}
