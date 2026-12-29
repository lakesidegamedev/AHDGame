import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { heldBlocRowIds, releaseVacatedBlocSeats } from "@/lib/elections/vacatedBlocSeats";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import type { GameState } from "@/lib/db/types/gameState";
import { ObjectId, type Db } from "mongodb";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  getExecutiveOfficeKey,
  type CountryId,
} from "@/lib/constants/countries";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { vacateCentralBankChairCharacter } from "@/lib/turn/centralBankChairSelection";
import { vacateFomcChairSeat } from "@/lib/centralBank/helpers";
import { unformGovernmentAndVacatePM } from "@/lib/turn/parliamentaryGovernment";
import { leadershipRoleLabel } from "@/lib/congress/leadership/electionRoleMap";
import { notifyGovernorOfSenateVacancy } from "@/lib/governors/senateVacancy";
import { resignExecutiveOffice } from "@/lib/elections/resignExecutiveOffice";
import { archiveCampaignsForCandidates } from "@/lib/campaigns/archiveWithdrawnCampaigns";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { vacateCommonsSeat } from "@/lib/countries/uk/elections/commonsVacancyShell";
import { resignCabinetSeat } from "@/lib/cabinet/resignMember";
import type { CabinetMember } from "@/lib/db/types/cabinet";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { Character } from "@/lib/db/types/character";
import type { CongressLeader } from "@/lib/db/types/leadership";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { commonsChamberForOffice } from "@/lib/elections/rules/commonsByElectionChambers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import type { Document } from "mongodb";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { statePartyCandidatesCollection } from "@/lib/db/repositories/statePartyCandidates";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";
import { logger } from "@/lib/observability/logger";

const PARTY_LEADERSHIP_FIELDS = ["chairId", "viceChairId", "treasurerId"] as const;
type PartyLeadershipField = (typeof PARTY_LEADERSHIP_FIELDS)[number];

const PARTY_LEADERSHIP_LABELS: Record<PartyLeadershipField, string> = {
  chairId: "Chair",
  viceChairId: "Vice-Chair",
  treasurerId: "Treasurer",
};

const CABINET_OFFICE_TYPES = new Set([
  "usCabinet",
  "ukCabinet",
  "parliamentaryCabinet",
  "deCabinet",
]);

export type ResignablePositionCategory =
  | "office"
  | "cabinet"
  | "national-party"
  | "state-party"
  | "legislative-leadership"
  | "central-bank";

export interface ResignablePosition {
  id: string;
  label: string;
  category: ResignablePositionCategory;
}

type PositionRecord = ResignablePosition &
  (
    | {
        kind: "official";
        official: ElectedOfficial;
      }
    | {
        kind: "prime-minister";
        countryId: CountryId;
      }
    | {
        kind: "cabinet";
        member: CabinetMember;
      }
    | {
        kind: "national-party";
        party: PoliticalParty;
        field: PartyLeadershipField;
      }
    | {
        kind: "state-party";
        organization: StatePartyOrg;
        field: PartyLeadershipField;
        partyName: string | null;
      }
    | {
        kind: "congress";
        leader: CongressLeader;
      }
    | {
        kind: "central-bank";
        bank: CentralBank;
      }
    | {
        kind: "current-office";
        office: Character["currentOffice"];
      }
  );

export type ResignPositionResult =
  { ok: true; label: string } | { ok: false; status: 400 | 404 | 409; error: string };

export interface ResignAllResult {
  message: string;
  resigned: string[];
}

function hasChanged(result: { matchedCount?: number; modifiedCount?: number }): boolean {
  return (result.matchedCount ?? 0) > 0 || (result.modifiedCount ?? 0) > 0;
}

function partyRoleId(partyId: ObjectId, field: PartyLeadershipField): string {
  return `national-party:${partyId.toString()}:${field}`;
}

function statePartyRoleId(orgId: string, field: PartyLeadershipField): string {
  return `state-party:${orgId}:${field}`;
}

