import { badRequest, forbidden, notFound, unauthorized } from "@/lib/api/errors";
import {
  getNoConfidenceVotesCollection,
  getPMAppointmentVotesCollection,
  getGovernmentFormationsCollection,
} from "@/lib/db/collections/governmentFormation";
import { checkAppointmentEligibility, tallySeatsByParty } from "@/lib/turn/parliamentaryGovernment";
import { getParliamentaryCountryConfig } from "@/lib/government/parliamentaryCountry";
import {
  activeAppointmentVoteFilter,
  activeMemberPmVoteFilter,
} from "@/lib/government/appointmentVoteDedup";
import { pmMemberNominationSeat } from "@/lib/government/pmMemberNomination";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { ObjectId, type Db } from "mongodb";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type {
  EligibleSenateAppointeeView,
  NoConfidenceVoteView,
  PmAppointmentCandidateView,
  PmAppointmentVoteView,
  VacancyView,
} from "@/lib/government/dto/governmentView";
import { canAppointToSenateSeat, isFilledOfficial } from "@/lib/governors/senateVacancy";
import { US_SENATE_2020 } from "@/lib/constants/historicalSeatsTables";
import type { CountryId } from "@/lib/constants/countries";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";

export async function getPmAppointmentCandidates(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId
): Promise<{ candidates: PmAppointmentCandidateView[]; callerHasActiveVote: boolean }> {
  // Validates the country has a parliamentary config (throws otherwise).
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!govFormation) {
    throw badRequest("PM appointment is only available when government formation is pending");
  }
  if (govFormation.status !== "pending") {
    const activeVonc = await getNoConfidenceVotesCollection(db).findOne({
      countryId,
      status: "active",
    });
    if (!activeVonc) {
      throw badRequest(
        "PM appointment is only available when government formation is pending or a vote of no confidence is active"
      );
    }
  }

  const eligibility = await checkAppointmentEligibility(
    db,
    countryId,
    characterId,
    govFormation.majorityThreshold
  );
  // Seat counts per candidate party for the response display. Computed live from
  // electedOfficials — same source `checkAppointmentEligibility` uses internally —
  // rather than trusting `govFormation.seatsByParty`, which is a write-triggered
  // cache (only refreshed on specific turn-processor events: NC-vote resolution,
  // cycle rollover, PM appointment) and can drift arbitrarily far from the real
  // chamber between those events. Measured in the field: BR/NG summed to 0
  // against real totals of 513/360, DE showed 630 against a real 487.
  const seatsByParty = await tallySeatsByParty(db, countryId);
  const memberSeat = await pmMemberNominationSeat(
    db,
    countryId,
    characterId,
    offices.lowerOfficeType
  );
  if (!eligibility.eligible && !memberSeat) {
    throw forbidden("You are not eligible to nominate a PM candidate");
  }

  // PM votes only — head-of-state votes share the collection (office:
  // "headOfState") and have their own candidates query below.
  const existingVote = await getPMAppointmentVotesCollection(db).findOne(
    memberSeat
      ? activeMemberPmVoteFilter(countryId, characterId)
      : activeAppointmentVoteFilter(
          countryId,
          eligibility as Extract<typeof eligibility, { eligible: true }>,
          characterId,
          "primeMinister"
        )
  );

  const lowerChamberKey = offices.lowerOfficeType;
  const qualifyingPartyIdStrings = eligibility.eligible
    ? eligibility.qualifyingPartyIds.map(String)
    : [];
  const lowerChamberMPs = await electedOfficialsCollection(db)
    .find({
      countryId,
      officeType: lowerChamberKey,
      isNPP: { $ne: true },
      ...(memberSeat ? {} : { party: { $in: qualifyingPartyIdStrings } }),
    })
    .toArray();

  const charIds = lowerChamberMPs
    .map((mp) => mp.characterId)
    .filter((id): id is ObjectId => id != null);
  const characters = await charactersCollection<{
    _id: ObjectId;
    name: string;
    party?: string;
    userId?: ObjectId;
  }>(db)
    .find({ _id: { $in: charIds }, userId: { $exists: true } })
    .toArray();
  const charMap = new Map(characters.map((char) => [char._id.toString(), char]));

  const parties = await politicalPartiesCollection(db)
    .find({
      countryId,
      sequentialId: {
        $in: memberSeat
          ? lowerChamberMPs.map((mp) => Number(mp.party)).filter(Number.isSafeInteger)
          : eligibility.eligible
            ? eligibility.qualifyingPartyIds
            : [],
      },
    })
    .toArray();
  const partyNameMap = new Map(parties.map((party) => [party.sequentialId.toString(), party.name]));

  return {
    candidates: lowerChamberMPs
      .filter((mp) => mp.characterId && charMap.has(mp.characterId.toString()))
      .map((mp) => {
        const char = charMap.get(mp.characterId!.toString())!;
        const party = memberSeat ? (mp.party ?? null) : (mp.party ?? char.party ?? null);
        return {
          _id: char._id.toString(),
          name: char.name,
          party,
          partyName: partyNameMap.get(party ?? "") ?? null,
          seatsHeld: mp.seatsHeld ?? 1,
          seatsByParty: seatsByParty[party ?? ""] ?? 0,
        };
      }),
    callerHasActiveVote: existingVote != null,
  };
}

