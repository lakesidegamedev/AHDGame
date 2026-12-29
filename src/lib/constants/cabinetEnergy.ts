import { FR_CABINET_SEAT_IDS } from "@/lib/countries/fr/institutionsFacts";
import { IT_CABINET_SEAT_IDS } from "@/lib/countries/it/institutionsFacts";
import { ES_CABINET_SEAT_IDS } from "@/lib/countries/es/institutionsFacts";
import { SE_CABINET_SEAT_IDS } from "@/lib/countries/se/institutionsFacts";
import { TR_CABINET_SEAT_IDS } from "@/lib/countries/tr/institutionsFacts";
import { AT_CABINET_SEAT_IDS } from "@/lib/countries/at/institutionsFacts";
import { FI_CABINET_SEAT_IDS } from "@/lib/countries/fi/institutionsFacts";
import { GR_CABINET_SEAT_IDS } from "@/lib/countries/gr/institutionsFacts";
import { BR_CABINET_SEAT_IDS } from "@/lib/countries/br/institutionsFacts";
import { IN_CABINET_SEAT_IDS } from "@/lib/countries/in/institutionsFacts";
import { AU_CABINET_SEAT_IDS } from "@/lib/countries/au/institutionsFacts";
import { KR_CABINET_SEAT_IDS } from "@/lib/countries/kr/institutionsFacts";
import { TW_CABINET_SEAT_IDS } from "@/lib/countries/tw/institutionsFacts";
import { SA_CABINET_SEAT_IDS } from "@/lib/countries/sa/institutionsFacts";
import { IR_CABINET_SEAT_IDS } from "@/lib/countries/ir/institutionsFacts";
import { MX_CABINET_SEAT_IDS } from "@/lib/countries/mx/institutionsFacts";
import { ZA_CABINET_SEAT_IDS } from "@/lib/countries/za/institutionsFacts";
import { AR_CABINET_SEAT_IDS } from "@/lib/countries/ar/institutionsFacts";
import { NG_CABINET_SEAT_IDS } from "@/lib/countries/ng/institutionsFacts";
import { PL_CABINET_SEAT_IDS } from "@/lib/countries/pl/institutionsFacts";
import { CS_CABINET_SEAT_IDS } from "@/lib/countries/cs/institutionsFacts";
import { HU_CABINET_SEAT_IDS } from "@/lib/countries/hu/institutionsFacts";
import { RO_CABINET_SEAT_IDS } from "@/lib/countries/ro/institutionsFacts";
import { BG_CABINET_SEAT_IDS } from "@/lib/countries/bg/institutionsFacts";
import { YU_CABINET_SEAT_IDS } from "@/lib/countries/yu/institutionsFacts";
import { UKR_CABINET_SEAT_IDS } from "@/lib/countries/ukr/institutionsFacts";
import { BLR_CABINET_SEAT_IDS } from "@/lib/countries/blr/institutionsFacts";
import { BAL_CABINET_SEAT_IDS } from "@/lib/countries/bal/institutionsFacts";
import { WAL_CABINET_SEAT_IDS } from "@/lib/countries/wal/institutionsFacts";
import { SCO_CABINET_SEAT_IDS } from "@/lib/countries/sco/institutionsFacts";
import type { CountryId } from "./countries";
import type { EnergyPlant, EnergySource } from "@/lib/db/types/energyPlant";
import { JP_CABINET_SEAT_IDS } from "@/lib/countries/jp/institutionsFacts";
import { US_CABINET_SEAT_IDS } from "@/lib/countries/us/institutionsFacts";
import { UK_CABINET_SEAT_IDS } from "@/lib/countries/uk/institutionsFacts";
import { DE_CABINET_SEAT_IDS } from "@/lib/countries/de/institutionsFacts";
import { CN_CABINET_SEAT_IDS } from "@/lib/countries/cn/institutionsFacts";
import { IE_CABINET_SEAT_IDS } from "@/lib/countries/ie/institutionsFacts";
import { RU_CABINET_SEAT_IDS } from "@/lib/countries/ru/institutionsFacts";
import { DD_CABINET_SEAT_IDS } from "@/lib/countries/dd/institutionsFacts";
import { CA_CABINET_SEAT_IDS } from "@/lib/countries/ca/institutionsFacts";
import { QC_CABINET_SEAT_IDS } from "@/lib/countries/qc/institutionsFacts";
import { AB_CABINET_SEAT_IDS } from "@/lib/countries/ab/institutionsFacts";
import { RTX_CABINET_SEAT_IDS } from "@/lib/countries/rtx/institutionsFacts";
import { NEN_CABINET_SEAT_IDS } from "@/lib/countries/nen/institutionsFacts";
import { RCA_CABINET_SEAT_IDS } from "@/lib/countries/rca/institutionsFacts";