function officialOffice(official: ElectedOfficial) {
  return {
    type: official.officeType,
    state: official.state,
    senateClass: official.senateClass,
    chamberClass: official.chamberClass,
    seatsHeld: official.seatsHeld,
    constituency: official.constituency,
    constituencyId: official.constituencyId,
  };
}

function currentOfficeMatchesOfficial(
  currentOffice: Character["currentOffice"],
  official: ElectedOfficial
): boolean {
  if (!currentOffice || currentOffice.type !== official.officeType) return false;

  const state = "state" in currentOffice ? currentOffice.state : undefined;
  if (official.state && state && official.state !== state) return false;
  const senateClass = "senateClass" in currentOffice ? currentOffice.senateClass : undefined;
  if (official.senateClass && senateClass && official.senateClass !== senateClass) {
    return false;
  }
  const chamberClass = "chamberClass" in currentOffice ? currentOffice.chamberClass : undefined;
  if (official.chamberClass && chamberClass && official.chamberClass !== chamberClass) {
    return false;
  }
  const constituencyId =
    "constituencyId" in currentOffice ? currentOffice.constituencyId : undefined;
  if (official.constituencyId && constituencyId && official.constituencyId !== constituencyId) {
    return false;
  }
  return true;
}

function currentOfficeMatchesCabinet(
  currentOffice: Character["currentOffice"],
  member: CabinetMember
): boolean {
  if (!currentOffice || !CABINET_OFFICE_TYPES.has(currentOffice.type)) return false;
  return "positionId" in currentOffice && currentOffice.positionId === member.positionId;
}

function currentOfficeMatchesExecutive(
  currentOffice: Character["currentOffice"],
  countryId: CountryId
): boolean {
  if (!currentOffice) return false;
  return currentOffice.type === getExecutiveOfficeKey(countryId);
}

async function clearCurrentOfficeForOffice(
  db: Db,
  characterId: ObjectId,
  office: Character["currentOffice"],
  now: Date
): Promise<boolean> {
  if (!office) return false;

  const filter: Record<string, unknown> = {
    _id: characterId,
    "currentOffice.type": office.type,
  };
  if ("state" in office && typeof office.state === "string") {
    filter["currentOffice.state"] = office.state;
  }
  if ("positionId" in office && typeof office.positionId === "string") {
    filter["currentOffice.positionId"] = office.positionId;
  }

  const result = await charactersCollection(db).updateOne(filter, {
    $set: { currentOffice: null, updatedAt: now },
  });
  return result.modifiedCount > 0;
}