/**
 * Candidates for a legislature-appointed head of state (RU Chairman of the
 * Presidium — spec §2.3). Mirrors getPmAppointmentCandidates with the 4b
 * differences: gated on headOfStateSelection, requires the office VACANT,
 * and candidates may sit in EITHER chamber (joint sitting).
 */
export async function getHosAppointmentCandidates(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId
): Promise<{ candidates: PmAppointmentCandidateView[]; callerHasActiveVote: boolean }> {
  getParliamentaryCountryConfig(countryId);
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const config = offices.config;
  if (config.headOfStateSelection !== "legislatureAppointment") {
    throw badRequest("This country's head of state is not appointed by the legislature");
  }
  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!govFormation) {
    throw badRequest("Government formation record not found");
  }
  if (govFormation.hosCharacterId != null || govFormation.hosNppId != null) {
    throw badRequest(`The office of ${config.headOfStateTitle} is currently filled`);
  }

  const eligibility = await checkAppointmentEligibility(
    db,
    countryId,
    characterId,
    govFormation.majorityThreshold
  );
  if (!eligibility.eligible) {
    throw forbidden(`You are not eligible to nominate a ${config.headOfStateTitle} candidate`);
  }

  const existingVote = await getPMAppointmentVotesCollection(db).findOne(
    activeAppointmentVoteFilter(countryId, eligibility, characterId, "headOfState")
  );

  const qualifyingPartyIdStrings = eligibility.qualifyingPartyIds.map(String);
  // Joint-sitting deputies of qualifying parties, characters and NPPs alike.
  // The HoS office can go to either kind; the nomineeMode on each candidate
  // tells the appoint route which id field to read.
  const deputies = await electedOfficialsCollection(db)
    .find({
      countryId,
      officeType: { $in: offices.jointSittingOfficeTypes },
      party: { $in: qualifyingPartyIdStrings },
    })
    .toArray();

  // Seat counts per qualifying party for the response display, tallied live from
  // the joint-sitting `deputies` just fetched (both chambers when the country has
  // one) rather than the stale `governmentFormations.seatsByParty` cache — which
  // is only refreshed on specific turn-processor events and can drift arbitrarily
  // far from the real chamber between them (measured: BR/NG summed to 0 against
  // real totals of 513/360, DE showed 630 against a real 487). `tallySeatsByParty`
  // isn't reused here because it only scopes the lower chamber; a legislature-
  // appointed head of state's electorate spans every joint-sitting chamber.
  const seatsByParty: Record<string, number> = {};
  for (const mp of deputies) {
    if (!mp.party) continue;
    seatsByParty[mp.party] = (seatsByParty[mp.party] ?? 0) + (mp.seatsHeld ?? 1);
  }

  const charIds = deputies.map((mp) => mp.characterId).filter((id): id is ObjectId => id != null);
  const characters = await charactersCollection<{
    _id: ObjectId;
    name: string;
    party?: string;
    userId?: ObjectId;
  }>(db)
    .find({ _id: { $in: charIds }, userId: { $exists: true } })
    .toArray();
  const charMap = new Map(characters.map((char) => [char._id.toString(), char]));

  const nppIds = deputies.map((mp) => mp.nppId).filter((id): id is ObjectId => id != null);
  const npps = await nppsCollection<{ _id: ObjectId; name: string; party?: string }>(db)
    .find({ _id: { $in: nppIds } })
    .toArray();
  const nppMap = new Map(npps.map((npp) => [npp._id.toString(), npp]));

  const parties = await politicalPartiesCollection(db)
    .find({ countryId, sequentialId: { $in: eligibility.qualifyingPartyIds } })
    .toArray();
  const partyNameMap = new Map(parties.map((party) => [party.sequentialId.toString(), party.name]));

  return {
    candidates: deputies.flatMap((mp): PmAppointmentCandidateView[] => {
      if (mp.characterId && charMap.has(mp.characterId.toString())) {
        const char = charMap.get(mp.characterId.toString())!;
        return [
          {
            _id: char._id.toString(),
            nomineeMode: "character" as const,
            name: char.name,
            party: mp.party ?? char.party ?? null,
            partyName: partyNameMap.get(mp.party ?? char.party ?? "") ?? null,
            seatsHeld: mp.seatsHeld ?? 1,
            seatsByParty: seatsByParty[mp.party ?? char.party ?? ""] ?? 0,
          },
        ];
      }
      const npp = mp.nppId ? nppMap.get(mp.nppId.toString()) : undefined;
      if (!npp) return [];
      return [
        {
          _id: npp._id.toString(),
          nomineeMode: "npp" as const,
          name: npp.name,
          party: mp.party ?? npp.party ?? null,
          partyName: partyNameMap.get(mp.party ?? npp.party ?? "") ?? null,
          seatsHeld: mp.seatsHeld ?? 1,
          seatsByParty: seatsByParty[mp.party ?? npp.party ?? ""] ?? 0,
        },
      ];
    }),
    callerHasActiveVote: existingVote != null,
  };
}

