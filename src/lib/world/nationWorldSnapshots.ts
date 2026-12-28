/**
 * Live executive + lower-chamber plurality data for the /world nation cards.
 * Kept in lib so the world page can call it from a server component without self-HTTP.
 */
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId, isParliamentarySystem } from "@/lib/constants/countries";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { getHouseComposition } from "@/lib/congress/houseComposition";
import { getPartyMap } from "@/lib/db/partyMap";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import {
  tallySeatsByParty,
  tallySeatsByPartyForCountries,
  getLargestParty,
} from "@/lib/turn/parliamentaryGovernment";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";

export type NationExecutiveSnapshot = {
  name: string;
  avatarUrl: string | null;
  borderKey: string | null;
  tintColor: string | null;
  isNpp: boolean;
  sequentialId: number | null;
  nppSequentialId: number | null;
  isVacant: boolean;
};

export type NationLegislaturePartySnapshot = {
  /** Sequential ID string — matches PartyLogo / party routes */
  partySequentialId: string;
  partyName: string;
  partyColor: string;
};

export type NationWorldSnapshot = {
  executive: NationExecutiveSnapshot;
  legislatureParty: NationLegislaturePartySnapshot | null;
};

const VACANT_EXECUTIVE: NationExecutiveSnapshot = {
  name: "Vacant",
  avatarUrl: null,
  borderKey: null,
  tintColor: null,
  isNpp: false,
  sequentialId: null,
  nppSequentialId: null,
  isVacant: true,
};

async function resolvePresidentExecutive(
  db: Db,
  countryId: CountryId = "US"
): Promise<NationExecutiveSnapshot> {
  const official = await electedOfficialsCollection(db).findOne({
    countryId,
    officeType: "president",
  });
  if (!official?.characterId && !(official?.isNPP && official.nppId)) {
    return VACANT_EXECUTIVE;
  }

  if (official.characterId) {
    const char = await charactersCollection(db).findOne({ _id: official.characterId });
    if (char) {
      return {
        name: char.name,
        avatarUrl: char.avatarUrl ?? null,
        borderKey: char.borderKey ?? null,
        tintColor: char.tintColor ?? null,
        isNpp: false,
        sequentialId: char.sequentialId ?? null,
        nppSequentialId: null,
        isVacant: false,
      };
    }
  }

  if (official.isNPP && official.nppId) {
    const npp = await nppsCollection(db).findOne({ _id: official.nppId });
    if (npp) {
      return {
        name: npp.name,
        avatarUrl: npp.avatarUrl ?? null,
        borderKey: npp.borderKey ?? null,
        tintColor: npp.tintColor ?? null,
        isNpp: true,
        sequentialId: null,
        nppSequentialId: npp.sequentialId ?? null,
        isVacant: false,
      };
    }
  }

  return VACANT_EXECUTIVE;
}

async function resolveParliamentaryExecutive(
  db: Db,
  countryId: CountryId,
  /** Already-loaded formation doc, so the caller does not read it twice. */
  govDoc?: GovernmentFormation | null
): Promise<NationExecutiveSnapshot> {
  const gov =
    govDoc !== undefined
      ? govDoc
      : await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (gov?.pmCharacterId) {
    const char = await charactersCollection(db).findOne(
      { _id: gov.pmCharacterId },
      { projection: { name: 1, avatarUrl: 1, borderKey: 1, tintColor: 1, sequentialId: 1 } }
    );
    if (char) {
      return {
        name: gov.pmName ?? char.name,
        avatarUrl: char.avatarUrl ?? null,
        borderKey: char.borderKey ?? null,
        tintColor: char.tintColor ?? null,
        isNpp: false,
        sequentialId: char.sequentialId ?? null,
        nppSequentialId: null,
        isVacant: false,
      };
    }
    return { ...VACANT_EXECUTIVE, name: gov.pmName ?? "Vacant" };
  }

  if (gov?.pmNppId) {
    const npp = await nppsCollection(db).findOne(
      { _id: gov.pmNppId },
      { projection: { name: 1, avatarUrl: 1, borderKey: 1, tintColor: 1, sequentialId: 1 } }
    );
    if (npp) {
      return {
        name: gov.pmName ?? npp.name,
        avatarUrl: npp.avatarUrl ?? null,
        borderKey: npp.borderKey ?? null,
        tintColor: npp.tintColor ?? null,
        isNpp: true,
        sequentialId: null,
        nppSequentialId: npp.sequentialId ?? null,
        isVacant: false,
      };
    }
  }

  if (gov?.pmName) {
    return { ...VACANT_EXECUTIVE, name: gov.pmName, isVacant: false };
  }

  return VACANT_EXECUTIVE;
}

async function legislaturePartyFromSequentialId(
  db: Db,
  countryId: CountryId,
  partySequentialId: string | null
): Promise<NationLegislaturePartySnapshot | null> {
  if (!partySequentialId || partySequentialId === "__vacant__") return null;
  if (partySequentialId === "independent") {
    return {
      partySequentialId: "independent",
      partyName: "Independent",
      partyColor: "#9CA3AF",
    };
  }
  const party = await findPartyBySequentialId(db, partySequentialId, countryId);
  if (!party) return null;
  return {
    partySequentialId: String(party.sequentialId),
    partyName: party.name,
    partyColor: party.color,
  };
}