async function discoverPositions(db: Db, character: Character): Promise<PositionRecord[]> {
  const characterId = character._id;
  const [
    officials,
    cabinetMembers,
    stateOrganizations,
    congressLeaders,
    governmentFormations,
    legacyGovernments,
    banks,
  ] = await Promise.all([
    electedOfficialsCollection(db).find({ characterId }).toArray(),
    cabinetMembersCollection(db).find({ characterId }).toArray(),
    statePartyOrgCollection(db)
      .find({
        $or: PARTY_LEADERSHIP_FIELDS.map((field) => ({ [field]: characterId })),
      })
      .toArray(),
    congressLeadersCollection(db).find({ characterId }).toArray(),
    getGovernmentFormationsCollection(db).find({ pmCharacterId: characterId }).toArray(),
    parliamentaryGovernmentsCollection(db).find({ pmCharacterId: characterId }).toArray(),
    centralBanksCollection(db).find({ chairCharacterId: characterId }).toArray(),
  ]);

  const partyFilters: Record<string, unknown>[] = PARTY_LEADERSHIP_FIELDS.map((field) => ({
    [field]: characterId,
  }));
  for (const organization of stateOrganizations) {
    const sequentialId = Number(organization.partyId);
    if (Number.isInteger(sequentialId)) {
      partyFilters.push({ countryId: organization.countryId, sequentialId });
    }
  }
  const parties = await politicalPartiesCollection(db).find({ $or: partyFilters }).toArray();

  const positions: PositionRecord[] = [];

  for (const official of officials) {
    const countryId = official.countryId ?? character.countryId;
    positions.push({
      id: `official:${official._id.toString()}`,
      label: getOfficeLabel(officialOffice(official), countryId),
      category: "office",
      kind: "official",
      official,
    });
  }

  const pmCountryIds = new Set<CountryId>();
  for (const government of governmentFormations) {
    if (government._id in COUNTRY_CONFIGS) pmCountryIds.add(government._id as CountryId);
  }
  for (const government of legacyGovernments) {
    if (government._id in COUNTRY_CONFIGS) pmCountryIds.add(government._id as CountryId);
  }
  for (const countryId of pmCountryIds) {
    const country = getCountryConfig(countryId);
    positions.push({
      id: `prime-minister:${countryId}`,
      label: `${country.executiveTitle} of ${country.name}`,
      category: "office",
      kind: "prime-minister",
      countryId,
    });
  }

  for (const member of cabinetMembers) {
    const position = getCabinetPositions(member.countryId).find(
      (candidate) => candidate.id === member.positionId
    );
    positions.push({
      id: `cabinet:${member._id.toString()}`,
      label: `${position?.name ?? member.positionId} (${COUNTRY_CONFIGS[member.countryId]?.name ?? member.countryId} cabinet)`,
      category: "cabinet",
      kind: "cabinet",
      member,
    });
  }

  for (const party of parties) {
    for (const field of PARTY_LEADERSHIP_FIELDS) {
      if (party[field]?.toString() !== characterId.toString()) continue;
      positions.push({
        id: partyRoleId(party._id, field),
        label: `${party.name}: ${PARTY_LEADERSHIP_LABELS[field]}`,
        category: "national-party",
        kind: "national-party",
        party,
        field,
      });
    }
  }

  const partyNameByKey = new Map(
    parties.map((party) => [`${party.countryId}:${party.sequentialId}`, party.name])
  );
  for (const organization of stateOrganizations) {
    const partyName =
      partyNameByKey.get(`${organization.countryId}:${organization.partyId}`) ??
      `Party ${organization.partyId}`;
    for (const field of PARTY_LEADERSHIP_FIELDS) {
      if (organization[field]?.toString() !== characterId.toString()) continue;
      positions.push({
        id: statePartyRoleId(organization._id, field),
        label: `${partyName} ${organization.stateId}: ${PARTY_LEADERSHIP_LABELS[field]}`,
        category: "state-party",
        kind: "state-party",
        organization,
        field,
        partyName,
      });
    }
  }

  for (const leader of congressLeaders) {
    positions.push({
      id: `congress:${leader._id.toString()}`,
      label: leadershipRoleLabel(leader.role),
      category: "legislative-leadership",
      kind: "congress",
      leader,
    });
  }

  for (const bank of banks) {
    const country = COUNTRY_CONFIGS[bank.countryId];
    positions.push({
      id: `central-bank:${bank._id}`,
      label: `${country?.centralBank.chairTitle ?? "Central bank chair"} (${country?.centralBank.name ?? bank.countryId})`,
      category: "central-bank",
      kind: "central-bank",
      bank,
    });
  }

  const currentOffice = character.currentOffice;
  if (currentOffice) {
    const hasMatchingOfficial = officials.some((official) =>
      currentOfficeMatchesOfficial(currentOffice, official)
    );
    const hasMatchingCabinet = cabinetMembers.some((member) =>
      currentOfficeMatchesCabinet(currentOffice, member)
    );
    const hasMatchingPm =
      pmCountryIds.has(character.countryId) &&
      currentOfficeMatchesExecutive(currentOffice, character.countryId);
    const hasLegacyCentralBank = currentOffice.type === "centralBankChair" && banks.length > 0;

    if (!hasMatchingOfficial && !hasMatchingCabinet && !hasMatchingPm && !hasLegacyCentralBank) {
      positions.push({
        id: "current-office",
        label: getOfficeLabel(currentOffice, character.countryId),
        category: "office",
        kind: "current-office",
        office: currentOffice,
      });
    }
  }

  const categoryOrder: ResignablePositionCategory[] = [
    "office",
    "cabinet",
    "national-party",
    "state-party",
    "legislative-leadership",
    "central-bank",
  ];
  return positions.sort((a, b) => {
    const categoryDifference =
      categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category);
    return categoryDifference || a.label.localeCompare(b.label);
  });
}