export async function getPmAppointmentVoteView(
  db: Db,
  countryId: CountryId,
  voteId: string,
  viewerUserId: string | null
): Promise<PmAppointmentVoteView> {
  if (!ObjectId.isValid(voteId)) {
    throw badRequest("Invalid vote ID format");
  }

  const voteDoc = await getPMAppointmentVotesCollection(db).findOne({
    _id: new ObjectId(voteId),
    countryId,
  });
  if (!voteDoc) {
    throw notFound("PM appointment vote not found");
  }

  const { viewerVote, myWhippedFrom } = await getViewerVoteContext(
    db,
    viewerUserId,
    voteDoc.votes,
    voteDoc.whippedFromVote
  );

  return {
    _id: voteDoc._id.toString(),
    countryId: voteDoc.countryId,
    nomineeCharacterId: voteDoc.nomineeCharacterId?.toString() ?? null,
    nomineeNppId: voteDoc.nomineeNppId?.toString() ?? null,
    nomineeMode: voteDoc.nomineeMode ?? "character",
    nomineeName: voteDoc.nomineeName,
    nomineePartyId: voteDoc.nomineePartyId,
    nominatedByCharacterId: voteDoc.nominatedByCharacterId?.toString() ?? null,
    formationType: voteDoc.formationType,
    coalitionId: voteDoc.coalitionId,
    coalitionPartyIds: voteDoc.coalitionPartyIds,
    votesFor: voteDoc.votesFor,
    votesAgainst: voteDoc.votesAgainst,
    status: voteDoc.status,
    openedAt: voteDoc.openedAt.toISOString(),
    closesAt: voteDoc.closesAt.toISOString(),
    closesOnTurn: voteDoc.closesOnTurn ?? null,
    closedAt: voteDoc.closedAt?.toISOString() ?? null,
    viewerVote,
    myWhippedFrom,
  };
}

