import type { Db } from "mongodb";
import type { State } from "@/lib/db/types/state";
import {
  OPERATING_SECTOR_TYPES,
  type OperatingSectorType,
  type StateSectorSpecialization,
} from "@/lib/constants/corporations";
import { JP_SECTOR_SPECIALIZATION } from "@/lib/countries/jp/economy";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { isRpRegionId } from "@/lib/world/rp/rpModeManifest";

const US_OVERRIDES: Record<string, StateSectorSpecialization> = {
  AL: { primary: "manufacturing", secondary: "defense" },
  AK: { primary: "energy", secondary: "extraction" },
  AZ: { primary: "technology", secondary: "real_estate" },
  AR: { primary: "agriculture", secondary: "retail" },
  CA: { primary: "technology", secondary: "media" },
  CO: { primary: "technology", secondary: "energy" },
  CT: { primary: "financial", secondary: "healthcare" },
  DE: { primary: "financial", secondary: "chemical_industries" },
  FL: { primary: "real_estate", secondary: "media" },
  GA: { primary: "logistics", secondary: "telecommunications" },
  HI: { primary: "media", secondary: "agriculture" },
  ID: { primary: "agriculture", secondary: "technology" },
  IL: { primary: "financial", secondary: "logistics" },
  IN: { primary: "manufacturing", secondary: "logistics" },
  IA: { primary: "agriculture", secondary: "energy" },
  KS: { primary: "agriculture", secondary: "manufacturing" },
  KY: { primary: "manufacturing", secondary: "logistics" },
  LA: { primary: "energy", secondary: "chemical_industries" },
  ME: { primary: "agriculture", secondary: "healthcare" },
  MD: { primary: "defense", secondary: "healthcare" },
  MA: { primary: "technology", secondary: "healthcare" },
  MI: { primary: "manufacturing", secondary: "logistics" },
  MN: { primary: "healthcare", secondary: "financial" },
  MS: { primary: "agriculture", secondary: "manufacturing" },
  MO: { primary: "logistics", secondary: "agriculture" },
  MT: { primary: "agriculture", secondary: "extraction" },
  NE: { primary: "agriculture", secondary: "financial" },
  NV: { primary: "media", secondary: "real_estate" },
  NH: { primary: "technology", secondary: "financial" },
  NJ: { primary: "chemical_industries", secondary: "telecommunications" },
  NM: { primary: "energy", secondary: "defense" },
  NY: { primary: "financial", secondary: "media" },
  NC: { primary: "financial", secondary: "technology" },
  ND: { primary: "energy", secondary: "agriculture" },
  OH: { primary: "manufacturing", secondary: "healthcare" },
  OK: { primary: "energy", secondary: "agriculture" },
  OR: { primary: "technology", secondary: "agriculture" },
  PA: { primary: "healthcare", secondary: "energy" },
  RI: { primary: "healthcare", secondary: "financial" },
  SC: { primary: "manufacturing", secondary: "logistics" },
  SD: { primary: "financial", secondary: "agriculture" },
  TN: { primary: "healthcare", secondary: "media" },
  TX: { primary: "energy", secondary: "technology" },
  UT: { primary: "technology", secondary: "financial" },
  VT: { primary: "agriculture", secondary: "healthcare" },
  VA: { primary: "defense", secondary: "technology" },
  WA: { primary: "technology", secondary: "logistics" },
  WV: { primary: "extraction", secondary: "energy" },
  WI: { primary: "manufacturing", secondary: "agriculture" },
  WY: { primary: "energy", secondary: "extraction" },
  DC: { primary: "media", secondary: "financial" },
};