export async function getResignablePositions(
  db: Db,
  character: Character
): Promise<ResignablePosition[]> {
  const positions = await discoverPositions(db, character);
  return positions.map(({ id, label, category }) => ({ id, label, category }));
}

async function resignOfficial(
  db: Db,
  character: Character,
  official: ElectedOfficial,
  now: Date,
  options?: { preserveSeatRecord?: boolean }
): Promise<boolean> {
  if (!official.characterId?.equals(character._id)) return false;

  // Commons seats are tombstoned, never deleted: the holder-less row anchors
  // the durable vacancy the by-election watcher fills. `vacate` is idempotent
  // (one live vacancy per row), so retries converge. Every other office keeps
  // the delete/tombstone path below.
  if (commonsChamberForOffice(official.officeType, official.countryId ?? character.countryId)) {
    const currentTurn = await getCurrentTurn(db);
    const vacancy = await vacateCommonsSeat(db, official, "resignation", currentTurn, now);
    if (!vacancy) return false;
    if (currentOfficeMatchesOfficial(character.currentOffice, official)) {
      await clearCurrentOfficeForOffice(db, character._id, character.currentOffice, now);
    }
    return true;
  }

  if (official.officeType === "president" || official.officeType === "vicePresident") {
    await resignExecutiveOffice(db, official, character, now);
  } else {
    const officials = electedOfficialsCollection(db);
    if (options?.preserveSeatRecord) {
      const result = await officials.updateOne(
        { _id: official._id, characterId: character._id },
        {
          $set: { characterId: null, updatedAt: now },
          $unset: { characterName: "", party: "", electedAt: "" },
        }
      );
      if (!hasChanged(result)) return false;
      await releaseVacatedBlocSeats(db, [official._id], now);
    } else {
      const result = await officials.deleteOne({ _id: official._id, characterId: character._id });
      if (result.deletedCount === 0) return false;
    }
    if (currentOfficeMatchesOfficial(character.currentOffice, official)) {
      await clearCurrentOfficeForOffice(db, character._id, character.currentOffice, now);
    }
  }

  if (official.officeType === "senate" && official.state) {
    await notifyGovernorOfSenateVacancy(db, official.state, official.senateClass);
  }
  return true;
}

async function resignPrimeMinister(
  db: Db,
  character: Character,
  countryId: CountryId,
  now: Date
): Promise<boolean> {
  const canonicalGovernment = await getGovernmentFormationsCollection(db).findOne({
    _id: countryId,
    pmCharacterId: character._id,
  });
  const legacyGovernment = await parliamentaryGovernmentsCollection(db).findOne({
    _id: countryId,
    pmCharacterId: character._id,
  });
  if (!canonicalGovernment && !legacyGovernment) {
    if (currentOfficeMatchesExecutive(character.currentOffice, countryId)) {
      await clearCurrentOfficeForOffice(db, character._id, character.currentOffice, now);
      return true;
    }
    return false;
  }

  if (canonicalGovernment) {
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "snap" });
  }
  if (legacyGovernment) {
    await parliamentaryGovernmentsCollection(db).updateOne(
      { _id: countryId, pmCharacterId: character._id },
      {
        $set: {
          pmCharacterId: null,
          status: "pending",
          dissolutionReason: "resignation",
          updatedAt: now,
        },
        $unset: { pmName: "" },
      }
    );
  }
  if (!canonicalGovernment) {
    await clearCurrentOfficeForOffice(db, character._id, character.currentOffice, now);
  }
  return true;
}