export async function getNoConfidenceVoteView(
  db: Db,
  countryId: CountryId,
  voteId: string,
  viewerUserId: string | null
): Promise<NoConfidenceVoteView> {
  if (!ObjectId.isValid(voteId)) {
    throw badRequest("Invalid vote ID format");
  }

  const voteDoc = await getNoConfidenceVotesCollection(db).findOne({
    _id: new ObjectId(voteId),
    countryId,
  });
  if (!voteDoc) {
    throw notFound("No-confidence vote not found");
  }

  const { viewerVote, myWhippedFrom } = await getViewerVoteContext(
    db,
    viewerUserId,
    voteDoc.votes,
    voteDoc.whippedFromVote
  );

  return {
    _id: voteDoc._id.toString(),
    countryId: voteDoc.countryId,
    proposedByCharacterId: voteDoc.proposedByCharacterId?.toString() ?? null,
    proposedByName: voteDoc.proposedByName,
    targetPmCharacterId: voteDoc.targetPmCharacterId?.toString() ?? null,
    targetPmNppId: voteDoc.targetPmNppId?.toString() ?? null,
    targetPmName: voteDoc.targetPmName,
    votesFor: voteDoc.votesFor,
    votesAgainst: voteDoc.votesAgainst,
    status: voteDoc.status,
    openedAt: voteDoc.openedAt.toISOString(),
    closesAt: voteDoc.closesAt.toISOString(),
    closesOnTurn: voteDoc.closesOnTurn ?? null,
    closedAt: voteDoc.closedAt?.toISOString() ?? null,
    turnProposed: voteDoc.turnProposed,
    viewerVote,
    myWhippedFrom,
  };
}

export async function getEligibleSenateAppointees(
  db: Db,
  governorUserId: string,
  senateClass: 1 | 2 | 3
): Promise<{ candidates: EligibleSenateAppointeeView[] }> {
  const officialsCollection = electedOfficialsCollection(db);
  const charactersHandle = charactersCollection(db);
  const nppDocs = nppsCollection(db);

  const governorCharacter = await charactersHandle.findOne({
    userId: new ObjectId(governorUserId),
  });
  if (!governorCharacter) {
    throw unauthorized("You must be a governor to view eligible appointees");
  }

  const governorOfficial = await officialsCollection.findOne({
    characterId: governorCharacter._id,
    countryId: "US",
    officeType: "governor",
  });
  if (!governorOfficial || !governorOfficial.state) {
    throw unauthorized("You must be a governor to view eligible appointees");
  }

  const validSeat = US_SENATE_2020.some(
    (seat) => seat.state === governorOfficial.state && seat.senateClass === senateClass
  );
  if (!validSeat) {
    throw badRequest("No Senate seat exists for this state and class");
  }

  const senateSeat = await officialsCollection.findOne({
    officeType: "senate",
    state: governorOfficial.state,
    senateClass,
  });
  if (!canAppointToSenateSeat(senateSeat)) {
    throw badRequest("No vacancy exists for this Senate seat");
  }

  const [eligibleChars, eligibleNpps, occupiedOfficials] = await Promise.all([
    charactersHandle
      .find({ homeState: governorOfficial.state, userId: { $exists: true } })
      .toArray(),
    nppDocs.find({ homeState: governorOfficial.state, retiredAt: null }).toArray(),
    officialsCollection
      .find({ $or: [{ characterId: { $ne: null } }, { nppId: { $exists: true } }] })
      .toArray(),
  ]);

  const officialCharIds = new Set(
    occupiedOfficials
      .filter((official) => official.characterId)
      .map((official) => official.characterId!.toString())
  );
  const officialNppIds = new Set(
    occupiedOfficials
      .filter((official) => official.nppId)
      .map((official) => official.nppId!.toString())
  );

  const playerCandidates: EligibleSenateAppointeeView[] = eligibleChars
    .filter((char) => !char.currentOffice && !officialCharIds.has(char._id.toString()))
    .map((char) => ({
      appointeeId: char._id.toString(),
      appointeeType: "character",
      characterId: char._id.toString(),
      name: char.name,
      party: char.party,
      homeState: char.homeState,
    }));

  const nppCandidates: EligibleSenateAppointeeView[] = eligibleNpps
    .filter((npp) => !npp.currentOffice && !officialNppIds.has(npp._id.toString()))
    .map((npp) => ({
      appointeeId: npp._id.toString(),
      appointeeType: "npp",
      characterId: npp._id.toString(),
      name: npp.name,
      party: npp.party,
      homeState: npp.homeState,
    }));

  return { candidates: [...playerCandidates, ...nppCandidates] };
}