async function snapshotForCountry(
  db: Db,
  countryId: CountryId,
  /** World preset, threaded in so each country does not re-read gameState. */
  preset?: string,
  /** Lower-chamber seats by party for this country, when the caller tallied them in bulk. */
  seatsByPartyOverride?: Record<string, number>,
  /** This country's government formation when the caller read them in bulk (null: none). */
  govOverride?: GovernmentFormation | null
): Promise<NationWorldSnapshot> {
  const config = COUNTRY_CONFIGS[countryId];
  const usId = COUNTRY_CONFIGS.US.id;

  if (countryId === usId) {
    const [executive, partyMap] = await Promise.all([
      resolvePresidentExecutive(db),
      getPartyMap(db, usId),
    ]);
    const houseComposition = await getHouseComposition(db, partyMap);
    const legislatureParty = await legislaturePartyFromSequentialId(
      db,
      usId,
      houseComposition.majorityParty
    );
    return { executive, legislatureParty };
  }

  if (isParliamentarySystem(config)) {
    const gov =
      govOverride !== undefined
        ? govOverride
        : await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
    const [executive, seatsByParty] = await Promise.all([
      resolveParliamentaryExecutive(db, countryId, gov),
      seatsByPartyOverride ?? tallySeatsByParty(db, countryId, preset),
    ]);

    let legSeq: string | null = null;
    if (gov && gov.status !== "collapsed" && gov.governingPartyId) {
      legSeq = gov.governingPartyId;
    } else {
      legSeq = getLargestParty(seatsByParty);
    }

    const legislatureParty = await legislaturePartyFromSequentialId(db, countryId, legSeq);
    return { executive, legislatureParty };
  }

  const [presidentExec, govDoc] = await Promise.all([
    resolvePresidentExecutive(db, countryId),
    govOverride !== undefined
      ? Promise.resolve(govOverride)
      : getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
  ]);
  const executive = presidentExec.isVacant
    ? await resolveParliamentaryExecutive(db, countryId, govDoc)
    : presidentExec;
  const legislatureParty = await legislaturePartyFromSequentialId(
    db,
    countryId,
    govDoc?.governingPartyId ?? null
  );
  return { executive, legislatureParty };
}

/** Head of government names for background nations, from the same record their country page reads. */
async function loadBackgroundHeadNames(
  db: Db,
  ids: readonly string[]
): Promise<Map<string, string>> {
  const docs = await macroCountriesCollection<{
    entityId: string;
    nationalPolitics?: { head?: { name?: string } };
  }>(db)
    .find(
      { entityId: { $in: [...ids] } },
      { projection: { entityId: 1, "nationalPolitics.head.name": 1 } }
    )
    .toArray();
  return new Map(
    docs.flatMap((doc) =>
      doc.nationalPolitics?.head?.name
        ? [[doc.entityId, doc.nationalPolitics.head.name] as const]
        : []
    )
  );
}

/** Fills a vacant executive from the background head record when one exists. */
export function withBackgroundHead(
  snapshot: NationWorldSnapshot,
  headName: string | undefined
): NationWorldSnapshot {
  if (!snapshot.executive.isVacant || !headName) return snapshot;
  return {
    ...snapshot,
    executive: { ...snapshot.executive, name: headName, isVacant: false },
  };
}

export async function getNationWorldSnapshots(
  db: Db,
  preset?: string
): Promise<Record<CountryId, NationWorldSnapshot>> {
  // Build for every REGISTERED country (COUNTRY_ORDER ∪ runtime-activated SCO/WAL)
  // so a seceded nation's /world card has a snapshot — matching getAllCountryAccess.
  const ids = await getRegisteredCountryIds(db);
  const parliamentaryIds = ids.filter(
    (id) => id !== COUNTRY_CONFIGS.US.id && isParliamentarySystem(COUNTRY_CONFIGS[id])
  );
  // One read each for seats and government formations across every
  // parliamentary country, instead of one per country.
  const [seatsByCountry, formations] = await Promise.all([
    tallySeatsByPartyForCountries(db, parliamentaryIds, preset),
    parliamentaryIds.length > 0
      ? getGovernmentFormationsCollection(db)
          .find({ _id: { $in: parliamentaryIds } })
          .toArray()
      : Promise.resolve([] as GovernmentFormation[]),
  ]);
  const formationByCountry = new Map(formations.map((f) => [f._id as string, f]));
  const headNames = await loadBackgroundHeadNames(db, ids);
  const entries = await Promise.all(
    ids.map(async (id) => {
      const gov = parliamentaryIds.includes(id) ? (formationByCountry.get(id) ?? null) : undefined;
      const snapshot = await snapshotForCountry(db, id, preset, seatsByCountry[id], gov);
      return [id, withBackgroundHead(snapshot, headNames.get(id))] as const;
    })
  );
  return Object.fromEntries(entries) as Record<CountryId, NationWorldSnapshot>;
}
