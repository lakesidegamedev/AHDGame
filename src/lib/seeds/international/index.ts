import type { EraId } from "@/lib/seeds/presetSelector";
import type { CountryLayer1Model } from "./types";
import { getUkModel } from "../../countries/uk/layer1Model";
import { getScoModel } from "./sco";
import { getWalModel } from "./wal";
import { getDeModel } from "@/lib/countries/de/layer1Model";
import { getJpModel } from "@/lib/countries/jp/layer1Model";
import { getIeModel } from "@/lib/countries/ie/layer1Model";
import { getBrModel } from "@/lib/countries/br/layer1Model";
import { getCnModel } from "@/lib/countries/cn/layer1Model";
import { getNgModel } from "@/lib/countries/ng/layer1Model";
import { getRuModel } from "@/lib/countries/ru/layer1Model";
import { getFrModel } from "@/lib/countries/fr/layer1Model";
import { getItModel } from "@/lib/countries/it/layer1Model";
import { getEsModel } from "@/lib/countries/es/layer1Model";
import { getSeModel } from "@/lib/countries/se/layer1Model";
import { getTrModel } from "@/lib/countries/tr/layer1Model";
import { getGrModel } from "@/lib/countries/gr/layer1Model";
import { getAtModel } from "@/lib/countries/at/layer1Model";
import { getFiModel } from "@/lib/countries/fi/layer1Model";
import { getDdModel } from "@/lib/countries/dd/layer1Model";
import { getHuModel } from "@/lib/countries/hu/layer1";
import { getPlModel } from "@/lib/countries/pl/layer1";
import { getRoModel } from "@/lib/countries/ro/layer1";
import { getYuModel } from "./yu";
import { getBgModel } from "@/lib/countries/bg/layer1";
import { getBlrModel } from "./blr";
import { getUaModel } from "./ua";
import { getCsModel } from "./cs";
import { getBalModel } from "./bal";
import { getCaModel } from "@/lib/countries/ca/layer1Model";
import { getQcModel } from "@/lib/countries/qc/layer1Model";
import { getAbModel } from "@/lib/countries/ab/layer1Model";
import { getRtxModel } from "@/lib/countries/rtx/layer1Model";
import { getRcaModel } from "@/lib/countries/rca/layer1Model";
import { getNenModel } from "@/lib/countries/nen/layer1Model";
import { getInModel } from "@/lib/countries/in/layer1Model";
import { getAuModel } from "@/lib/countries/au/layer1Model";
import { getKrModel } from "@/lib/countries/kr/layer1Model";
import { getTwModel } from "@/lib/countries/tw/layer1Model";
import { getSaModel } from "@/lib/countries/sa/layer1Model";
import { getIrModel } from "@/lib/countries/ir/layer1Model";
import { getMxModel } from "@/lib/countries/mx/layer1Model";
import { getZaModel } from "@/lib/countries/za/layer1Model";
import { getArModel } from "@/lib/countries/ar/layer1Model";
import { getSuccessor1991Model, type Successor1991CountryId } from "./successor1991";

export { buildModelRegionDemographics } from "./derive";
export type { CountryLayer1Model } from "./types";

const LAYER1_MODEL_BUILDERS: Record<string, (era: EraId) => CountryLayer1Model | null> = {
  UK: getUkModel,
  SCO: getScoModel,
  WAL: getWalModel,
  DE: getDeModel,
  JP: getJpModel,
  IE: getIeModel,
  BR: getBrModel,
  CN: getCnModel,
  NG: getNgModel,
  RU: getRuModel,
  FR: getFrModel,
  IT: getItModel,
  ES: getEsModel,
  SE: getSeModel,
  TR: getTrModel,
  GR: getGrModel,
  AT: getAtModel,
  FI: getFiModel,
  DD: getDdModel,
  HU: getHuModel,
  PL: getPlModel,
  RO: getRoModel,
  YU: getYuModel,
  BG: getBgModel,
  BLR: getBlrModel,
  UKR: getUaModel,
  CS: getCsModel,
  BAL: getBalModel,
  CA: getCaModel,
  QC: getQcModel,
  AB: getAbModel,
  RTX: getRtxModel,
  RCA: getRcaModel,
  NEN: getNenModel,
  IN: getInModel,
  AU: getAuModel,
  KR: getKrModel,
  TW: getTwModel,
  SA: getSaModel,
  IR: getIrModel,
  MX: getMxModel,
  ZA: getZaModel,
  AR: getArModel,
};

/**
 * Resolve a country's historically-grounded Layer-1 model for an era, or null
 * if the country has no international Layer-1 model. Used by the gated seed path.
 */
export function getCountryLayer1Model(countryId: string, era: EraId): CountryLayer1Model | null {
  if (
    era === "1991" &&
    (["RU", "PL", "CS", "HU", "RO", "BG", "YU"] as string[]).includes(countryId)
  ) {
    return getSuccessor1991Model(countryId as Successor1991CountryId);
  }
  if (!Object.hasOwn(LAYER1_MODEL_BUILDERS, countryId)) return null;
  return LAYER1_MODEL_BUILDERS[countryId](era);
}

/**
 * A region's electorate bucket positions: the model's national table shifted
 * by the region's `regionalContext` when the model applies it to the
 * electorate. Every bucket moves by the same offset, so a region's mean lean
 * moves by exactly that offset.
 */
export function regionalElectoratePositions(
  model: CountryLayer1Model,
  regionId: string
): CountryLayer1Model["positions"] {
  const context = model.electorateRegionalContext ? model.regionalContext?.[regionId] : undefined;
  if (!context) return model.positions;
  const de = context.economicLean ?? 0;
  const ds = context.socialLean ?? 0;
  return Object.fromEntries(
    Object.entries(model.positions).map(([dim, buckets]) => [
      dim,
      Object.fromEntries(
        Object.entries(buckets).map(([key, pos]) => [
          key,
          { economicLean: pos.economicLean + de, socialLean: pos.socialLean + ds },
        ])
      ),
    ])
  );
}
