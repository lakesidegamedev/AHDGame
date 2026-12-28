/**
 * 1991-era national sector weights, per country. Rough percentage-of-GDP
 * allocations across the 17 game sectors, capturing 1991 structure (less
 * tech/finance-heavy than current-era defaults in `sectorSeedWeights.ts`).
 * `getStateSectorWeights1991` selects this bundle for the `1991-default` preset.
 */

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
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";
import type { OperatingSectorType } from "@/lib/constants/corporations";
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

type SectorWeightMap = Partial<Record<OperatingSectorType, number>>;

export const COUNTRY_SECTOR_WEIGHTS_1991: Record<CountryId, SectorWeightMap> = {
  US: US_ECONOMY.sectorWeights.byEra["1991"],
  UK: UK_ECONOMY.sectorWeights.byEra["1991"],
  // Latent - mirrors UK; dedicated SCO weights are not authored.
  SCO: SCO_ECONOMY.sectorWeights.byEra["1991"],
  // Latent - mirrors UK; dedicated WAL weights are not authored.
  WAL: WAL_ECONOMY.sectorWeights.byEra["1991"],
  DE: DE_ECONOMY.sectorWeights.byEra["1991"],
  JP: JP_ECONOMY.sectorWeights.byEra["1991"],
  CN: CN_ECONOMY.sectorWeights.byEra["1991"],
  IE: IE_ECONOMY.sectorWeights.byEra["1991"],
  BR: BR_ECONOMY.sectorWeights.byEra["1991"],
  NG: NG_ECONOMY.sectorWeights.byEra["1991"],
  // Hungary — planned socialist economy.
  HU: HU_ECONOMY.sectorWeights.byEra["1991"],
  // Eastern Bloc planned economies (normalized at read).
  PL: PL_ECONOMY.sectorWeights.byEra["1991"],
  RO: RO_ECONOMY.sectorWeights.byEra["1991"],
  YU: YU_ECONOMY.sectorWeights.byEra["1991"],
  BG: BG_ECONOMY.sectorWeights.byEra["1991"],
  // Ukraine. Post-Soviet shape even in the eras where it is not seeded: the
  // Donbas/Dnieper metallurgical belt and the black-earth grain surplus are the
  // two things that survive every regime change.
  UKR: UKR_ECONOMY.sectorWeights.byEra["1991"],
  BLR: BLR_ECONOMY.sectorWeights.byEra["1991"],
  CS: CS_ECONOMY.sectorWeights.byEra["1991"],
  BAL: BAL_ECONOMY.sectorWeights.byEra["1991"],
  // USSR — command economy: heavy industry, energy/extraction, defense, agriculture.
  RU: RU_ECONOMY.sectorWeights.byEra["1991"],
  FR: FR_ECONOMY.sectorWeights.byEra["1991"],
  IT: IT_ECONOMY.sectorWeights.byEra["1991"],
  ES: ES_ECONOMY.sectorWeights.byEra["1991"],
  SE: SE_ECONOMY.sectorWeights.byEra["1991"],
  GR: GR_ECONOMY.sectorWeights.byEra["1991"],
  AT: AT_ECONOMY.sectorWeights.byEra["1991"],
  FI: FI_ECONOMY.sectorWeights.byEra["1991"],
  TR: TR_ECONOMY.sectorWeights.byEra["1991"],
  DD: DD_ECONOMY.sectorWeights.byEra["1991"],
  CA: CA_ECONOMY.sectorWeights.byEra["1991"],
  QC: QC_ECONOMY.sectorWeights.byEra["1991"],
  AB: AB_ECONOMY.sectorWeights.byEra["1991"],
  RTX: RTX_ECONOMY.sectorWeights.byEra["1991"],
  NEN: NEN_ECONOMY.sectorWeights.byEra["1991"],
  RCA: RCA_ECONOMY.sectorWeights.byEra["1991"],
  IN: IN_ECONOMY.sectorWeights.base,
  AU: AU_ECONOMY.sectorWeights.base,
  KR: KR_ECONOMY.sectorWeights.base,
  TW: TW_ECONOMY.sectorWeights.base,
  SA: SA_ECONOMY.sectorWeights.base,
  IR: IR_ECONOMY.sectorWeights.base,
  MX: MX_ECONOMY.sectorWeights.base,
  ZA: ZA_ECONOMY.sectorWeights.base,
  AR: AR_ECONOMY.sectorWeights.base,
};

/**
 * Returns the 1991 country-level sector weight map.
 * Used by `getStateSectorWeights` when the active preset is `1991-default`.
 */
export function getCountrySectorWeights1991(
  countryId: CountryId
): Record<OperatingSectorType, number> {
  const raw = COUNTRY_SECTOR_WEIGHTS_1991[countryId] ?? {};
  const entries = OPERATING_SECTOR_TYPES.map((t) => [t, raw[t] ?? 0] as const);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (total === 0) {
    const even = 1 / OPERATING_SECTOR_TYPES.length;
    return Object.fromEntries(OPERATING_SECTOR_TYPES.map((t) => [t, even])) as Record<
      OperatingSectorType,
      number
    >;
  }
  return Object.fromEntries(entries.map(([t, v]) => [t, v / total])) as Record<
    OperatingSectorType,
    number
  >;
}