export interface EnergySourceDef {
  id: EnergySource;
  label: string;
  description: string; // player-facing one-liner: what this asset does mechanically
  icon: string;
  renewable: boolean;
  carbonPerMW: number; // emissions-intensity index per MW (0 for clean)
  firmness: number; // 0-1 dispatchable/firm
  upkeepPerMW: number; // millions/turn per MW
  baseCapacity: number; // default MW when built
}

export const ENERGY_SOURCES: EnergySourceDef[] = [
  {
    id: "coal",
    label: "Coal",
    description:
      "Firm, on-demand power at high capacity, with the highest emissions of any source.",
    icon: "coal",
    renewable: false,
    carbonPerMW: 1.0,
    firmness: 1.0,
    upkeepPerMW: 0.08,
    baseCapacity: 800,
  },
  {
    id: "gas",
    label: "Natural Gas",
    description: "Firm, on-demand power with moderate emissions and low upkeep.",
    icon: "flame",
    renewable: false,
    carbonPerMW: 0.5,
    firmness: 1.0,
    upkeepPerMW: 0.05,
    baseCapacity: 600,
  },
  {
    id: "nuclear",
    label: "Nuclear",
    description:
      "Zero-emission firm power at the largest capacity, with the highest upkeep per MW.",
    icon: "atom",
    renewable: false,
    carbonPerMW: 0.0,
    firmness: 1.0,
    upkeepPerMW: 0.12,
    baseCapacity: 1200,
  },
  {
    id: "hydro",
    label: "Hydro",
    description: "Renewable, near-firm power with zero emissions and the cheapest upkeep.",
    icon: "droplet",
    renewable: true,
    carbonPerMW: 0.0,
    firmness: 0.9,
    upkeepPerMW: 0.03,
    baseCapacity: 500,
  },
  {
    id: "wind",
    label: "Wind",
    description:
      "Zero-emission renewable power that comes and goes with the weather, so the grid still needs firm backup.",
    icon: "wind",
    renewable: true,
    carbonPerMW: 0.0,
    firmness: 0.3,
    upkeepPerMW: 0.04,
    baseCapacity: 300,
  },
  {
    id: "solar",
    label: "Solar",
    description:
      "Cheap zero-emission renewable power that comes and goes with the weather and builds in small blocks.",
    icon: "sun",
    renewable: true,
    carbonPerMW: 0.0,
    firmness: 0.25,
    upkeepPerMW: 0.03,
    baseCapacity: 250,
  },
];

/**
 * Energy-owning seat per country. Never a transportation seat (reserved for the
 * future Infrastructure widget). UK has no dedicated energy ministry and its grid
 * metric sits on the reserved transport seat → environment_secretary (net-zero home).
 */
export const ENERGY_POSITION_BY_COUNTRY: Partial<Record<CountryId, string>> = {
  SCO: SCO_CABINET_SEAT_IDS.energy,
  WAL: WAL_CABINET_SEAT_IDS.energy,
  US: US_CABINET_SEAT_IDS.energy,
  UK: UK_CABINET_SEAT_IDS.energy,
  DE: DE_CABINET_SEAT_IDS.energy,
  CN: CN_CABINET_SEAT_IDS.energy,
  JP: JP_CABINET_SEAT_IDS.energy,
  IE: IE_CABINET_SEAT_IDS.energy,
  CA: CA_CABINET_SEAT_IDS.energy,
  QC: QC_CABINET_SEAT_IDS.energy,
  AB: AB_CABINET_SEAT_IDS.energy,
  RTX: RTX_CABINET_SEAT_IDS.energy,
  NEN: NEN_CABINET_SEAT_IDS.energy,
  RCA: RCA_CABINET_SEAT_IDS.energy,
  // Power generation sat under heavy industry in the command-economy
  // abstraction. This seat is also an estates seat, so FlagshipRouter renders it
  // with the existing `Estates | Generation` toggle (the UK environment_secretary
  // path). Era-appropriate sources are enforced by seedEnergyPlants.
  RU: RU_CABINET_SEAT_IDS.energy,
  DD: DD_CABINET_SEAT_IDS.energy,
  // Countries on the shared, Nigerian and Eastern Bloc cabinets.
  FR: FR_CABINET_SEAT_IDS.energy,
  IT: IT_CABINET_SEAT_IDS.energy,
  ES: ES_CABINET_SEAT_IDS.energy,
  SE: SE_CABINET_SEAT_IDS.energy,
  TR: TR_CABINET_SEAT_IDS.energy,
  AT: AT_CABINET_SEAT_IDS.energy,
  FI: FI_CABINET_SEAT_IDS.energy,
  GR: GR_CABINET_SEAT_IDS.energy,
  BR: BR_CABINET_SEAT_IDS.energy,
  IN: IN_CABINET_SEAT_IDS.energy,
  AU: AU_CABINET_SEAT_IDS.energy,
  KR: KR_CABINET_SEAT_IDS.energy,
  TW: TW_CABINET_SEAT_IDS.energy,
  SA: SA_CABINET_SEAT_IDS.energy,
  IR: IR_CABINET_SEAT_IDS.energy,
  MX: MX_CABINET_SEAT_IDS.energy,
  ZA: ZA_CABINET_SEAT_IDS.energy,
  AR: AR_CABINET_SEAT_IDS.energy,
  NG: NG_CABINET_SEAT_IDS.energy,
  PL: PL_CABINET_SEAT_IDS.energy,
  CS: CS_CABINET_SEAT_IDS.energy,
  HU: HU_CABINET_SEAT_IDS.energy,
  RO: RO_CABINET_SEAT_IDS.energy,
  BG: BG_CABINET_SEAT_IDS.energy,
  YU: YU_CABINET_SEAT_IDS.energy,
  UKR: UKR_CABINET_SEAT_IDS.energy,
  BLR: BLR_CABINET_SEAT_IDS.energy,
  BAL: BAL_CABINET_SEAT_IDS.energy,
};

