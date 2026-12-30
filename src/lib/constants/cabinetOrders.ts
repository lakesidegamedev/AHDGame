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
import { FR_MINISTERIAL_ORDERS } from "@/lib/countries/fr/cabinet/orders";
import { IT_MINISTERIAL_ORDERS } from "@/lib/countries/it/cabinet/orders";
import { TR_MINISTERIAL_ORDERS } from "@/lib/countries/tr/cabinet/orders";
import { IN_MINISTERIAL_ORDERS } from "@/lib/countries/in/cabinet/orders";
import { BR_MINISTERIAL_ORDERS } from "@/lib/countries/br/cabinet/orders";
import { AU_MINISTERIAL_ORDERS } from "@/lib/countries/au/cabinet/orders";
import { KR_MINISTERIAL_ORDERS } from "@/lib/countries/kr/cabinet/orders";
import { TW_MINISTERIAL_ORDERS } from "@/lib/countries/tw/cabinet/orders";
import { SA_MINISTERIAL_ORDERS } from "@/lib/countries/sa/cabinet/orders";
import { IR_MINISTERIAL_ORDERS } from "@/lib/countries/ir/cabinet/orders";
import { MX_MINISTERIAL_ORDERS } from "@/lib/countries/mx/cabinet/orders";
import { ZA_MINISTERIAL_ORDERS } from "@/lib/countries/za/cabinet/orders";
import { SCO_MINISTERIAL_ORDERS } from "./scoCabinet";
import { WAL_MINISTERIAL_ORDERS } from "./walCabinet";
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
  FR: FR_MINISTERIAL_ORDERS,
  IT: IT_MINISTERIAL_ORDERS,
  ES: SHARED_MINISTERIAL_ORDERS,
  SE: SHARED_MINISTERIAL_ORDERS,
  TR: TR_MINISTERIAL_ORDERS,
  AT: SHARED_MINISTERIAL_ORDERS,
  FI: SHARED_MINISTERIAL_ORDERS,
  GR: SHARED_MINISTERIAL_ORDERS,
  BR: BR_MINISTERIAL_ORDERS,
  IN: IN_MINISTERIAL_ORDERS,
  AU: AU_MINISTERIAL_ORDERS,
  KR: KR_MINISTERIAL_ORDERS,
  TW: TW_MINISTERIAL_ORDERS,
  SA: SA_MINISTERIAL_ORDERS,
  IR: IR_MINISTERIAL_ORDERS,
  MX: MX_MINISTERIAL_ORDERS,
  ZA: ZA_MINISTERIAL_ORDERS,
  AR: SHARED_MINISTERIAL_ORDERS,
};

/** Get ministerial orders for a position in a country. */
export function getMinisterialOrders(
  countryId: CountryId | string,
  positionId: string
): MinisterialOrderConfig[] {
  return ORDERS_BY_COUNTRY[countryId]?.[positionId] ?? [];
}