async function resignCabinet(
  db: Db,
  character: Character,
  member: CabinetMember,
  now: Date
): Promise<{ removed: boolean; leftCabinet: boolean }> {
  if (!member.characterId?.equals(character._id)) return { removed: false, leftCabinet: false };
  return resignCabinetSeat(db, member, now);
}

async function resignNationalPartyRole(
  db: Db,
  character: Character,
  party: PoliticalParty,
  field: PartyLeadershipField,
  now: Date
): Promise<boolean> {
  const result = await politicalPartiesCollection(db).updateOne(
    { _id: party._id, [field]: character._id },
    { $set: { [field]: null, updatedAt: now } }
  );
  if (!hasChanged(result)) return false;
  if (field === "chairId") {
    await coalitionsCollection<Document>(db).updateMany(
      { chairPartyId: party._id },
      { $set: { chairCharacterId: null, updatedAt: now } }
    );
  }
  return true;
}

async function resignStatePartyRole(
  db: Db,
  character: Character,
  organization: StatePartyOrg,
  field: PartyLeadershipField,
  now: Date
): Promise<boolean> {
  const result = await statePartyOrgCollection(db).updateOne(
    { _id: organization._id, [field]: character._id },
    { $set: { [field]: null, updatedAt: now } }
  );
  return hasChanged(result);
}

async function resignCongressLeadership(
  db: Db,
  character: Character,
  leader: CongressLeader,
  now: Date
): Promise<boolean> {
  const result = await congressLeadersCollection(db).updateOne(
    { _id: leader._id, characterId: character._id },
    {
      $set: { characterId: null, characterName: "Vacant", updatedAt: now },
      $unset: { party: "", nominatedBy: "", electedAt: "" },
    }
  );
  return hasChanged(result);
}

async function resignCentralBankChair(
  db: Db,
  character: Character,
  bank: CentralBank,
  now: Date
): Promise<boolean> {
  if (!bank.chairCharacterId?.equals(character._id)) return false;
  const currentTurn = await getCurrentTurn(db);
  await vacateCentralBankChairCharacter(db, character._id);
  await vacateFomcChairSeat(db, bank._id);
  const result = await centralBanksCollection(db).updateOne(
    { _id: bank._id, chairCharacterId: character._id },
    {
      $set: {
        chairCharacterId: null,
        chairCharacterName: null,
        chairAppointedAt: null,
        chairAppointedBy: null,
        chairTermExpiresAtTurn: null,
        vacancyAwaitingAutomaticSelection: true,
        chairVacatedAtTurn: currentTurn,
        updatedAt: now,
      },
    }
  );
  return hasChanged(result);
}

async function applyPosition(
  db: Db,
  character: Character,
  position: PositionRecord,
  now: Date,
  options?: { preserveOfficialRecords?: boolean; telemetryState?: GameState | null }
): Promise<boolean> {
  let officeChanged = true;
  const changed = await (async () => {
    switch (position.kind) {
      case "official":
        return resignOfficial(db, character, position.official, now, {
          preserveSeatRecord: options?.preserveOfficialRecords,
        });
      case "prime-minister":
        return resignPrimeMinister(db, character, position.countryId, now);
      case "cabinet": {
        const exit = await resignCabinet(db, character, position.member, now);
        officeChanged = exit.leftCabinet;
        return exit.removed;
      }
      case "national-party":
        return resignNationalPartyRole(db, character, position.party, position.field, now);
      case "state-party":
        return resignStatePartyRole(db, character, position.organization, position.field, now);
      case "congress":
        return resignCongressLeadership(db, character, position.leader, now);
      case "central-bank":
        return resignCentralBankChair(db, character, position.bank, now);
      case "current-office":
        officeChanged = await clearCurrentOfficeForOffice(db, character._id, position.office, now);
        return true;
    }
  })();
  if (changed && officeChanged) {
    const officeType =
      position.kind === "official" &&
      !["president", "vicePresident"].includes(position.official.officeType)
        ? position.official.officeType
        : position.kind === "cabinet"
          ? countryHasFeature("usAdmin", position.member.countryId)
            ? "usCabinet"
            : countryHasFeature("ukAdmin", position.member.countryId)
              ? "ukCabinet"
              : countryHasFeature("deAdmin", position.member.countryId)
                ? "deCabinet"
                : "parliamentaryCabinet"
          : position.kind === "central-bank"
            ? "centralBankChair"
            : position.kind === "current-office"
              ? position.office?.type
              : undefined;
    if (officeType) {
      const nationId =
        position.kind === "official"
          ? (position.official.countryId ?? character.countryId)
          : position.kind === "cabinet"
            ? position.member.countryId
            : position.kind === "central-bank"
              ? position.bank.countryId
              : character.countryId;
      await afterCommit(db, () =>
        captureOfficeTransition({
          db: unboundDb(db),
          officeType,
          transitionType: "left",
          selectionMethod: "resignation",
          partyId: character.party,
          careerStage: character.careerHistory?.length ?? 0,
          nationId,
          turn: options?.telemetryState?.currentTurn ?? 0,
          iteration: options?.telemetryState?.iteration,
        }).catch(() => undefined)
      );
    }
  }
  return changed;
}