export async function getPublicVacancies(
  db: Db
): Promise<{ vacancies: Record<string, VacancyView[]> }> {
  const officialsCollection = electedOfficialsCollection(db);
  const senateOfficials = await officialsCollection.find({ officeType: "senate" }).toArray();

  const filledSeats = new Set<string>();
  for (const official of senateOfficials) {
    if (official.state && official.senateClass && !canAppointToSenateSeat(official)) {
      filledSeats.add(`${official.state}-${official.senateClass}`);
    }
  }

  const senateVacancies: VacancyView[] = [];
  for (const seat of US_SENATE_2020) {
    if (seat.senateClass && !filledSeats.has(`${seat.state}-${seat.senateClass}`)) {
      senateVacancies.push({
        officeType: "senate",
        state: seat.state,
        senateClass: seat.senateClass,
      });
    }
  }

  // A real mid-term vacancy is an EXISTING official row left unheld — a
  // `characterId: null` (and no NPP) tombstone from resign/retire/removal.
  // States that never seated an official have no row and are filled by the
  // regular cycle, so they are NOT vacancies (matches byElectionWatcher).
  //
  // The prior governor logic did the inverse, it treated any
  // governor row (including tombstones) as "filled" and reported never-seated
  // states as vacant. House/stateSenate were also hard-coded empty.
  const collectRowVacancies = (
    rows: ElectedOfficial[],
    officeType: VacancyView["officeType"]
  ): VacancyView[] =>
    rows
      .filter((o) => o.state && !isFilledOfficial(o))
      .map((o) => ({ officeType, state: o.state as string }));

  const [governorOfficials, houseOfficials, stateSenateOfficials] = await Promise.all([
    officialsCollection.find({ officeType: "governor" }).toArray(),
    officialsCollection.find({ officeType: "house" }).toArray(),
    officialsCollection.find({ officeType: "stateSenate" }).toArray(),
  ]);

  return {
    vacancies: {
      senate: senateVacancies,
      house: collectRowVacancies(houseOfficials, "house"),
      governor: collectRowVacancies(governorOfficials, "governor"),
      stateSenate: collectRowVacancies(stateSenateOfficials, "stateSenate"),
      commons: [],
    },
  };
}

async function getViewerVoteContext(
  db: Db,
  viewerUserId: string | null,
  votes: Record<string, "aye" | "nay">,
  whippedFromVote?: Record<string, string>
): Promise<{ viewerVote: "aye" | "nay" | null; myWhippedFrom: string | null }> {
  if (!viewerUserId) {
    return { viewerVote: null, myWhippedFrom: null };
  }

  const viewerChar = await charactersCollection(db).findOne(
    { userId: new ObjectId(viewerUserId) },
    { projection: { _id: 1 } }
  );
  if (!viewerChar) {
    return { viewerVote: null, myWhippedFrom: null };
  }

  const key = viewerChar._id.toString();
  return {
    viewerVote: votes[key] ?? null,
    myWhippedFrom: whippedFromVote?.[key] ?? null,
  };
}
