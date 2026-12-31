/**
 * Country-agnostic cabinet mechanics barrel.
 * Routes to the correct per-country config by countryId.
 *
 * Position definitions live in `./cabinetPositions` and are re-exported here for
 * compatibility. The split matters for the client bundle: a label lookup only
 * needs the positions module, while this barrel carries every country's policy
 * mechanics (~144 KB of source) and should stay behind cabinet office pages.
 */
import type { CountryId } from "./countries";
import type { CabinetPositionMechanics } from "./cabinetMechanicsTypes";
import { UK_CABINET_MECHANICS } from "../countries/uk/cabinet/mechanics";
import { US_CABINET_MECHANICS } from "../countries/us/cabinet/mechanics";
import { JP_CABINET_MECHANICS } from "@/lib/countries/jp/cabinet/mechanics";
import { IE_CABINET_MECHANICS } from "@/lib/countries/ie/cabinet/ieCabinetMechanics";
import { DE_CABINET_MECHANICS } from "@/lib/countries/de/cabinet/deCabinetMechanics";
import { CN_CABINET_MECHANICS } from "../countries/cn/cabinet/cnCabinetMechanics";
import { RU_CABINET_MECHANICS } from "@/lib/countries/ru/cabinet/ruCabinetMechanics";
import { DD_CABINET_MECHANICS } from "./ddCabinetMechanics";
import {
  EASTERN_BLOC_GENERAL_SECRETARY_CABINET_MECHANICS,
  PL_CABINET_MECHANICS,
  YU_CABINET_MECHANICS,
  UNION_REPUBLIC_CABINET_MECHANICS,
} from "./easternBlocCabinet";
import { SCO_CABINET_MECHANICS } from "./scoCabinet";
import { WAL_CABINET_MECHANICS } from "./walCabinet";
import { ECON_COUNTRY_CABINET_MECHANICS, FULL_MINISTRY_MECHANICS } from "./econCountryCabinet";
import { frCabinetMechanics } from "@/lib/countries/fr/cabinet/mechanics";
import { itCabinetMechanics } from "@/lib/countries/it/cabinet/mechanics";
import { trCabinetMechanics } from "@/lib/countries/tr/cabinet/mechanics";
import { inCabinetMechanics } from "@/lib/countries/in/cabinet/mechanics";
import { brCabinetMechanics } from "@/lib/countries/br/cabinet/mechanics";
import { auCabinetMechanics } from "@/lib/countries/au/cabinet/mechanics";
import { krCabinetMechanics } from "@/lib/countries/kr/cabinet/mechanics";
import { twCabinetMechanics } from "@/lib/countries/tw/cabinet/mechanics";
import { saCabinetMechanics } from "@/lib/countries/sa/cabinet/mechanics";
import { irCabinetMechanics } from "@/lib/countries/ir/cabinet/mechanics";
import { mxCabinetMechanics } from "@/lib/countries/mx/cabinet/mechanics";
import { zaCabinetMechanics } from "@/lib/countries/za/cabinet/mechanics";
import { CA_CABINET_MECHANICS } from "@/lib/countries/ca/cabinet/mechanics";
import { QC_CABINET_SEATS } from "@/lib/countries/qc/data/qcCabinet";
import { AB_CABINET_SEATS } from "@/lib/countries/ab/data/abCabinet";
import { RTX_CABINET_SEATS } from "@/lib/countries/rtx/data/rtxCabinet";
import { NEN_CABINET_SEATS } from "@/lib/countries/nen/data/nenCabinet";
import { RCA_CABINET_SEATS } from "@/lib/countries/rca/data/rcaCabinet";
import { devolvedCabinetMechanics } from "@/lib/cabinet/rules/devolvedSeats";

export type { CabinetPositionMechanics } from "./cabinetMechanicsTypes";
export type { CabinetNameBand, CabinetPositionDef } from "./cabinetPositions";
export {
  getCabinetPositions,
  isDirectAppointmentSeat,
  getCabinetCountryIds,
} from "./cabinetPositions";

export const MECHANICS_BY_COUNTRY: Record<string, Record<string, CabinetPositionMechanics>> = {
  UK: UK_CABINET_MECHANICS,
  US: US_CABINET_MECHANICS,
  JP: JP_CABINET_MECHANICS,
  IE: IE_CABINET_MECHANICS,
  DE: DE_CABINET_MECHANICS,
  CN: CN_CABINET_MECHANICS,
  NG: FULL_MINISTRY_MECHANICS,
  RU: RU_CABINET_MECHANICS,
  DD: DD_CABINET_MECHANICS,
  // Eastern bloc Tier-1 — DD/RU Council of Ministers shape (1953 promotion).
  PL: PL_CABINET_MECHANICS,
  CS: EASTERN_BLOC_GENERAL_SECRETARY_CABINET_MECHANICS,
  HU: EASTERN_BLOC_GENERAL_SECRETARY_CABINET_MECHANICS,
  RO: EASTERN_BLOC_GENERAL_SECRETARY_CABINET_MECHANICS,
  BG: EASTERN_BLOC_GENERAL_SECRETARY_CABINET_MECHANICS,
  YU: YU_CABINET_MECHANICS,
  // Union republics — republican First Secretary heads the council (PL shape).
  UKR: UNION_REPUBLIC_CABINET_MECHANICS,
  BLR: UNION_REPUBLIC_CABINET_MECHANICS,
  BAL: UNION_REPUBLIC_CABINET_MECHANICS,
  SCO: SCO_CABINET_MECHANICS,
  WAL: WAL_CABINET_MECHANICS,
  FR: frCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  IT: itCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  ES: ECON_COUNTRY_CABINET_MECHANICS,
  SE: ECON_COUNTRY_CABINET_MECHANICS,
  TR: trCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  AT: ECON_COUNTRY_CABINET_MECHANICS,
  FI: ECON_COUNTRY_CABINET_MECHANICS,
  GR: ECON_COUNTRY_CABINET_MECHANICS,
  BR: brCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  IN: inCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  AU: auCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  KR: krCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  TW: twCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  SA: saCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  IR: irCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  MX: mxCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  ZA: zaCabinetMechanics(ECON_COUNTRY_CABINET_MECHANICS),
  AR: ECON_COUNTRY_CABINET_MECHANICS,
  CA: CA_CABINET_MECHANICS,
  QC: devolvedCabinetMechanics(QC_CABINET_SEATS, UK_CABINET_MECHANICS),
  AB: devolvedCabinetMechanics(AB_CABINET_SEATS, UK_CABINET_MECHANICS),
  RTX: devolvedCabinetMechanics(RTX_CABINET_SEATS, UK_CABINET_MECHANICS),
  NEN: devolvedCabinetMechanics(NEN_CABINET_SEATS, UK_CABINET_MECHANICS),
  RCA: devolvedCabinetMechanics(RCA_CABINET_SEATS, UK_CABINET_MECHANICS),
};

/** Get mechanics for a specific position in a country. Returns undefined if not found. */
export function getCabinetMechanics(
  countryId: CountryId | string,
  positionId: string
): CabinetPositionMechanics | undefined {
  return MECHANICS_BY_COUNTRY[countryId]?.[positionId];
}

/** Get all mechanics for a country. Returns empty object if country has none. */
export function getAllCabinetMechanics(
  countryId: CountryId | string
): Record<string, CabinetPositionMechanics> {
  return MECHANICS_BY_COUNTRY[countryId] ?? {};
}

export { getCabinetPositionGroup, type CabinetGroup } from "./cabinetPositionGroups";