const COUNTRY_DEFAULTS: Record<string, StateSectorSpecialization> = {
  US: { primary: "manufacturing", secondary: "retail" },
  UK: { primary: "financial", secondary: "media" },
  JP: JP_SECTOR_SPECIALIZATION,
  DE: { primary: "manufacturing", secondary: "logistics" },
  IE: { primary: "technology", secondary: "financial" },
  BR: { primary: "agriculture", secondary: "energy" },
  CN: { primary: "manufacturing", secondary: "technology" },
  NG: { primary: "energy", secondary: "agriculture" },
  CA: { primary: "energy", secondary: "financial" },
  FR: { primary: "manufacturing", secondary: "media" },
  IT: { primary: "manufacturing", secondary: "real_estate" },
  ES: { primary: "real_estate", secondary: "retail" },
  SE: { primary: "manufacturing", secondary: "technology" },
  TR: { primary: "manufacturing", secondary: "construction" },
  GR: { primary: "real_estate", secondary: "logistics" },
  AT: { primary: "manufacturing", secondary: "real_estate" },
  FI: { primary: "technology", secondary: "manufacturing" },
  PL: { primary: "manufacturing", secondary: "logistics" },
  HU: { primary: "manufacturing", secondary: "technology" },
  RO: { primary: "manufacturing", secondary: "agriculture" },
  BG: { primary: "manufacturing", secondary: "agriculture" },
  RU: { primary: "energy", secondary: "extraction" },
  UKR: { primary: "agriculture", secondary: "manufacturing" },
  IN: { primary: "manufacturing", secondary: "retail" },
  AU: { primary: "extraction", secondary: "agriculture" },
  KR: { primary: "manufacturing", secondary: "technology" },
  TW: { primary: "manufacturing", secondary: "technology" },
  SA: { primary: "extraction", secondary: "energy" },
  IR: { primary: "extraction", secondary: "energy" },
  MX: { primary: "manufacturing", secondary: "retail" },
  ZA: { primary: "extraction", secondary: "financial" },
};

