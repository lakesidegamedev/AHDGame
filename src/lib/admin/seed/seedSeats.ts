import type { Db } from "mongodb";
import type { Seat } from "@/lib/db/types/seat";
import type { CountryId } from "@/lib/constants/countries";
import { buildSeatId, getLocalRegionId } from "@/lib/seats/seatId";
import { SENATE_CLASSES, getCnPeoplesCongressSeats } from "@/lib/constants";
import {
  STATE_IDS,
  DE_WAHLKREIS_SEATS,
  getHouseSeats,
  getUkCommonsSeats,
  getJpShugiinSeats,
  getJpSangiinSeats,
  getJpSangiinClassSeats,
} from "@/lib/constants/states";
import { brRegions } from "@/lib/countries/br/data/brRegions";
import { ngRegions } from "@/lib/countries/ng/data/ngRegions";
import { cnRegions } from "@/lib/countries/cn/data/cnRegions";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { TERRITORY_ADMISSIONS } from "@/lib/elections/statehoodAdmission";
import { JP_GEOGRAPHY } from "@/lib/countries/jp/geography";
import { UK_GEOGRAPHY } from "@/lib/countries/uk/geography";
import { DE_GEOGRAPHY } from "@/lib/countries/de/geography";
import { CN_GEOGRAPHY } from "@/lib/countries/cn/geography";
import { IE_GEOGRAPHY } from "@/lib/countries/ie/geography";
import { NG_GEOGRAPHY } from "@/lib/countries/ng/geography";
import { BR_GEOGRAPHY } from "@/lib/countries/br/geography";
import { IE_LOCAL_COUNCIL_SEATS } from "@/lib/countries/ie/data/ieLocalCouncilSeats";
import { US_STATE_NAMES } from "@/lib/countries/us/data/usStateNames";
import { CA_REGION_NAMES } from "@/lib/countries/ca/geographyFacts";
import { CA_COMMONS_SEATS_PER_REGION } from "@/lib/countries/ca/data/caRegions2027";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { seatsCollection } from "@/lib/db/repositories/seats";

// State name lookup for display names
const STATE_NAMES = US_STATE_NAMES;

/**
 * The United Kingdom's region names, forwarded to its country folder, where they
 * are DERIVED from `UK_REGIONS` rather than written out a second time.
 */

export const REGION_NAME_MAPS: Partial<Record<CountryId, Record<string, string>>> = {
  UK: UK_GEOGRAPHY.regionNames,
  JP: JP_GEOGRAPHY.regionNames,
  DE: DE_GEOGRAPHY.regionNames,
  BR: BR_GEOGRAPHY.regionNames,
  NG: NG_GEOGRAPHY.regionNames,
  CN: CN_GEOGRAPHY.regionNames,
  IE: IE_GEOGRAPHY.regionNames,
  CA: CA_REGION_NAMES,
};

function getStateName(state: string, ctryId: CountryId): string {
  const regionMap = REGION_NAME_MAPS[ctryId];
  if (regionMap) return regionMap[state] ?? state;
  return STATE_NAMES[state] ?? state;
}

function getElectionTypeLabel(electionType: string): string {
  switch (electionType) {
    case "senate":
      return "Senate";
    case "house":
      return "House";
    case "governor":
      return "Governor";
    case "stateSenate":
      return "State Senate";
    case "president":
      return "President";
    case "commons":
    case "caCommons":
      return "Commons";
    case "shugiin":
      return "Shugiin";
    case "sangiin":
      return "Sangiin";
    case "primeMinister":
      return "Prime Minister";
    case "bundestag":
      return "Bundestag";
    case "landtag":
      return "Landtag";
    case "chamber":
      return "Chamber";
    case "npcDelegate":
      return "NPC Delegates";
    case "peoplesCongress":
      return "People's Congress";
    case "dail":
      return "Dáil";
    case "seanad":
      return "Seanad";
    case "localCouncil":
      return "Local Council";
    default:
      return electionType;
  }
}

// IE per-region mayoral labels for the recycled `governor` electionType
// (Cathaoirleach). Mirrors the per-region branching in
// `getRegionalBillAssentTitleForState` and `getRegionalExecutive` so the
// admin/seat-listing surfaces carry the same labels players see.
function ieGovernorLabelForRegion(stateId: string): string {
  switch (stateId.toUpperCase()) {
    case "DUB":
      return "Lord Mayor of Dublin";
    case "COR":
      return "Lord Mayor of Cork";
    case "LIM":
      return "Mayor of Limerick";
    case "GAL":
      return "Mayor of Galway";
    default:
      return "Cathaoirleach";
  }
}

