import type { CountryId } from "@/lib/constants/countries";
import { JP_ECONOMY } from "@/lib/countries/jp/economy";
import { US_ECONOMY } from "@/lib/countries/us/economy";
import { UK_ECONOMY } from "@/lib/countries/uk/economy";
import { DE_ECONOMY } from "@/lib/countries/de/economy";
import { CN_ECONOMY } from "@/lib/countries/cn/economy";
import { IE_ECONOMY } from "@/lib/countries/ie/economy";
import { RU_ECONOMY } from "@/lib/countries/ru/economy";
import { DD_ECONOMY } from "@/lib/countries/dd/economy";
import { NG_ECONOMY } from "@/lib/countries/ng/economy";
import { BR_ECONOMY } from "@/lib/countries/br/economy";
import { FR_ECONOMY } from "@/lib/countries/fr/economy";
import { IT_ECONOMY } from "@/lib/countries/it/economy";
import { ES_ECONOMY } from "@/lib/countries/es/economy";
import { SE_ECONOMY } from "@/lib/countries/se/economy";
import { TR_ECONOMY } from "@/lib/countries/tr/economy";
import { GR_ECONOMY } from "@/lib/countries/gr/economy";
import { AT_ECONOMY } from "@/lib/countries/at/economy";
import { FI_ECONOMY } from "@/lib/countries/fi/economy";
import { PL_ECONOMY } from "@/lib/countries/pl/economy";
import { HU_ECONOMY } from "@/lib/countries/hu/economy";
import { RO_ECONOMY } from "@/lib/countries/ro/economy";
import { YU_ECONOMY } from "@/lib/countries/yu/economy";
import { BG_ECONOMY } from "@/lib/countries/bg/economy";
import { CS_ECONOMY } from "@/lib/countries/cs/economy";
import { SCO_ECONOMY } from "@/lib/countries/sco/economy";
import { WAL_ECONOMY } from "@/lib/countries/wal/economy";
import { BLR_ECONOMY } from "@/lib/countries/blr/economy";
import { UKR_ECONOMY } from "@/lib/countries/ukr/economy";
import { BAL_ECONOMY } from "@/lib/countries/bal/economy";
import { CA_ECONOMY } from "@/lib/countries/ca/economy";
import { QC_ECONOMY } from "@/lib/countries/qc/economy";
import { AB_ECONOMY } from "@/lib/countries/ab/economy";
import { RTX_ECONOMY } from "@/lib/countries/rtx/economy";
import { NEN_ECONOMY } from "@/lib/countries/nen/economy";
import { RCA_ECONOMY } from "@/lib/countries/rca/economy";
import { IN_ECONOMY } from "@/lib/countries/in/economy";
import { AU_ECONOMY } from "@/lib/countries/au/economy";
import { KR_ECONOMY } from "@/lib/countries/kr/economy";
import { TW_ECONOMY } from "@/lib/countries/tw/economy";
import { SA_ECONOMY } from "@/lib/countries/sa/economy";
import { IR_ECONOMY } from "@/lib/countries/ir/economy";
import { MX_ECONOMY } from "@/lib/countries/mx/economy";
import { ZA_ECONOMY } from "@/lib/countries/za/economy";
import { AR_ECONOMY } from "@/lib/countries/ar/economy";

/**
 * Mapping from country to the "stateId" used in collections like statePolicies
 * and governorExecutiveOrders for national-scope rows. US uses "federal" by
 * convention; other countries use "{lowercased-id}_national".
 *
 * Single source of truth — duplicated mappings elsewhere should import this.
 */
export const NATIONAL_POLICY_STATE_IDS: Record<CountryId, string> = {
  US: US_ECONOMY.nationalPolicyStateId,
  UK: UK_ECONOMY.nationalPolicyStateId,
  JP: JP_ECONOMY.nationalPolicyStateId,
  DE: DE_ECONOMY.nationalPolicyStateId,
  IE: IE_ECONOMY.nationalPolicyStateId,
  BR: BR_ECONOMY.nationalPolicyStateId,
  CN: CN_ECONOMY.nationalPolicyStateId,
  NG: NG_ECONOMY.nationalPolicyStateId,
  HU: HU_ECONOMY.nationalPolicyStateId,
  PL: PL_ECONOMY.nationalPolicyStateId,
  RO: RO_ECONOMY.nationalPolicyStateId,
  YU: YU_ECONOMY.nationalPolicyStateId,
  BG: BG_ECONOMY.nationalPolicyStateId,
  UKR: UKR_ECONOMY.nationalPolicyStateId,
  BLR: BLR_ECONOMY.nationalPolicyStateId,
  CS: CS_ECONOMY.nationalPolicyStateId,
  BAL: BAL_ECONOMY.nationalPolicyStateId,
  RU: RU_ECONOMY.nationalPolicyStateId,
  FR: FR_ECONOMY.nationalPolicyStateId,
  IT: IT_ECONOMY.nationalPolicyStateId,
  ES: ES_ECONOMY.nationalPolicyStateId,
  SE: SE_ECONOMY.nationalPolicyStateId,
  TR: TR_ECONOMY.nationalPolicyStateId,
  GR: GR_ECONOMY.nationalPolicyStateId,
  AT: AT_ECONOMY.nationalPolicyStateId,
  FI: FI_ECONOMY.nationalPolicyStateId,
  DD: DD_ECONOMY.nationalPolicyStateId,
  SCO: SCO_ECONOMY.nationalPolicyStateId,
  WAL: WAL_ECONOMY.nationalPolicyStateId,
  CA: CA_ECONOMY.nationalPolicyStateId,
  QC: QC_ECONOMY.nationalPolicyStateId,
  AB: AB_ECONOMY.nationalPolicyStateId,
  RTX: RTX_ECONOMY.nationalPolicyStateId,
  NEN: NEN_ECONOMY.nationalPolicyStateId,
  RCA: RCA_ECONOMY.nationalPolicyStateId,
  IN: IN_ECONOMY.nationalPolicyStateId,
  AU: AU_ECONOMY.nationalPolicyStateId,
  KR: KR_ECONOMY.nationalPolicyStateId,
  TW: TW_ECONOMY.nationalPolicyStateId,
  SA: SA_ECONOMY.nationalPolicyStateId,
  IR: IR_ECONOMY.nationalPolicyStateId,
  MX: MX_ECONOMY.nationalPolicyStateId,
  ZA: ZA_ECONOMY.nationalPolicyStateId,
  AR: AR_ECONOMY.nationalPolicyStateId,
};

export function getNationalStateId(countryId: CountryId): string {
  return NATIONAL_POLICY_STATE_IDS[countryId];
}