const REGIONAL_OVERRIDES: Record<string, StateSectorSpecialization> = {
  "UK:LON": { primary: "financial", secondary: "media" },
  "UK:SEE": { primary: "technology", secondary: "financial" },
  "UK:SWE": { primary: "technology", secondary: "defense" },
  "UK:EAE": { primary: "technology", secondary: "agriculture" },
  "UK:EMI": { primary: "manufacturing", secondary: "logistics" },
  "UK:WMI": { primary: "manufacturing", secondary: "logistics" },
  "UK:YHU": { primary: "manufacturing", secondary: "logistics" },
  "UK:NWE": { primary: "media", secondary: "manufacturing" },
  "UK:NEE": { primary: "energy", secondary: "manufacturing" },
  "UK:SCO": { primary: "extraction", secondary: "energy" },
  "UK:WAL": { primary: "manufacturing", secondary: "energy" },
  "UK:NIR": { primary: "agriculture", secondary: "manufacturing" },

  "DE:BW": { primary: "manufacturing", secondary: "logistics" },
  "DE:BY": { primary: "manufacturing", secondary: "logistics" },
  "DE:NW": { primary: "manufacturing", secondary: "chemical_industries" },
  "DE:HE": { primary: "financial", secondary: "logistics" },
  "DE:RP": { primary: "chemical_industries", secondary: "manufacturing" },
  "DE:SL": { primary: "manufacturing", secondary: "logistics" },
  "DE:NI": { primary: "manufacturing", secondary: "logistics" },
  "DE:SH": { primary: "energy", secondary: "logistics" },
  "DE:HH": { primary: "logistics", secondary: "financial" },
  "DE:HB": { primary: "logistics", secondary: "manufacturing" },
  "DE:BE": { primary: "technology", secondary: "media" },
  "DE:BB": { primary: "energy", secondary: "agriculture" },
  "DE:MV": { primary: "agriculture", secondary: "energy" },
  "DE:SN": { primary: "technology", secondary: "manufacturing" },
  "DE:ST": { primary: "chemical_industries", secondary: "energy" },
  "DE:TH": { primary: "manufacturing", secondary: "technology" },

  "JP:HOK": { primary: "agriculture", secondary: "energy" },
  "JP:TOH": { primary: "manufacturing", secondary: "energy" },
  "JP:KAN": { primary: "financial", secondary: "technology" },
  "JP:CHU": { primary: "manufacturing", secondary: "logistics" },
  "JP:KNS": { primary: "manufacturing", secondary: "technology" },
  "JP:CGK": { primary: "manufacturing", secondary: "logistics" },
  "JP:SHI": { primary: "agriculture", secondary: "chemical_industries" },
  "JP:KYU": { primary: "manufacturing", secondary: "logistics" },

  "CN:DB": { primary: "manufacturing", secondary: "energy" },
  "CN:HB": { primary: "financial", secondary: "technology" },
  "CN:HD": { primary: "technology", secondary: "manufacturing" },
  "CN:HZ": { primary: "manufacturing", secondary: "agriculture" },
  "CN:HN": { primary: "technology", secondary: "telecommunications" },
  "CN:XN": { primary: "energy", secondary: "agriculture" },
  "CN:XB": { primary: "energy", secondary: "extraction" },

  "IE:DUB": { primary: "technology", secondary: "telecommunications" },
  "IE:KIL": { primary: "real_estate", secondary: "construction" },
  "IE:MID": { primary: "healthcare", secondary: "agriculture" },
  "IE:WEX": { primary: "manufacturing", secondary: "agriculture" },
  "IE:LIM": { primary: "chemical_industries", secondary: "technology" },
  "IE:COR": { primary: "chemical_industries", secondary: "technology" },
  "IE:GAL": { primary: "chemical_industries", secondary: "healthcare" },
  "IE:DON": { primary: "healthcare", secondary: "agriculture" },

  "BR:NORTE": { primary: "extraction", secondary: "agriculture" },
  "BR:NORDESTE": { primary: "energy", secondary: "agriculture" },
  "BR:CENTRO_OESTE": { primary: "agriculture", secondary: "logistics" },
  "BR:SUDESTE": { primary: "financial", secondary: "manufacturing" },
  "BR:SUL": { primary: "agriculture", secondary: "manufacturing" },

  "NG:NORTH_WEST": { primary: "agriculture", secondary: "manufacturing" },
  "NG:NORTH_EAST": { primary: "agriculture", secondary: "energy" },
  "NG:NORTH_CENTRAL": { primary: "agriculture", secondary: "logistics" },
  "NG:SOUTH_WEST": { primary: "technology", secondary: "financial" },
  "NG:SOUTH_SOUTH": { primary: "energy", secondary: "extraction" },
  "NG:SOUTH_EAST": { primary: "manufacturing", secondary: "technology" },

  "FR:FR_IDF": { primary: "financial", secondary: "technology" },
  "FR:FR_NOR": { primary: "manufacturing", secondary: "logistics" },
  "FR:FR_EST": { primary: "manufacturing", secondary: "agriculture" },
  "FR:FR_OUE": { primary: "agriculture", secondary: "manufacturing" },
  "FR:FR_SOU": { primary: "agriculture", secondary: "retail" },
  "FR:FR_ARA": { primary: "manufacturing", secondary: "chemical_industries" },
  "FR:FR_MED": { primary: "healthcare", secondary: "media" },
  "FR:FR_CEN": { primary: "agriculture", secondary: "manufacturing" },

  "IT:IT_NW": { primary: "manufacturing", secondary: "financial" },
  "IT:IT_NE": { primary: "manufacturing", secondary: "technology" },
  "IT:IT_TUS": { primary: "manufacturing", secondary: "media" },
  "IT:IT_LAZ": { primary: "media", secondary: "healthcare" },
  "IT:IT_CAM": { primary: "agriculture", secondary: "retail" },
  "IT:IT_SUD": { primary: "agriculture", secondary: "construction" },
  "IT:IT_SIC": { primary: "agriculture", secondary: "energy" },
  "IT:IT_SAR": { primary: "energy", secondary: "retail" },

  "SE:SE_STH": { primary: "financial", secondary: "technology" },
  "SE:SE_GOT": { primary: "manufacturing", secondary: "technology" },
  "SE:SE_SKA": { primary: "agriculture", secondary: "manufacturing" },
  "SE:SE_EAS": { primary: "manufacturing", secondary: "logistics" },
  "SE:SE_SML": { primary: "manufacturing", secondary: "agriculture" },
  "SE:SE_VML": { primary: "extraction", secondary: "manufacturing" },
  "SE:SE_NOR": { primary: "extraction", secondary: "energy" },
  "SE:SE_UPP": { primary: "technology", secondary: "manufacturing" },

  "TR:TR_IST": { primary: "financial", secondary: "media" },
  "TR:TR_ANK": { primary: "manufacturing", secondary: "defense" },
  "TR:TR_IZM": { primary: "manufacturing", secondary: "agriculture" },
  "TR:TR_MED": { primary: "agriculture", secondary: "media" },
  "TR:TR_BLA": { primary: "extraction", secondary: "energy" },
  "TR:TR_ESA": { primary: "manufacturing", secondary: "extraction" },
  "TR:TR_SEA": { primary: "agriculture", secondary: "energy" },
  "TR:TR_CEN": { primary: "manufacturing", secondary: "agriculture" },

  "RU:CEN": { primary: "financial", secondary: "technology" },
  "RU:NWR": { primary: "logistics", secondary: "technology" },
  "RU:NOR": { primary: "extraction", secondary: "energy" },
  "RU:CBE": { primary: "agriculture", secondary: "manufacturing" },
  "RU:VOL": { primary: "manufacturing", secondary: "energy" },
  "RU:NCA": { primary: "agriculture", secondary: "retail" },
  "RU:URA": { primary: "manufacturing", secondary: "extraction" },
  "RU:WSB": { primary: "energy", secondary: "extraction" },
  "RU:ESB": { primary: "extraction", secondary: "energy" },
  "RU:FEA": { primary: "extraction", secondary: "logistics" },

  "PL:PL_MAZ": { primary: "financial", secondary: "technology" },
  "PL:PL_LOD": { primary: "manufacturing", secondary: "logistics" },
  "PL:PL_MAL": { primary: "technology", secondary: "manufacturing" },
  "PL:PL_SLK": { primary: "extraction", secondary: "manufacturing" },
  "PL:PL_DSL": { primary: "manufacturing", secondary: "technology" },
  "PL:PL_WLK": { primary: "agriculture", secondary: "manufacturing" },
  "PL:PL_POM": { primary: "logistics", secondary: "manufacturing" },
  "PL:PL_EAS": { primary: "agriculture", secondary: "retail" },

  "CA:CA_ON": { primary: "financial", secondary: "manufacturing" },
  "CA:CA_QC": { primary: "manufacturing", secondary: "technology" },
  "CA:CA_BC": { primary: "real_estate", secondary: "extraction" },
  "CA:CA_AB": { primary: "energy", secondary: "extraction" },
  "CA:CA_SK": { primary: "agriculture", secondary: "extraction" },
  "CA:CA_MB": { primary: "agriculture", secondary: "manufacturing" },
  "CA:CA_NS": { primary: "healthcare", secondary: "logistics" },
  "CA:CA_NB": { primary: "agriculture", secondary: "logistics" },
  "CA:CA_NL": { primary: "energy", secondary: "extraction" },
  "CA:CA_PE": { primary: "agriculture", secondary: "retail" },
  "CA:CA_YT": { primary: "extraction", secondary: "energy" },
  "CA:CA_NT": { primary: "extraction", secondary: "energy" },
  "CA:CA_NU": { primary: "extraction", secondary: "logistics" },

  "UKR:UKR_KYI": { primary: "technology", secondary: "financial" },
  "UKR:UKR_WES": { primary: "agriculture", secondary: "manufacturing" },
  "UKR:UKR_POD": { primary: "agriculture", secondary: "logistics" },
  "UKR:UKR_DON": { primary: "extraction", secondary: "manufacturing" },
  "UKR:UKR_DNI": { primary: "manufacturing", secondary: "extraction" },
  "UKR:UKR_SOU": { primary: "agriculture", secondary: "logistics" },

  "IN:IN_NOR": { primary: "agriculture", secondary: "manufacturing" },
  "IN:IN_WES": { primary: "financial", secondary: "manufacturing" },
  "IN:IN_SOU": { primary: "technology", secondary: "manufacturing" },
  "IN:IN_EAS": { primary: "extraction", secondary: "manufacturing" },
  "IN:IN_CEN": { primary: "extraction", secondary: "agriculture" },
  "IN:IN_NE": { primary: "energy", secondary: "agriculture" },

  "AU:AU_NSW": { primary: "financial", secondary: "technology" },
  "AU:AU_VIC": { primary: "financial", secondary: "healthcare" },
  "AU:AU_QLD": { primary: "extraction", secondary: "agriculture" },
  "AU:AU_WA": { primary: "extraction", secondary: "energy" },
  "AU:AU_SA": { primary: "extraction", secondary: "manufacturing" },
  "AU:AU_TAS": { primary: "extraction", secondary: "agriculture" },
  "AU:AU_ACT": { primary: "technology", secondary: "financial" },
  "AU:AU_NT": { primary: "extraction", secondary: "energy" },

  "KR:KR_SEO": { primary: "financial", secondary: "technology" },
  "KR:KR_GYE": { primary: "manufacturing", secondary: "technology" },
  "KR:KR_BUS": { primary: "manufacturing", secondary: "logistics" },
  "KR:KR_JEO": { primary: "agriculture", secondary: "manufacturing" },
  "KR:KR_CHU": { primary: "technology", secondary: "manufacturing" },
  "KR:KR_GAN": { primary: "healthcare", secondary: "energy" },

  "TW:TW_NOR": { primary: "technology", secondary: "financial" },
  "TW:TW_CEN": { primary: "manufacturing", secondary: "agriculture" },
  "TW:TW_SOU": { primary: "manufacturing", secondary: "extraction" },
  "TW:TW_EAS": { primary: "agriculture", secondary: "healthcare" },
  "TW:TW_OFF": { primary: "logistics", secondary: "retail" },

  "SA:SA_RIY": { primary: "financial", secondary: "technology" },
  "SA:SA_EAS": { primary: "extraction", secondary: "energy" },
  "SA:SA_MEK": { primary: "logistics", secondary: "extraction" },
  "SA:SA_MAD": { primary: "manufacturing", secondary: "extraction" },
  "SA:SA_NOR": { primary: "energy", secondary: "construction" },

  "IR:IR_TEH": { primary: "financial", secondary: "manufacturing" },
  "IR:IR_KHU": { primary: "extraction", secondary: "chemical_industries" },
  "IR:IR_ISF": { primary: "manufacturing", secondary: "extraction" },
  "IR:IR_KHO": { primary: "agriculture", secondary: "extraction" },
  "IR:IR_AZE": { primary: "agriculture", secondary: "logistics" },

  "MX:MX_CEN": { primary: "financial", secondary: "manufacturing" },
  "MX:MX_NOR": { primary: "manufacturing", secondary: "extraction" },
  "MX:MX_OCC": { primary: "manufacturing", secondary: "agriculture" },
  "MX:MX_SUR": { primary: "agriculture", secondary: "extraction" },
  "MX:MX_PEN": { primary: "energy", secondary: "retail" },

  "ZA:ZA_GAU": { primary: "financial", secondary: "manufacturing" },
  "ZA:ZA_WCP": { primary: "agriculture", secondary: "logistics" },
  "ZA:ZA_KZN": { primary: "manufacturing", secondary: "logistics" },
  "ZA:ZA_ECP": { primary: "manufacturing", secondary: "agriculture" },
  "ZA:ZA_NOR": { primary: "extraction", secondary: "energy" },
};

