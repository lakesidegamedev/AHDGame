/** Reads the laws, ministers, treaties and leaders the national question turns on. */
import type { Db, ObjectId } from "mongodb";
import { getCabinetPositions } from "@/lib/constants/cabinetPositions";
import type { CountryId } from "@/lib/constants/countries";
import { getAllCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { resolveCabinetRoster } from "@/lib/cabinet/rosterEra";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetSettingsCollection } from "@/lib/db/repositories/cabinetSettings";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import type { GovernmentType } from "@/lib/constants/countriesCore";
import { loadIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import {
  EUROPEAN_TREATY_IDS,
  treatyMembers,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { NATIONAL_QUESTIONS } from "./rules/catalog";
import type { CountryReading } from "./rules/movers";

export interface OfficeHolder {
  characterId: ObjectId | null;
  nppId: ObjectId | null;
  name: string;
}

export interface QuestionReading extends CountryReading {
  leader: OfficeHolder | null;
  ministers: ReadonlyMap<string, OfficeHolder>;
}

const lawIdsOf = (countryId: CountryId) => [
  ...new Set(
    (NATIONAL_QUESTIONS[countryId] ?? []).flatMap((chapter) => [
      ...chapter.laws.map((law) => law.lawId),
      ...chapter.conditions.flatMap((trait) => trait.endsWhen?.lawId ?? []),
    ])
  ),
];

/** One set of reads for every country asked about. */
export async function readQuestionInputs(
  db: Db,
  countries: readonly { id: CountryId; governmentType: GovernmentType }[],
  year: number
): Promise<Map<CountryId, QuestionReading>> {
  const ids = countries.map((country) => country.id);
  const lawIds = [...new Set(ids.flatMap(lawIdsOf))];
  const [policies, settings, members, formations, presidents, integration] = await Promise.all([
    statePoliciesCollection(db)
      .find(
        { scope: "national", legislationTypeId: { $in: lawIds } },
        { projection: { legislationTypeId: 1, policyOptionIndex: 1 } }
      )
      .toArray(),
    cabinetSettingsCollection(db)
      .find(
        { countryId: { $in: ids } },
        { projection: { countryId: 1, positionId: 1, tierSetting: 1 } }
      )
      .toArray(),
    cabinetMembersCollection(db)
      .find(
        { countryId: { $in: ids } },
        { projection: { countryId: 1, positionId: 1, characterId: 1, nppId: 1, characterName: 1 } }
      )
      .toArray(),
    governmentFormationsCollection(db)
      .find({ _id: { $in: ids } }, { projection: { pmCharacterId: 1, pmNppId: 1, pmName: 1 } })
      .toArray(),
    electedOfficialsCollection(db)
      .find(
        { countryId: { $in: ids }, officeType: "president" },
        { projection: { countryId: 1, characterId: 1, nppId: 1, characterName: 1 } }
      )
      .toArray(),
    loadIntegrationLadder(db),
  ]);
  const levels = new Map(policies.map((row) => [row.legislationTypeId, row.policyOptionIndex]));

  return new Map(
    countries.map(({ id, governmentType }) => {
      const lawLevels = new Map<string, number>();
      for (const lawId of lawIdsOf(id)) {
        const level = levels.get(lawId) ?? getLaw(lawId)?.baselineLevel;
        if (typeof level === "number") lawLevels.set(lawId, level);
      }
      const seats = new Set(
        resolveCabinetRoster(getCabinetPositions(id), year).map((position) => position.id)
      );
      const ministers = new Map<string, OfficeHolder>();
      for (const member of members) {
        if (member.countryId !== id || !seats.has(member.positionId)) continue;
        if (!member.characterId && !member.nppId) continue;
        ministers.set(member.positionId, {
          characterId: member.characterId,
          nppId: member.nppId ?? null,
          name: member.characterName,
        });
      }
      const mechanics = getAllCabinetMechanics(id);
      const ministerSettings = new Map<string, string>();
      for (const positionId of ministers.keys()) {
        const stored = settings.find(
          (row) => row.countryId === id && row.positionId === positionId
        )?.tierSetting;
        const setting = stored ?? mechanics[positionId]?.tierSetting?.defaultTier;
        if (setting) ministerSettings.set(positionId, setting);
      }
      return [
        id,
        {
          lawLevels,
          ministerSettings,
          treaties: integration
            ? EUROPEAN_TREATY_IDS.filter((treaty) =>
                treatyMembers(integration.ladder, treaty).includes(id)
              )
            : [],
          leader:
            governmentType === "presidential"
              ? presidentOf(presidents.find((row) => row.countryId === id))
              : premierOf(formations.find((row) => row._id === id)),
          ministers,
        },
      ] as const;
    })
  );
}

function presidentOf(
  row:
    { characterId?: ObjectId | null; nppId?: ObjectId | null; characterName?: string } | undefined
): OfficeHolder | null {
  if (!row || (!row.characterId && !row.nppId)) return null;
  return {
    characterId: row.characterId ?? null,
    nppId: row.nppId ?? null,
    name: row.characterName ?? "President",
  };
}

function premierOf(
  row:
    | { pmCharacterId?: ObjectId | null; pmNppId?: ObjectId | null; pmName?: string | null }
    | undefined
): OfficeHolder | null {
  if (!row || (!row.pmCharacterId && !row.pmNppId)) return null;
  return {
    characterId: row.pmCharacterId ?? null,
    nppId: row.pmNppId ?? null,
    name: row.pmName ?? "Head of government",
  };
}