export async function resignPosition(
  db: Db,
  character: Character,
  positionId: string
): Promise<ResignPositionResult> {
  return withSessionDb(db, (tx) => resignPositionInTransaction(tx, character, positionId));
}

async function resignPositionInTransaction(
  db: Db,
  character: Character,
  positionId: string
): Promise<ResignPositionResult> {
  const freshCharacter =
    (await charactersCollection(db).findOne({ _id: character._id })) ?? character;
  const position = (await discoverPositions(db, freshCharacter)).find(
    (candidate) => candidate.id === positionId
  );
  if (!position) {
    return { ok: false, status: 404, error: "That position is no longer held." };
  }

  if (
    position.kind === "official" &&
    position.official.officeType !== "president" &&
    position.official.officeType !== "vicePresident"
  ) {
    const activeElection = await electionCandidatesCollection(db).findOne({
      characterId: freshCharacter._id,
      electionId: { $exists: true },
      status: "active",
    });
    if (activeElection) {
      return {
        ok: false,
        status: 400,
        error: "Cannot resign while actively running in an election.",
      };
    }
  }

  const telemetryState = await gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { currentTurn: 1, iteration: 1 } })
    .catch(() => null);
  const resigned = await applyPosition(db, freshCharacter, position, new Date(), {
    telemetryState,
  });
  if (!resigned) {
    return { ok: false, status: 409, error: "That position changed. Refresh and try again." };
  }
  return { ok: true, label: position.label };
}

async function withdrawActiveCandidacies(db: Db, characterId: ObjectId, now: Date) {
  const activeRows = await electionCandidatesCollection(db)
    .find({ characterId, status: "active" })
    .toArray();
  const [elections, stateParty] = await Promise.all([
    electionCandidatesCollection(db).updateMany(
      { characterId, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: now } }
    ),
    statePartyCandidatesCollection<Document>(db).updateMany(
      { characterId, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: now } }
    ),
  ]);
  // Withdrawn candidates' campaigns must leave active surfaces (ticket #1313).
  // Re-entry reactivates the campaign with funds/levels intact.
  await archiveCampaignsForCandidates({
    db,
    candidates: activeRows.map((c) => ({
      electionId: c.electionId,
      characterId: c.characterId,
      isNPP: c.isNPP,
      nppId: c.nppId,
    })),
    reason: "withdrawn",
    now,
  });
  return { elections, stateParty };
}

export async function resignAllPositions(db: Db, character: Character): Promise<ResignAllResult> {
  return withSessionDb(db, (tx) => resignAllPositionsInTransaction(tx, character));
}