export const TIER_MULTIPLIER = [1.0, 1.5, 2.0, 2.5] as const;
export const TIER_LABELS = ["Standard", "Expanded", "Major", "Mega"] as const;

export const ENERGY_EFFECT = {
  // Nudge weights on native metric scales (renewable/reliability 0-100, carbon 0-60).
  // The pipeline clamps each delta to ±0.08, so a far-from-target nudge saturates the
  // cap and eases as the metric approaches its mix-implied target.
  renewableWeight: 0.01,
  carbonWeight: 0.01,
  reliabilityWeight: 0.01,
  // Carbon target: carbonIntensity (0..1) mapped onto the 0-60 metric scale.
  carbonTargetMax: 45,
  budgetWeight: 0.05,
};

export const ENERGY_UPKEEP_UNIT = 1_000_000;
export const ENERGY_ENVELOPE_FALLBACK_GDP_FRACTION = 0.015;

/** Discretionary slice applied to energy's gdp-fraction envelope (energy has no budget category). Tunable. */
export const ENERGY_DISCRETIONARY_FRACTION = 0.01;

/** Baseline discretionary allowance (millions of local currency); envelope = max(slice, baseline). Tunable. */
export const ENERGY_DISCRETIONARY_BASELINE = 3_500;

/** Absolute cap (millions) on the energy discretionary budget; envelope = clamp(slice, baseline, cap). */
export const ENERGY_DISCRETIONARY_CAP = 5_000;

export function getEnergySource(id: string): EnergySourceDef | undefined {
  return ENERGY_SOURCES.find((s) => s.id === id);
}
export function resolveEnergyPosition(countryId: string, positionId: string): string | null {
  return ENERGY_POSITION_BY_COUNTRY[countryId as CountryId] === positionId ? positionId : null;
}
export function effectiveCapacity(plant: Pick<EnergyPlant, "capacityBase" | "tier">): number {
  return Math.round(plant.capacityBase * TIER_MULTIPLIER[plant.tier]);
}
export function effectiveUpkeep(
  plant: Pick<EnergyPlant, "source" | "capacityBase" | "tier">
): number {
  const src = getEnergySource(plant.source);
  if (!src) return 0;
  return +(effectiveCapacity(plant) * src.upkeepPerMW).toFixed(4);
}

export interface MixAggregate {
  totalCapacity: number; // MW
  totalUpkeep: number; // millions/turn
  bySource: Record<EnergySource, number>; // MW per source
  renewableShare: number; // 0-1
  firmShare: number; // 0-1 (capacity-weighted firmness)
  carbonIntensity: number; // Σ(capacity × carbonPerMW) / totalCapacity, 0 if empty
}
export function aggregateMix(plants: EnergyPlant[]): MixAggregate {
  const bySource = { coal: 0, gas: 0, nuclear: 0, hydro: 0, wind: 0, solar: 0 } as Record<
    EnergySource,
    number
  >;
  let totalCapacity = 0;
  let totalUpkeep = 0;
  let renewableCap = 0;
  let firmCap = 0;
  let carbonSum = 0;
  for (const p of plants) {
    const src = getEnergySource(p.source);
    if (!src) continue;
    const cap = effectiveCapacity(p);
    bySource[p.source] += cap;
    totalCapacity += cap;
    totalUpkeep += effectiveUpkeep(p);
    if (src.renewable) renewableCap += cap;
    firmCap += cap * src.firmness;
    carbonSum += cap * src.carbonPerMW;
  }
  return {
    totalCapacity,
    totalUpkeep: +totalUpkeep.toFixed(4),
    bySource,
    renewableShare: totalCapacity > 0 ? renewableCap / totalCapacity : 0,
    firmShare: totalCapacity > 0 ? firmCap / totalCapacity : 0,
    carbonIntensity: totalCapacity > 0 ? carbonSum / totalCapacity : 0,
  };
}