function rotateFallback(stateId: string): StateSectorSpecialization {
  const chars = [...stateId];
  const hash = chars.reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const primary = OPERATING_SECTOR_TYPES[hash % OPERATING_SECTOR_TYPES.length];
  let secondary = OPERATING_SECTOR_TYPES[(hash + 5) % OPERATING_SECTOR_TYPES.length];
  if (secondary === primary)
    secondary = OPERATING_SECTOR_TYPES[(hash + 6) % OPERATING_SECTOR_TYPES.length];
  return { primary, secondary };
}

function byKeyword(state: State): StateSectorSpecialization | null {
  const haystack = `${state._id} ${state.name} ${state.region}`.toLowerCase();
  const match = (terms: string[]) => terms.some((term) => haystack.includes(term));

  if (match(["london", "new york", "tokyo", "frankfurt"])) {
    return { primary: "financial", secondary: "media" };
  }
  if (match(["bavaria", "baden", "aichi", "osaka", "são paulo", "sao paulo"])) {
    return { primary: "manufacturing", secondary: "logistics" };
  }
  if (match(["texas", "alberta", "hokkaido", "rheinland", "north sea", "northeast"])) {
    return { primary: "energy", secondary: "extraction" };
  }
  if (match(["california", "washington", "berlin", "leinster", "shanghai", "beijing"])) {
    return { primary: "technology", secondary: "media" };
  }
  if (match(["midwest", "plains", "wales", "scotland", "ireland", "rural"])) {
    return { primary: "agriculture", secondary: "energy" };
  }
  if (match(["south", "southeast", "northern ireland", "kyushu"])) {
    return { primary: "manufacturing", secondary: "logistics" };
  }
  if (match(["west", "mountain", "northwest"])) {
    return { primary: "technology", secondary: "real_estate" };
  }
  return null;
}

