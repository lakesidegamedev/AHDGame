import { getCabinetEligibleOfficeTypes } from "@/lib/legislature/chamberOfficeType";
import { parliamentaryCabinetRequiresSeat } from "@/lib/countryCore/rules/governmentTypeRules";
import { commonsSpeakerHolderId } from "@/lib/countries/uk/speaker/election";
import { ObjectId, type Db } from "mongodb";
import { forbidden } from "@/lib/api/errors";
import { getCountryState } from "@/lib/countryState";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";
import {
  isCandidateEligibleForVacancy,
  roleSlotForPosition,
  type UkMinisterialRoleSlot,
} from "@/lib/countries/uk/dualMinistry/rules";
import {
  getCabinetEligibleChamberKeys as resolveCabinetEligibleChamberKeys,
  getCountryConfig,
  type CountryId,
} from "@/lib/constants/countries";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type { Character } from "@/lib/db/types/character";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";

export interface CabinetEligibleCharacter {
  _id: string;
  name: string;
  party?: string;
  partyName?: string;
  avatarUrl?: string;
  constituency: string;
  chamberName?: string;
  sequentialId?: number | null;
}

function normalizeCabinetChamberDisplayName(name: string): string {
  if (name === "ShÅ«giin") return "Shūgiin";
  return name;
}

export function getCabinetEligibleChamberKeys(countryId: CountryId): string[] {
  return resolveCabinetEligibleChamberKeys(getCountryConfig(countryId));
}

export function getCabinetEligibleChamberLabel(countryId: CountryId): string {
  const config = getCountryConfig(countryId);
  const eligibleKeys = getCabinetEligibleChamberKeys(countryId);

  const chamberNames = eligibleKeys
    .map((key) => {
      if (key === config.legislature.lowerChamber.key) {
        return normalizeCabinetChamberDisplayName(config.legislature.lowerChamber.name);
      }
      if (config.legislature.upperChamber && key === config.legislature.upperChamber.key) {
        return normalizeCabinetChamberDisplayName(config.legislature.upperChamber.name);
      }
      return normalizeCabinetChamberDisplayName(key);
    })
    .filter((name, index, names) => names.indexOf(name) === index);

  if (chamberNames.length === 1) return chamberNames[0] ?? config.legislature.lowerChamber.name;
  if (chamberNames.length === 2) return `${chamberNames[0]} or ${chamberNames[1]}`;
  return chamberNames.join(", ");
}

function getOfficialChamberName(countryId: CountryId, officeType: string): string {
  const config = getCountryConfig(countryId);

  // For countries where officeType differs from chamber key (e.g. CN npcDelegate),
  // resolve back to the chamber key first, then to the display name.
  const officeDef = config.officeTypes.find((o) => "chamberKey" in o && o.key === officeType);
  const resolvedChamberKey = officeDef?.chamberKey ?? officeType;

  if (resolvedChamberKey === config.legislature.lowerChamber.key)
    return normalizeCabinetChamberDisplayName(config.legislature.lowerChamber.name);
  if (config.legislature.upperChamber && resolvedChamberKey === config.legislature.upperChamber.key)
    return normalizeCabinetChamberDisplayName(config.legislature.upperChamber.name);
  return normalizeCabinetChamberDisplayName(officeType);
}

/**
 * Verify the caller is the current PM for the given parliamentary country.
 * governmentFormations is canonical. Only consults legacy parliamentaryGovernments
 * when the canonical document is missing entirely — never when its pmCharacterId is
 * null (that state is meaningful: e.g. immediately after a no-confidence vote passes).
 */
export async function requireCurrentPrimeMinister(
  db: Db,
  countryId: CountryId,
  authUserId: string,
  errorMessage: string
): Promise<{ pmCharacterId: ObjectId; pmCharacter: Character; countryId: CountryId }> {
  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  let pmCharId: ObjectId | null = govFormation ? (govFormation.pmCharacterId ?? null) : null;
  if (!govFormation) {
    const legacy = await parliamentaryGovernmentsCollection(db).findOne({
      _id: countryId as string,
    });
    pmCharId = legacy?.pmCharacterId ?? null;
  }

  if (!pmCharId) {
    throw forbidden("No active government or Prime Minister");
  }

  if (!ObjectId.isValid(authUserId)) {
    throw forbidden(errorMessage);
  }

  const pmCharacter = await getCharacterByUserId(db, authUserId);

  if (!pmCharacter || !pmCharacter._id.equals(pmCharId)) {
    throw forbidden(errorMessage);
  }

  return { pmCharacterId: pmCharId, pmCharacter, countryId };
}

/**
 * Get eligible cabinet candidates for any parliamentary country.
 * Filters player candidates for the appointment, including compatible existing ministers.
 * With `vacancyPositionId` (UK dual-ministry rules), single-slot
 * holders of the complementary slot stay eligible for the vacancy: a
 * department-only minister may take a central title and vice versa. Without
 * it, every cabinet holder is excluded.
 */
