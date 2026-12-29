import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getHeadOfGovernmentCharacterIds } from "@/lib/api/headOfGovernment";
import { getCountryState, primeCountryStates } from "@/lib/countryState";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";
export {
  governmentApprovalFavorabilityDrain,
  MAX_GOVERNMENT_APPROVAL_FAVORABILITY_DRAIN,
} from "./rules/governmentApprovalFavorability";

/** Resolve the actual head-of-government party using runtime regime state. */
export async function loadRulingExecutiveParties(db: Db): Promise<Map<CountryId, string>> {
  const [presidents, formations, parliamentary] = await Promise.all([
    electedOfficialsCollection(db)
      .find(
        { officeType: "president" },
        { projection: { countryId: 1, characterId: 1, nppId: 1, party: 1 } }
      )
      .toArray(),
    governmentFormationsCollection(db).find({}).toArray(),
    parliamentaryGovernmentsCollection(db)
      .find({ _id: { $not: /_/ } })
      .toArray(),
  ]);

  const countryIds = new Set<CountryId>([
    ...formations.map((row) => row.countryId),
    ...parliamentary.map((row) => row.countryId),
    ...presidents.flatMap((row) => (row.countryId ? [row.countryId] : [])),
  ]);
  const countryIdList = [...countryIds];
  await primeCountryStates(db, countryIdList);
  const runtimeTypes = new Map<CountryId, string>(
    await Promise.all(
      countryIdList.map(
        async (countryId) =>
          [countryId, (await getCountryState(db, countryId)).governmentType] as const
      )
    )
  );
  const charIds: ObjectId[] = [
    ...formations.map((row) => row.pmCharacterId),
    ...parliamentary.map((row) => row.pmCharacterId),
    ...presidents.map((row) => row.characterId),
  ].filter((id): id is ObjectId => id != null);
  const nppIds = [
    ...formations.flatMap((f) => [f.pmNppId, f.presidentNppId]),
    ...parliamentary.map((g) => g.pmNppId),
    ...presidents.map((p) => p.nppId),
  ].filter((id): id is ObjectId => id != null);
  const hasPresidential = [...runtimeTypes.values()].includes("presidential");
  const preset = hasPresidential ? await getGameStatePreset(db) : undefined;
  const formationsByCountry = new Map(formations.map((row) => [row._id, row]));
  const headCharacterByCountry = await getHeadOfGovernmentCharacterIds(db, countryIdList, {
    preset,
    formations: formationsByCountry,
    presidents,
  });
  for (const id of headCharacterByCountry.values()) {
    if (id) charIds.push(id);
  }
  const uniqueCharIds = [...new Map(charIds.map((id) => [String(id), id])).values()];
  const uniqueNppIds = [...new Map(nppIds.map((id) => [String(id), id])).values()];
  const [pmCharacters, pmNpps] = await Promise.all([
    uniqueCharIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: uniqueCharIds } }, { projection: { _id: 1, countryId: 1, party: 1 } })
          .toArray()
      : Promise.resolve([]),
    uniqueNppIds.length
      ? nppsCollection(db)
          .find({ _id: { $in: uniqueNppIds } }, { projection: { _id: 1, countryId: 1, party: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const charsById = new Map(pmCharacters.map((c) => [`${c.countryId}:${c._id}`, c.party]));
  const nppsById = new Map(pmNpps.map((n) => [`${n.countryId}:${n._id}`, n.party]));
  const parties = new Map<CountryId, string>();

  for (const countryId of countryIdList) {
    const presidential = runtimeTypes.get(countryId) === "presidential";
    const president = presidents.find((row) => row.countryId === countryId);
    const formation = formationsByCountry.get(countryId);
    const legacy = formation ? undefined : parliamentary.find((row) => row.countryId === countryId);
    const key = (id: ObjectId) => `${countryId}:${id}`;
    const characterId =
      headCharacterByCountry.get(countryId) ??
      (presidential ? president?.characterId : (formation?.pmCharacterId ?? legacy?.pmCharacterId));
    const nppId = presidential
      ? (president?.nppId ?? formation?.presidentNppId)
      : (formation?.pmNppId ?? legacy?.pmNppId);
    const party = characterId
      ? (charsById.get(key(characterId)) ?? (presidential ? president?.party : undefined))
      : nppId
        ? nppsById.get(key(nppId))
        : presidential
          ? president?.party
          : undefined;
    if (party) parties.set(countryId, party);
  }
  return parties;
}