export function inferStateSectorSpecialization(state: State): StateSectorSpecialization {
  if (countryHasFeature("usAdmin", state.countryId) && US_OVERRIDES[state._id])
    return US_OVERRIDES[state._id];
  const explicit = REGIONAL_OVERRIDES[`${state.countryId}:${state._id}`];
  if (explicit) return explicit;
  return byKeyword(state) ?? COUNTRY_DEFAULTS[state.countryId] ?? rotateFallback(state._id);
}

export async function seedStateSectorSpecializations(
  db: Db,
  reset: boolean,
  log: (msg: string) => void
) {
  if (reset) {
    // Preserve GDP-weighted specializations that applyRpRegionRollup computed for macro-regions.
    const rpRegionIds = (
      await statesCollection(db)
        .find({}, { projection: { _id: 1 } })
        .toArray()
    )
      .map((s) => String(s._id))
      .filter((id) => isRpRegionId(id));
    await statesCollection(db).updateMany(
      rpRegionIds.length > 0 ? { _id: { $nin: rpRegionIds } } : {},
      { $unset: { sectorSpecializations: "" } }
    );
  }

  const states = await statesCollection(db).find({}).toArray();
  if (states.length === 0) {
    log("seedStateSectorSpecializations: no states found - run regional seeders first");
    return;
  }

  const now = new Date();
  const ops = states
    .filter(
      (state) =>
        !(
          isRpRegionId(String(state._id)) &&
          state.sectorSpecializations?.primary &&
          state.sectorSpecializations?.secondary
        )
    )
    .map((state) => {
      const specialization = inferStateSectorSpecialization(state);
      return {
        updateOne: {
          filter: { _id: state._id },
          update: {
            $set: {
              "sectorSpecializations.primary": specialization.primary,
              "sectorSpecializations.secondary": specialization.secondary,
              "sectorSpecializations.updatedAt": now,
            },
          },
        },
      };
    });

  if (ops.length > 0) await statesCollection(db).bulkWrite(ops);

  const byPrimary = new Map<OperatingSectorType, number>();
  for (const state of states) {
    const primary = inferStateSectorSpecialization(state).primary;
    byPrimary.set(primary, (byPrimary.get(primary) ?? 0) + 1);
  }
  const summary = [...byPrimary.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sector, count]) => `${sector}:${count}`)
    .join(", ");

  log(`Seeded sector specializations for ${states.length} states/regions (${summary})`);
}
