import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { JP_ECONOMY } from "@/lib/countries/jp/economy";
import { US_ECONOMY } from "@/lib/countries/us/economy";
import { UK_ECONOMY } from "@/lib/countries/uk/economy";
import { DE_ECONOMY } from "@/lib/countries/de/economy";
import { CN_ECONOMY } from "@/lib/countries/cn/economy";
import { IE_ECONOMY } from "@/lib/countries/ie/economy";
import { NG_ECONOMY } from "@/lib/countries/ng/economy";
import { BR_ECONOMY } from "@/lib/countries/br/economy";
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
 * Per-country default strategic sectors (spec §6.3). Designating a sector type
 * strategic arms the strategic nationalization trigger for corps operating in it.
 * Flavored to each economy; tunable. Countries absent here seed no defaults.
 */
export const DEFAULT_STRATEGIC_SECTORS: Partial<Record<CountryId, OperatingSectorType[]>> = {
  US: US_ECONOMY.strategicSectors,
  UK: UK_ECONOMY.strategicSectors,
  DE: DE_ECONOMY.strategicSectors,
  JP: JP_ECONOMY.strategicSectors,
  CN: CN_ECONOMY.strategicSectors,
  IE: IE_ECONOMY.strategicSectors,
  CA: CA_ECONOMY.strategicSectors,
  QC: QC_ECONOMY.strategicSectors,
  AB: AB_ECONOMY.strategicSectors,
  RTX: RTX_ECONOMY.strategicSectors,
  NEN: NEN_ECONOMY.strategicSectors,
  RCA: RCA_ECONOMY.strategicSectors,
  BR: BR_ECONOMY.strategicSectors,
  NG: NG_ECONOMY.strategicSectors,
  IN: IN_ECONOMY.strategicSectors,
  AU: AU_ECONOMY.strategicSectors,
  KR: KR_ECONOMY.strategicSectors,
  TW: TW_ECONOMY.strategicSectors,
  SA: SA_ECONOMY.strategicSectors,
  IR: IR_ECONOMY.strategicSectors,
  MX: MX_ECONOMY.strategicSectors,
  ZA: ZA_ECONOMY.strategicSectors,
  AR: AR_ECONOMY.strategicSectors,
};