function buildDisplayName(
  countryId: CountryId,
  electionType: string,
  state: string,
  senateClass?: number
): string {
  if (electionType === "president") {
    return "U.S. President";
  }
  if (countryHasFeature("ieAdmin", countryId) && electionType === "governor") {
    const stateName = getStateName(state, countryId);
    return `${stateName} — ${ieGovernorLabelForRegion(state)}`;
  }
  const stateName = getStateName(state, countryId);
  const typeLabel = getElectionTypeLabel(electionType);
  if (senateClass) {
    return `${stateName} ${typeLabel} (Class ${senateClass})`;
  }
  return `${stateName} ${typeLabel}`;
}

function buildShortName(
  countryId: CountryId,
  electionType: string,
  state: string,
  senateClass?: number
): string {
  if (electionType === "president") {
    return "President";
  }
  // For IE Cathaoirleach (recycled `governor`), use a 3-letter "Cth" tag
  // so the seat-listing short form reads "DUB Cth" rather than "DUB Gov".
  if (countryHasFeature("ieAdmin", countryId) && electionType === "governor") {
    const localRegion = getLocalRegionId(state, countryId);
    return `${localRegion} Cth`;
  }
  const localRegion = getLocalRegionId(state, countryId);
  const shortType =
    electionType === "stateSenate"
      ? "StateSen"
      : electionType === "bundestag"
        ? "Btg"
        : electionType === "landtag"
          ? "Ltg"
          : electionType === "npcDelegate"
            ? "NPC"
            : electionType === "peoplesCongress"
              ? "PPC"
              : electionType === "localCouncil"
                ? "LC"
                : electionType.charAt(0).toUpperCase() + electionType.slice(1, 3);
  if (senateClass) {
    return `${localRegion} ${shortType}-${senateClass}`;
  }
  return `${localRegion} ${shortType}`;
}

/**
 * Every seat a single US state elects: House delegation, both Senate classes,
 * Governor and State Senate.
 *
 * Extracted so mid-game statehood admission creates exactly the same seat rows
 * a bootstrap would. `seedSeats` only runs at bootstrap/reset, so without a
 * shared builder an admitted state would hold elections against seats that do
 * not exist, and the two definitions would drift.
 */
export function buildUsStateSeats(stateId: string, houseSeats: number, now: Date): Seat[] {
  const seats: Seat[] = [];

  seats.push({
    _id: buildSeatId("US", "house", stateId),
    countryId: "US",
    electionType: "house",
    state: stateId,
    totalSeats: houseSeats,
    displayName: buildDisplayName("US", "house", stateId),
    shortName: buildShortName("US", "house", stateId),
    createdAt: now,
    updatedAt: now,
  });

  const classes = SENATE_CLASSES[stateId] ?? [1, 2];
  for (const cls of classes as (1 | 2 | 3)[]) {
    seats.push({
      _id: buildSeatId("US", "senate", stateId, cls),
      countryId: "US",
      electionType: "senate",
      state: stateId,
      senateClass: cls,
      displayName: buildDisplayName("US", "senate", stateId, cls),
      shortName: buildShortName("US", "senate", stateId, cls),
      createdAt: now,
      updatedAt: now,
    });
  }

  seats.push({
    _id: buildSeatId("US", "governor", stateId),
    countryId: "US",
    electionType: "governor",
    state: stateId,
    displayName: buildDisplayName("US", "governor", stateId),
    shortName: buildShortName("US", "governor", stateId),
    createdAt: now,
    updatedAt: now,
  });

  seats.push({
    _id: buildSeatId("US", "stateSenate", stateId),
    countryId: "US",
    electionType: "stateSenate",
    state: stateId,
    displayName: buildDisplayName("US", "stateSenate", stateId),
    shortName: buildShortName("US", "stateSenate", stateId),
    createdAt: now,
    updatedAt: now,
  });

  return seats;
}

/**
 * The sole elected office in an unadmitted US territory. Territorial governors
 * are deliberately represented by the existing governor election family, so
 * candidacy, election resolution, and executive powers use the established
 * path. House, Senate, and state-Senate seats are only added on admission by
 * {@link buildUsStateSeats}.
 */