export async function getEligibleCabinetCharacters(
  db: Db,
  countryId: CountryId,
  pmCharacterId: ObjectId,
  {
    vacancyPositionId,
    shadow = false,
  }: { vacancyPositionId?: string | null; shadow?: boolean } = {}
): Promise<CabinetEligibleCharacter[]> {
  const runtime = await getCountryState(db, countryId);
  const isOps = runtime.governmentType === "onePartyState";
  const allowsNonLegislators = !shadow && !parliamentaryCabinetRequiresSeat(countryId, isOps);
  const eligibleOfficeTypes = getCabinetEligibleOfficeTypes(countryId);

  // Chamber records supply constituency details and identify suspended legislators.
  const eligibleOfficials = await electedOfficialsCollection(db)
    .find({
      officeType: { $in: eligibleOfficeTypes },
      countryId,
    })
    .toArray();

  const officialByCharacterId = new Map<string, ElectedOfficial>();
  for (const official of eligibleOfficials) {
    if (official.characterId) {
      officialByCharacterId.set(official.characterId.toString(), official);
    }
  }

  const existingMembers = await getCabinetMembersCollection(db).find({ countryId }).toArray();
  // NPP-held seats carry a null characterId — only player holders block re-appointment.
  // Slots come from the stored `roleSlot`, falling back to the position
  // derivation for legacy rows, so unmigrated rows still filter correctly.
  const vacancySlot = vacancyPositionId ? roleSlotForPosition(countryId, vacancyPositionId) : null;
  const heldSlotsByCharacterId = new Map<string, UkMinisterialRoleSlot[]>();
  for (const member of existingMembers) {
    if (!member.characterId) continue;
    const slot = member.roleSlot ?? roleSlotForPosition(countryId, member.positionId);
    const key = member.characterId.toString();
    const held = heldSlotsByCharacterId.get(key) ?? [];
    if (slot) held.push(slot);
    heldSlotsByCharacterId.set(key, held);
  }

  // Party lookup: name for display + regimeStatus for OPS banned-party filtering.
  const parties = await politicalPartiesCollection(db)
    .find({ countryId })
    .project({ sequentialId: 1, name: 1, regimeStatus: 1 })
    .toArray();
  const partyNameBySeqId = new Map(parties.map((p) => [String(p.sequentialId), p.name]));
  const partyBySeqId = new Map(parties.map((p) => [String(p.sequentialId), p]));

  let characters: Character[];
  if (allowsNonLegislators) {
    characters = await charactersCollection(db)
      .find({ countryId, userId: { $exists: true } })
      .toArray();
  } else {
    // PM can appoint any eligible seated player regardless of party.
    const characterIds = [
      ...new Set(
        eligibleOfficials
          .filter((official) => official.characterId && !official.characterId.equals(pmCharacterId))
          .map((official) => official.characterId!.toString())
      ),
    ].map((id) => new ObjectId(id));

    if (characterIds.length === 0) {
      return [];
    }

    characters = await charactersCollection(db)
      .find({
        _id: { $in: characterIds },
        userId: { $exists: true },
      })
      .toArray();
  }

  const incompatibleHolders = allowsNonLegislators
    ? await getIncompatibleOfficeHolders(
        db,
        "cabinet",
        characters.map((character) => character._id)
      )
    : new Set<string>();
  const commonsSpeakerId = shadow ? null : await commonsSpeakerHolderId(db, countryId);

  return (
    characters
      .filter((character) => Boolean(character.userId))
      .filter((character) => !character._id.equals(pmCharacterId))
      .filter((character) => character._id.toString() !== commonsSpeakerId)
      .filter((character) => !incompatibleHolders.has(character._id.toString()))
      .filter((character) => {
        const held = heldSlotsByCharacterId.get(character._id.toString());
        // Outside the UK rows carry no slot, so any held row excludes.
        if (countryId !== "UK") return held == null;
        return isCandidateEligibleForVacancy(countryId, vacancySlot, held ?? []);
      })
      // A whip-withdrawn MP sits as an independent and is not offered for cabinet until restored. Appoint and reshuffle handlers enforce this too.
      .filter(
        (character) => officialByCharacterId.get(character._id.toString())?.whipWithdrawn !== true
      )
      .filter((character) => {
        if (!isOps) return true;
        const party = partyBySeqId.get(String(character.party));
        return !isBannedParty({ governmentType: runtime.governmentType }, party ?? null);
      })
      .map((character) => {
        const official = officialByCharacterId.get(character._id.toString());
        const partyId = official?.party ?? character.party;

        return {
          _id: character._id.toString(),
          name: character.name,
          party: partyId,
          partyName: partyId ? partyNameBySeqId.get(String(partyId)) : undefined,
          avatarUrl: character.avatarUrl,
          constituency: official
            ? official.state
              ? `Constituency ${official.state}`
              : "Unknown Constituency"
            : "No legislative seat",
          chamberName: official
            ? getOfficialChamberName(countryId, official.officeType)
            : undefined,
          sequentialId: character.sequentialId,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  );
}
