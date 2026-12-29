/**
 * Country-agnostic ministerial orders barrel.
 * Routes to the correct per-country order config by countryId.
 */
import type { CountryId } from "./countries";
import type { MinisterialOrderConfig } from "./cabinetMechanicsTypes";
import { DE_MINISTERIAL_ORDERS } from "@/lib/countries/de/cabinet/deCabinetOrders";
import { IE_MINISTERIAL_ORDERS } from "@/lib/countries/ie/cabinet/ieCabinetOrders";
import { JP_MINISTERIAL_ORDERS } from "@/lib/countries/jp/cabinet/orders";
import { UK_MINISTERIAL_ORDERS } from "../countries/uk/cabinet/orders";
import { US_MINISTERIAL_ORDERS } from "@/lib/countries/us/cabinet/orders";
import { CN_MINISTERIAL_ORDERS } from "@/lib/countries/cn/cabinet/cnCabinetOrders";
import { RU_MINISTERIAL_ORDERS } from "@/lib/countries/ru/cabinet/ruCabinetOrders";
import { DD_MINISTERIAL_ORDERS } from "@/lib/countries/dd/cabinet/ddCabinetOrders";
import { SHARED_MINISTERIAL_ORDERS } from "./sharedCabinetPowers";
import { SCO_MINISTERIAL_ORDERS } from "@/lib/countries/sco/data/scoCabinet";
import { WAL_MINISTERIAL_ORDERS } from "@/lib/countries/wal/data/walCabinet";
import { CA_MINISTERIAL_ORDERS } from "@/lib/countries/ca/cabinet/orders";
import { QC_CABINET_SEATS } from "@/lib/countries/qc/data/qcCabinet";
import { AB_CABINET_SEATS } from "@/lib/countries/ab/data/abCabinet";
import { RTX_CABINET_SEATS } from "@/lib/countries/rtx/data/rtxCabinet";
import { NEN_CABINET_SEATS } from "@/lib/countries/nen/data/nenCabinet";
import { RCA_CABINET_SEATS } from "@/lib/countries/rca/data/rcaCabinet";
import { devolvedCabinetOrders } from "./devolvedCabinet";

const { generalSecretary: BLOC_LEADER_ORDERS, ...BLOC_COUNCIL_ORDERS } = DD_MINISTERIAL_ORDERS;
const blocOrders = (leaderSeatId: string): Record<string, MinisterialOrderConfig[]> => ({
  [leaderSeatId]: BLOC_LEADER_ORDERS,
  ...BLOC_COUNCIL_ORDERS,
});

export type { MinisterialOrderConfig } from "./cabinetMechanicsTypes";
export {
  MINISTERIAL_ACTION_CAP,
  MINISTERIAL_ACTION_REGEN_INTERVAL,
  DEFAULT_ORDER_DURATION,
} from "./cabinetMechanicsTypes";

export const ORDERS_BY_COUNTRY: Record<string, Record<string, MinisterialOrderConfig[]>> = {
  DE: DE_MINISTERIAL_ORDERS,
  IE: IE_MINISTERIAL_ORDERS,
  UK: UK_MINISTERIAL_ORDERS,
  US: US_MINISTERIAL_ORDERS,
  JP: JP_MINISTERIAL_ORDERS,
  CN: CN_MINISTERIAL_ORDERS,
  RU: RU_MINISTERIAL_ORDERS,
  DD: DD_MINISTERIAL_ORDERS,
  SCO: SCO_MINISTERIAL_ORDERS,
  WAL: WAL_MINISTERIAL_ORDERS,
  CA: CA_MINISTERIAL_ORDERS,
  QC: devolvedCabinetOrders(QC_CABINET_SEATS),
  AB: devolvedCabinetOrders(AB_CABINET_SEATS),
  RTX: devolvedCabinetOrders(RTX_CABINET_SEATS),
  NEN: devolvedCabinetOrders(NEN_CABINET_SEATS),
  RCA: devolvedCabinetOrders(RCA_CABINET_SEATS),
  CS: blocOrders("generalSecretary"),
  HU: blocOrders("generalSecretary"),
  RO: blocOrders("generalSecretary"),
  BG: blocOrders("generalSecretary"),
  PL: blocOrders("firstSecretary"),
  UKR: blocOrders("firstSecretary"),
  BLR: blocOrders("firstSecretary"),
  BAL: blocOrders("firstSecretary"),
  YU: blocOrders("president"),
  NG: SHARED_MINISTERIAL_ORDERS,
  FR: SHARED_MINISTERIAL_ORDERS,
  IT: SHARED_MINISTERIAL_ORDERS,
  ES: SHARED_MINISTERIAL_ORDERS,
  SE: SHARED_MINISTERIAL_ORDERS,
  TR: SHARED_MINISTERIAL_ORDERS,
  AT: SHARED_MINISTERIAL_ORDERS,
  FI: SHARED_MINISTERIAL_ORDERS,
  GR: SHARED_MINISTERIAL_ORDERS,
  BR: SHARED_MINISTERIAL_ORDERS,
  IN: SHARED_MINISTERIAL_ORDERS,
  AU: SHARED_MINISTERIAL_ORDERS,
  KR: SHARED_MINISTERIAL_ORDERS,
  TW: SHARED_MINISTERIAL_ORDERS,
  SA: SHARED_MINISTERIAL_ORDERS,
  IR: SHARED_MINISTERIAL_ORDERS,
  MX: SHARED_MINISTERIAL_ORDERS,
  ZA: SHARED_MINISTERIAL_ORDERS,
  AR: SHARED_MINISTERIAL_ORDERS,
};

/** Get ministerial orders for a position in a country. */
export function getMinisterialOrders(
  countryId: CountryId | string,
  positionId: string
): MinisterialOrderConfig[] {
  return ORDERS_BY_COUNTRY[countryId]?.[positionId] ?? [];
}