export function buildUsTerritorialGovernorSeat(stateId: string, now: Date): Seat {
  const stateName = getStateName(stateId, "US");
  return {
    _id: buildSeatId("US", "governor", stateId),
    countryId: "US",
    electionType: "governor",
    state: stateId,
    displayName: `${stateName} Territorial Governor`,
    shortName: `${getLocalRegionId(stateId, "US")} Terr Gov`,
    createdAt: now,
    updatedAt: now,
  };
}

export async function seedSeats(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  regionMode: "full" | "rp" = "full"
): Promise<void> {
  const col = seatsCollection(db);
  const now = new Date();
  // House seat counts per state depend on the preset's apportionment era.
  const houseSeatsByState = getHouseSeats(preset);
  // Commons likewise uses era-specific regional maps for 1953 and 1991.
  const ukCommonsSeatsByRegion = getUkCommonsSeats(preset);
  // Japan's Diet uses era-specific maps: 466/248 in 1953, 512/252 in 1991,
  // and the modern 465/248 after the 1994 reform.
  const jpShugiinSeatsByRegion = getJpShugiinSeats(preset);
  const jpSangiinSeatsByRegion = getJpSangiinSeats(preset);

  // States admitted mid-game are absent from that frozen map, so read their
  // live delegation size off the state docs. Without this a reset of a world
  // that admitted Alaska in 1959 would silently strip its seats back out.
  const admittedHouseSeats = new Map<string, number>();
  const usStateDocs = await statesCollection(db)
    .find<{ _id: string; name?: string; houseDistricts?: number; admittedYear?: number }>(
      { countryId: "US" },
      { projection: { _id: 1, name: 1, houseDistricts: 1, admittedYear: 1 } }
    )
    .toArray();
  for (const s of usStateDocs) {
    if (typeof s.admittedYear === "number") {
      admittedHouseSeats.set(s._id, s.houseDistricts ?? 1);
    }
  }

  if (reset) {
    await col.deleteMany({});
    log("Dropped seats collection");
  } else {
    // Older seeds called Nigeria's lower house "chamber", while its office
    // config, incumbents and elections use "house". Remove those stale keys
    // when an existing world is reseeded, before upserting the canonical ids.
    await col.deleteMany({ countryId: "NG", electionType: "chamber" });
  }

  const seats: Seat[] = [];

  if (regionMode === "rp") {
    type LiveStateRow = {
      _id: string;
      countryId?: string;
      name?: string;
      houseDistricts?: number;
      stateSenateSeats?: number;
    };
    const allLiveStates = await statesCollection(db)
      .find<LiveStateRow>(
        {},
        { projection: { _id: 1, countryId: 1, name: 1, houseDistricts: 1, stateSenateSeats: 1 } }
      )
      .toArray();
    const statesByCountry = new Map<string, LiveStateRow[]>();
    for (const row of allLiveStates) {
      const cid = row.countryId ?? "US";
      const list = statesByCountry.get(cid) ?? [];
      list.push(row);
      statesByCountry.set(cid, list);
    }
    const isSingleRegion = (cid: CountryId): boolean =>
      (statesByCountry.get(cid)?.length ?? 0) === 1;
    const regionLabel = (row: LiveStateRow, cid: CountryId): string =>
      row.name ?? getStateName(row._id, cid);

    // US RP (1A): 1 President + House per live US_* region. No Senate, Governor, or State Senate.
    seats.push({
      _id: buildSeatId("US", "president", "US"),
      countryId: "US",
      electionType: "president",
      state: "US",
      displayName: "U.S. President",
      shortName: "President",
      createdAt: now,
      updatedAt: now,
    });
    for (const row of statesByCountry.get("US") ?? []) {
      const localRegion = getLocalRegionId(row._id, "US");
      seats.push({
        _id: buildSeatId("US", "house", row._id),
        countryId: "US",
        electionType: "house",
        state: row._id,
        totalSeats: row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "US")} House`,
        shortName: `${localRegion} Hou`,
        createdAt: now,
        updatedAt: now,
      });
    }

    // UK RP
    for (const row of statesByCountry.get("UK") ?? []) {
      seats.push({
        _id: buildSeatId("UK", "commons", row._id),
        countryId: "UK",
        electionType: "commons",
        state: row._id,
        totalSeats: ukCommonsSeatsByRegion[row._id] ?? row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "UK")} Commons`,
        shortName: `${getLocalRegionId(row._id, "UK")} Com`,
        createdAt: now,
        updatedAt: now,
      });
    }

    // DE RP (suppress Landtag on single-region DE_ALL)
    const deSingle = isSingleRegion("DE");
    for (const row of statesByCountry.get("DE") ?? []) {
      seats.push({
        _id: buildSeatId("DE", "bundestag", row._id),
        countryId: "DE",
        electionType: "bundestag",
        state: row._id,
        totalSeats: DE_WAHLKREIS_SEATS[row._id] ?? row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "DE")} Bundestag`,
        shortName: `${getLocalRegionId(row._id, "DE")} Btg`,
        createdAt: now,
        updatedAt: now,
      });
      if (!deSingle) {
        seats.push({
          _id: buildSeatId("DE", "landtag", row._id),
          countryId: "DE",
          electionType: "landtag",
          state: row._id,
          totalSeats: row.stateSenateSeats ?? 1,
          displayName: `${regionLabel(row, "DE")} Landtag`,
          shortName: `${getLocalRegionId(row._id, "DE")} Ltg`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // JP RP (suppress Governor on single-region JP_ALL)
    const jpSingle = isSingleRegion("JP");
    for (const row of statesByCountry.get("JP") ?? []) {
      seats.push({
        _id: buildSeatId("JP", "shugiin", row._id),
        countryId: "JP",
        electionType: "shugiin",
        state: row._id,
        totalSeats: jpShugiinSeatsByRegion[row._id] ?? row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "JP")} Shugiin`,
        shortName: `${getLocalRegionId(row._id, "JP")} Shu`,
        createdAt: now,
        updatedAt: now,
      });
      const sangiinTotal = jpSangiinSeatsByRegion[row._id] ?? row.stateSenateSeats ?? 2;
      for (const cls of [1, 2] as const) {
        const clsSeats =
          jpSangiinSeatsByRegion[row._id] != null
            ? getJpSangiinClassSeats(preset, row._id, cls)
            : cls === 1
              ? Math.ceil(sangiinTotal / 2)
              : Math.floor(sangiinTotal / 2);
        seats.push({
          _id: buildSeatId("JP", "sangiin", row._id, cls),
          countryId: "JP",
          electionType: "sangiin",
          state: row._id,
          chamberClass: cls,
          totalSeats: clsSeats,
          displayName: `${regionLabel(row, "JP")} Sangiin (Class ${cls})`,
          shortName: `${getLocalRegionId(row._id, "JP")} San-${cls}`,
          createdAt: now,
          updatedAt: now,
        });
      }
      if (!jpSingle) {
        seats.push({
          _id: buildSeatId("JP", "governor", row._id),
          countryId: "JP",
          electionType: "governor",
          state: row._id,
          totalSeats: 1,
          displayName: `${regionLabel(row, "JP")} Governor`,
          shortName: `${getLocalRegionId(row._id, "JP")} Gov`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // BR RP (suppress Governor on single-region BR_ALL)
    const brSingle = isSingleRegion("BR");
    for (const row of statesByCountry.get("BR") ?? []) {
      seats.push({
        _id: buildSeatId("BR", "chamber", row._id),
        countryId: "BR",
        electionType: "chamber",
        state: row._id,
        totalSeats: row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "BR")} Chamber`,
        shortName: `${getLocalRegionId(row._id, "BR")} Cha`,
        createdAt: now,
        updatedAt: now,
      });
      seats.push({
        _id: buildSeatId("BR", "senate", row._id),
        countryId: "BR",
        electionType: "senate",
        state: row._id,
        totalSeats: row.stateSenateSeats ?? 1,
        displayName: `${regionLabel(row, "BR")} Senate`,
        shortName: `${getLocalRegionId(row._id, "BR")} Sen`,
        createdAt: now,
        updatedAt: now,
      });
      if (!brSingle) {
        seats.push({
          _id: buildSeatId("BR", "governor", row._id),
          countryId: "BR",
          electionType: "governor",
          state: row._id,
          totalSeats: 1,
          displayName: `${regionLabel(row, "BR")} Governor`,
          shortName: `${getLocalRegionId(row._id, "BR")} Gov`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // NG RP (suppress Governor on single-region NG_ALL)
    const ngSingle = isSingleRegion("NG");
    for (const row of statesByCountry.get("NG") ?? []) {
      seats.push({
        _id: buildSeatId("NG", "house", row._id),
        countryId: "NG",
        electionType: "house",
        state: row._id,
        totalSeats: row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "NG")} House`,
        shortName: `${getLocalRegionId(row._id, "NG")} Hou`,
        createdAt: now,
        updatedAt: now,
      });
      seats.push({
        _id: buildSeatId("NG", "senate", row._id),
        countryId: "NG",
        electionType: "senate",
        state: row._id,
        totalSeats: row.stateSenateSeats ?? 1,
        displayName: `${regionLabel(row, "NG")} Senate`,
        shortName: `${getLocalRegionId(row._id, "NG")} Sen`,
        createdAt: now,
        updatedAt: now,
      });
      if (!ngSingle) {
        seats.push({
          _id: buildSeatId("NG", "governor", row._id),
          countryId: "NG",
          electionType: "governor",
          state: row._id,
          totalSeats: 1,
          displayName: `${regionLabel(row, "NG")} Governor`,
          shortName: `${getLocalRegionId(row._id, "NG")} Gov`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    seats.push({
      _id: buildSeatId("NG", "president", "NG"),
      countryId: "NG",
      electionType: "president",
      state: "NG",
      totalSeats: 1,
      displayName: "President of Nigeria",
      shortName: "President",
      createdAt: now,
      updatedAt: now,
    });

    // CA RP
    for (const row of statesByCountry.get("CA") ?? []) {
      const totalSeats = CA_COMMONS_SEATS_PER_REGION[row._id] ?? row.houseDistricts;
      if (!totalSeats) continue;
      seats.push({
        _id: buildSeatId("CA", "caCommons", row._id),
        countryId: "CA",
        electionType: "caCommons",
        state: row._id,
        totalSeats,
        displayName: `${regionLabel(row, "CA")} Commons`,
        shortName: `${row._id.replace(/^CA_/, "")} Com`,
        createdAt: now,
        updatedAt: now,
      });
    }

    // CN RP (suppress Governor on single-region CN_ALL)
    const cnSingle = isSingleRegion("CN");
    const cnPpcTable = getCnPeoplesCongressSeats(preset);
    for (const row of statesByCountry.get("CN") ?? []) {
      seats.push({
        _id: buildSeatId("CN", "npcDelegate", row._id),
        countryId: "CN",
        electionType: "npcDelegate",
        state: row._id,
        totalSeats: row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "CN")} NPC Delegates`,
        shortName: `${getLocalRegionId(row._id, "CN")} NPC`,
        createdAt: now,
        updatedAt: now,
      });
      const ppcSeats = cnPpcTable[row._id] ?? row.stateSenateSeats;
      if (ppcSeats != null && !cnSingle) {
        seats.push({
          _id: buildSeatId("CN", "peoplesCongress", row._id),
          countryId: "CN",
          electionType: "peoplesCongress",
          state: row._id,
          totalSeats: ppcSeats,
          displayName: `${regionLabel(row, "CN")} People's Congress`,
          shortName: `${getLocalRegionId(row._id, "CN")} PPC`,
          createdAt: now,
          updatedAt: now,
        });
      }
      if (!cnSingle) {
        seats.push({
          _id: buildSeatId("CN", "governor", row._id),
          countryId: "CN",
          electionType: "governor",
          state: row._id,
          totalSeats: 1,
          displayName: `${regionLabel(row, "CN")} Governor`,
          shortName: `${getLocalRegionId(row._id, "CN")} Gov`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // IE RP (suppress Cathaoirleach/governor on single-region IE_ALL)
    const ieSingle = isSingleRegion("IE");
    for (const row of statesByCountry.get("IE") ?? []) {
      seats.push({
        _id: buildSeatId("IE", "dail", row._id),
        countryId: "IE",
        electionType: "dail",
        state: row._id,
        totalSeats: row.houseDistricts ?? 1,
        displayName: `${regionLabel(row, "IE")} Dáil`,
        shortName: `${getLocalRegionId(row._id, "IE")} Dai`,
        createdAt: now,
        updatedAt: now,
      });
      seats.push({
        _id: buildSeatId("IE", "seanad", row._id),
        countryId: "IE",
        electionType: "seanad",
        state: row._id,
        totalSeats: row.stateSenateSeats ?? 1,
        displayName: `${regionLabel(row, "IE")} Seanad`,
        shortName: `${getLocalRegionId(row._id, "IE")} Sea`,
        createdAt: now,
        updatedAt: now,
      });
      if (!ieSingle) {
        seats.push({
          _id: buildSeatId("IE", "localCouncil", row._id),
          countryId: "IE",
          electionType: "localCouncil",
          state: row._id,
          totalSeats: IE_LOCAL_COUNCIL_SEATS[row._id] ?? 1,
          displayName: `${regionLabel(row, "IE")} Local Council`,
          shortName: `${getLocalRegionId(row._id, "IE")} LC`,
          createdAt: now,
          updatedAt: now,
        });
        seats.push({
          _id: buildSeatId("IE", "governor", row._id),
          countryId: "IE",
          electionType: "governor",
          state: row._id,
          totalSeats: 1,
          displayName: buildDisplayName("IE", "governor", row._id),
          shortName: buildShortName("IE", "governor", row._id),
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    seats.push({
      _id: buildSeatId("IE", "uachtaran", "IE"),
      countryId: "IE",
      electionType: "uachtaran",
      state: "IE",
      displayName: "Uachtarán na hÉireann",
      shortName: "Uachtarán",
      createdAt: now,
      updatedAt: now,
    });

    const bulkOps = seats.map((seat) => {
      const { _id, ...seatData } = seat;
      return { updateOne: { filter: { _id }, update: { $set: seatData }, upsert: true } };
    });
    const bulkResult = bulkOps.length > 0 ? await col.bulkWrite(bulkOps, { ordered: false }) : null;
    const upserted = bulkResult?.upsertedCount ?? 0;
    await col.createIndex({ countryId: 1, electionType: 1 });
    log(`Seeded ${seats.length} RP seats (${upserted} new, ${seats.length - upserted} updated)`);
    return;
  }

  // US President
  seats.push({
    _id: buildSeatId("US", "president", "US"),
    countryId: "US",
    electionType: "president",
    state: "US",
    displayName: "U.S. President",
    shortName: "President",
    createdAt: now,
    updatedAt: now,
  });

  // US states
  for (const stateId of STATE_IDS) {
    // A US state absent from the active-era apportionment map is a pre-statehood
    // territory in this preset (Alaska/Hawaii under 1953-default). It elects a
    // territorial governor, but no House member, Senators, or State Senate.
    // Once admitted mid-game, a reset retains the full state seat set.
    const seatCount = houseSeatsByState[stateId] ?? admittedHouseSeats.get(stateId);
    if (seatCount != null) {
      seats.push(...buildUsStateSeats(stateId, seatCount, now));
    } else if (TERRITORY_ADMISSIONS.some((territory) => territory.stateId === stateId)) {
      seats.push(buildUsTerritorialGovernorSeat(stateId, now));
    }
  }

  // UK Commons
  for (const regionId of Object.keys(ukCommonsSeatsByRegion)) {
    seats.push({
      _id: buildSeatId("UK", "commons", regionId),
      countryId: "UK",
      electionType: "commons",
      state: regionId,
      totalSeats: ukCommonsSeatsByRegion[regionId],
      displayName: buildDisplayName("UK", "commons", regionId),
      shortName: buildShortName("UK", "commons", regionId),
      createdAt: now,
      updatedAt: now,
    });
  }

  // DE Bundestag
  for (const regionId of Object.keys(DE_WAHLKREIS_SEATS)) {
    seats.push({
      _id: buildSeatId("DE", "bundestag", regionId),
      countryId: "DE",
      electionType: "bundestag",
      state: regionId,
      totalSeats: DE_WAHLKREIS_SEATS[regionId],
      displayName: buildDisplayName("DE", "bundestag", regionId),
      shortName: buildShortName("DE", "bundestag", regionId),
      createdAt: now,
      updatedAt: now,
    });
  }

  // DE Landtag (one seat doc per Bundesland)
  const { deRegions } = await import("@/lib/countries/de/data/deRegions");
  for (const region of deRegions) {
    seats.push({
      _id: buildSeatId("DE", "landtag", region._id),
      countryId: "DE",
      electionType: "landtag",
      state: region._id,
      totalSeats: region.stateSenateSeats ?? 1,
      displayName: buildDisplayName("DE", "landtag", region._id),
      shortName: buildShortName("DE", "landtag", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // JP Shugiin (House of Representatives)
  for (const regionId of Object.keys(jpShugiinSeatsByRegion)) {
    seats.push({
      _id: buildSeatId("JP", "shugiin", regionId),
      countryId: "JP",
      electionType: "shugiin",
      state: regionId,
      totalSeats: jpShugiinSeatsByRegion[regionId],
      displayName: buildDisplayName("JP", "shugiin", regionId),
      shortName: buildShortName("JP", "shugiin", regionId),
      createdAt: now,
      updatedAt: now,
    });
  }

  // JP Sangiin (House of Councillors) — half-elections every 3 game-years; each
  // region gets one Seat per class so Class 1 and Class 2 elections route to
  // distinct seatIds. Total regional seats split with Class 1 = ceil, Class 2 = floor.
  for (const regionId of Object.keys(jpSangiinSeatsByRegion)) {
    for (const cls of [1, 2] as const) {
      seats.push({
        _id: buildSeatId("JP", "sangiin", regionId, cls),
        countryId: "JP",
        electionType: "sangiin",
        state: regionId,
        chamberClass: cls,
        totalSeats: getJpSangiinClassSeats(preset, regionId, cls),
        displayName: buildDisplayName("JP", "sangiin", regionId, cls),
        shortName: buildShortName("JP", "sangiin", regionId, cls),
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // JP Governors
  for (const regionId of Object.keys(jpShugiinSeatsByRegion)) {
    seats.push({
      _id: buildSeatId("JP", "governor", regionId),
      countryId: "JP",
      electionType: "governor",
      state: regionId,
      totalSeats: 1,
      displayName: buildDisplayName("JP", "governor", regionId),
      shortName: buildShortName("JP", "governor", regionId),
      createdAt: now,
      updatedAt: now,
    });
  }

  // BR Chamber of Deputies
  for (const region of brRegions) {
    seats.push({
      _id: buildSeatId("BR", "chamber", region._id),
      countryId: "BR",
      electionType: "chamber",
      state: region._id,
      totalSeats: region.houseDistricts,
      displayName: buildDisplayName("BR", "chamber", region._id),
      shortName: buildShortName("BR", "chamber", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // BR Senate
  for (const region of brRegions) {
    seats.push({
      _id: buildSeatId("BR", "senate", region._id),
      countryId: "BR",
      electionType: "senate",
      state: region._id,
      totalSeats: region.stateSenateSeats,
      displayName: buildDisplayName("BR", "senate", region._id),
      shortName: buildShortName("BR", "senate", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // BR Governors
  for (const region of brRegions) {
    seats.push({
      _id: buildSeatId("BR", "governor", region._id),
      countryId: "BR",
      electionType: "governor",
      state: region._id,
      totalSeats: 1,
      displayName: buildDisplayName("BR", "governor", region._id),
      shortName: buildShortName("BR", "governor", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // NG House of Representatives (the canonical NG office/election type).
  for (const region of ngRegions) {
    seats.push({
      _id: buildSeatId("NG", "house", region._id),
      countryId: "NG",
      electionType: "house",
      state: region._id,
      totalSeats: region.houseDistricts,
      displayName: buildDisplayName("NG", "house", region._id),
      shortName: buildShortName("NG", "house", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // NG Senate
  for (const region of ngRegions) {
    seats.push({
      _id: buildSeatId("NG", "senate", region._id),
      countryId: "NG",
      electionType: "senate",
      state: region._id,
      totalSeats: region.stateSenateSeats,
      displayName: buildDisplayName("NG", "senate", region._id),
      shortName: buildShortName("NG", "senate", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // NG Governors
  for (const region of ngRegions) {
    seats.push({
      _id: buildSeatId("NG", "governor", region._id),
      countryId: "NG",
      electionType: "governor",
      state: region._id,
      totalSeats: 1,
      displayName: buildDisplayName("NG", "governor", region._id),
      shortName: buildShortName("NG", "governor", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // NG President (directly elected, national)
  seats.push({
    _id: buildSeatId("NG", "president", "NG"),
    countryId: "NG",
    electionType: "president",
    state: "NG",
    totalSeats: 1,
    displayName: "President of Nigeria",
    shortName: "President",
    createdAt: now,
    updatedAt: now,
  });

  // Canada's Commons, only in worlds whose roster seeded its regions.
  const caRegionDocs = await statesCollection<Document>(db)
    .find({ countryId: "CA" }, { projection: { _id: 1 } })
    .toArray();
  for (const region of caRegionDocs) {
    const regionId = String(region._id);
    const totalSeats = CA_COMMONS_SEATS_PER_REGION[regionId];
    if (!totalSeats) continue;
    seats.push({
      _id: buildSeatId("CA", "caCommons", regionId),
      countryId: "CA",
      electionType: "caCommons",
      state: regionId,
      totalSeats,
      displayName: buildDisplayName("CA", "caCommons", regionId),
      shortName: `${regionId.replace(/^CA_/, "")} Com`,
      createdAt: now,
      updatedAt: now,
    });
  }

  // CN NPC Delegates
  for (const region of cnRegions) {
    seats.push({
      _id: buildSeatId("CN", "npcDelegate", region._id),
      countryId: "CN",
      electionType: "npcDelegate",
      state: region._id,
      totalSeats: region.houseDistricts,
      displayName: buildDisplayName("CN", "npcDelegate", region._id),
      shortName: buildShortName("CN", "npcDelegate", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // CN Provincial People's Congress (sub-national legislatures)
  for (const region of cnRegions) {
    const ppcSeats = getCnPeoplesCongressSeats(preset)[region._id];
    if (ppcSeats === undefined) continue;
    seats.push({
      _id: buildSeatId("CN", "peoplesCongress", region._id),
      countryId: "CN",
      electionType: "peoplesCongress",
      state: region._id,
      totalSeats: ppcSeats,
      displayName: buildDisplayName("CN", "peoplesCongress", region._id),
      shortName: buildShortName("CN", "peoplesCongress", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // CN Governors (regional executives)
  for (const region of cnRegions) {
    seats.push({
      _id: buildSeatId("CN", "governor", region._id),
      countryId: "CN",
      electionType: "governor",
      state: region._id,
      totalSeats: 1,
      displayName: buildDisplayName("CN", "governor", region._id),
      shortName: buildShortName("CN", "governor", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // IE Dáil
  for (const region of ieRegions) {
    seats.push({
      _id: buildSeatId("IE", "dail", region._id),
      countryId: "IE",
      electionType: "dail",
      state: region._id,
      totalSeats: region.houseDistricts,
      displayName: buildDisplayName("IE", "dail", region._id),
      shortName: buildShortName("IE", "dail", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // IE Seanad
  for (const region of ieRegions) {
    seats.push({
      _id: buildSeatId("IE", "seanad", region._id),
      countryId: "IE",
      electionType: "seanad",
      state: region._id,
      totalSeats: region.stateSenateSeats,
      displayName: buildDisplayName("IE", "seanad", region._id),
      shortName: buildShortName("IE", "seanad", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // IE Uachtarán na hÉireann — single-seat nationwide (directly elected,
  // mirrors the US President seat-doc pattern). state = "IE" matches the
  // election-spawn convention so getSeatIdFromElection resolves correctly.
  seats.push({
    _id: buildSeatId("IE", "uachtaran", "IE"),
    countryId: "IE",
    electionType: "uachtaran",
    state: "IE",
    displayName: "Uachtarán na hÉireann",
    shortName: "Uachtarán",
    createdAt: now,
    updatedAt: now,
  });

  // IE Local Councils (multi-seat per region, PR-STV)
  for (const region of ieRegions) {
    seats.push({
      _id: buildSeatId("IE", "localCouncil", region._id),
      countryId: "IE",
      electionType: "localCouncil",
      state: region._id,
      totalSeats: IE_LOCAL_COUNCIL_SEATS[region._id] ?? 1,
      displayName: buildDisplayName("IE", "localCouncil", region._id),
      shortName: buildShortName("IE", "localCouncil", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // IE Cathaoirleach (single-seat per region, recycled "governor" electionType)
  for (const region of ieRegions) {
    seats.push({
      _id: buildSeatId("IE", "governor", region._id),
      countryId: "IE",
      electionType: "governor",
      state: region._id,
      totalSeats: 1,
      displayName: buildDisplayName("IE", "governor", region._id),
      shortName: buildShortName("IE", "governor", region._id),
      createdAt: now,
      updatedAt: now,
    });
  }

  // Upsert all seats
  let upserted = 0;
  const bulkOps = seats.map((seat) => {
    const { _id, ...seatData } = seat;
    return { updateOne: { filter: { _id }, update: { $set: seatData }, upsert: true } };
  });
  const bulkResult = await col.bulkWrite(bulkOps, { ordered: false });
  upserted = bulkResult.upsertedCount;

  // Create indexes
  await col.createIndex({ countryId: 1, electionType: 1 });

  log(`Seeded ${seats.length} seats (${upserted} new, ${seats.length - upserted} updated)`);
}