async function resignAllPositionsInTransaction(
  db: Db,
  character: Character
): Promise<ResignAllResult> {
  const freshCharacter =
    (await charactersCollection(db).findOne({ _id: character._id })) ?? character;
  const positions = await discoverPositions(db, freshCharacter);
  const now = new Date();
  const resigned: string[] = [];
  const telemetryState = await gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { currentTurn: 1, iteration: 1 } })
    .catch(() => null);

  const orderedPositions = [...positions].sort((a, b) => {
    const priority = (position: PositionRecord) =>
      position.kind === "cabinet" ? 0 : position.kind === "prime-minister" ? 1 : 2;
    return priority(a) - priority(b);
  });
  for (const position of orderedPositions) {
    if (
      await applyPosition(db, freshCharacter, position, now, {
        preserveOfficialRecords: true,
        telemetryState,
      })
    ) {
      resigned.push(position.label);
    }
  }

  const leftoverBlocRowIds = await heldBlocRowIds(db, { characterId: freshCharacter._id });
  const [officialResult, partyResults, statePartyResult, congressResult, cabinetResult, bankRows] =
    await Promise.all([
      electedOfficialsCollection(db).updateMany(
        { characterId: freshCharacter._id },
        {
          $set: { characterId: null, updatedAt: now },
          $unset: { characterName: "", party: "", electedAt: "" },
        }
      ),
      Promise.all(
        PARTY_LEADERSHIP_FIELDS.map((field) =>
          politicalPartiesCollection(db).updateMany(
            { [field]: freshCharacter._id },
            { $set: { [field]: null, updatedAt: now } }
          )
        )
      ),
      statePartyOrgCollection(db).updateMany(
        {
          $or: PARTY_LEADERSHIP_FIELDS.map((field) => ({ [field]: freshCharacter._id })),
        },
        {
          $set: {
            chairId: null,
            viceChairId: null,
            treasurerId: null,
            updatedAt: now,
          },
        }
      ),
      congressLeadersCollection(db).updateMany(
        { characterId: freshCharacter._id },
        {
          $set: { characterId: null, characterName: "Vacant", updatedAt: now },
          $unset: { party: "", nominatedBy: "", electedAt: "" },
        }
      ),
      cabinetMembersCollection(db).deleteMany({ characterId: freshCharacter._id }),
      centralBanksCollection(db).find({ chairCharacterId: freshCharacter._id }).toArray(),
    ]);
  await releaseVacatedBlocSeats(db, leftoverBlocRowIds, now);

  if (officialResult.modifiedCount > 0)
    resigned.push(`Elected office records: ${officialResult.modifiedCount}`);
  if (partyResults.some((result) => result.modifiedCount > 0))
    resigned.push("National party leadership");
  if (statePartyResult.modifiedCount > 0) resigned.push("State party leadership");
  if (congressResult.modifiedCount > 0) resigned.push("Legislative leadership");
  if (cabinetResult.deletedCount > 0) resigned.push("Cabinet position");

  for (const bank of bankRows) {
    await applyPosition(
      db,
      freshCharacter,
      {
        kind: "central-bank",
        bank,
        id: `central-bank:${bank._id}`,
        label: "Central bank chair",
        category: "central-bank",
      },
      now,
      { telemetryState }
    );
  }
  if (bankRows.length > 0) resigned.push("Central bank chair");

  const candidacies = await withdrawActiveCandidacies(db, freshCharacter._id, now);
  if (candidacies.elections.modifiedCount > 0) {
    resigned.push(`Election candidacies withdrawn: ${candidacies.elections.modifiedCount}`);
  }
  if (candidacies.stateParty.modifiedCount > 0) {
    resigned.push(`State party candidacies withdrawn: ${candidacies.stateParty.modifiedCount}`);
  }

  await charactersCollection(db).updateOne(
    { _id: freshCharacter._id },
    { $set: { currentOffice: null, updatedAt: now } }
  );

  if (resigned.length === 0) {
    return {
      message: "You don't hold any positions to resign from.",
      resigned: [],
    };
  }

  logger.info("Settings", `${freshCharacter.name} resigned all positions`, { resigned });
  return {
    message: `Successfully resigned from ${resigned.length} position(s).`,
    resigned,
  };
}
