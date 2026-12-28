import type { CountryId } from "@/lib/constants/countries";
import { getNationalIdentity, type NationalIdentity } from "@/lib/constants/nationalIdentity";
import { JP_IDENTITY } from "@/lib/countries/jp/identity";
import { US_IDENTITY } from "@/lib/countries/us/identity";
import { UK_IDENTITY } from "@/lib/countries/uk/identity";
import { DE_IDENTITY } from "@/lib/countries/de/identity";
import { CN_IDENTITY } from "@/lib/countries/cn/identity";
import { IE_IDENTITY } from "@/lib/countries/ie/identity";
import { RU_IDENTITY } from "@/lib/countries/ru/identity";
import { DD_IDENTITY } from "@/lib/countries/dd/identity";
import { NG_IDENTITY } from "@/lib/countries/ng/identity";
import { BR_IDENTITY } from "@/lib/countries/br/identity";
import { FR_IDENTITY } from "@/lib/countries/fr/identity";
import { IT_IDENTITY } from "@/lib/countries/it/identity";
import { ES_IDENTITY } from "@/lib/countries/es/identity";
import { SE_IDENTITY } from "@/lib/countries/se/identity";
import { TR_IDENTITY } from "@/lib/countries/tr/identity";
import { GR_IDENTITY } from "@/lib/countries/gr/identity";
import { AT_IDENTITY } from "@/lib/countries/at/identity";
import { FI_IDENTITY } from "@/lib/countries/fi/identity";
import { PL_IDENTITY } from "@/lib/countries/pl/identity";
import { HU_IDENTITY } from "@/lib/countries/hu/identity";
import { RO_IDENTITY } from "@/lib/countries/ro/identity";
import { YU_IDENTITY } from "@/lib/countries/yu/identity";
import { BG_IDENTITY } from "@/lib/countries/bg/identity";
import { CS_IDENTITY } from "@/lib/countries/cs/identity";
import { SCO_IDENTITY } from "@/lib/countries/sco/identity";
import { WAL_IDENTITY } from "@/lib/countries/wal/identity";
import { BLR_IDENTITY } from "@/lib/countries/blr/identity";
import { UKR_IDENTITY } from "@/lib/countries/ukr/identity";
import { BAL_IDENTITY } from "@/lib/countries/bal/identity";
import { CA_IDENTITY } from "@/lib/countries/ca/identity";
import { QC_IDENTITY } from "@/lib/countries/qc/identity";
import { AB_IDENTITY } from "@/lib/countries/ab/identity";
import { RTX_IDENTITY } from "@/lib/countries/rtx/identity";
import { NEN_IDENTITY } from "@/lib/countries/nen/identity";
import { RCA_IDENTITY } from "@/lib/countries/rca/identity";
import { IN_IDENTITY } from "@/lib/countries/in/identity";
import { AU_IDENTITY } from "@/lib/countries/au/identity";
import { KR_IDENTITY } from "@/lib/countries/kr/identity";
import { TW_IDENTITY } from "@/lib/countries/tw/identity";
import { SA_IDENTITY } from "@/lib/countries/sa/identity";
import { IR_IDENTITY } from "@/lib/countries/ir/identity";
import { MX_IDENTITY } from "@/lib/countries/mx/identity";
import { ZA_IDENTITY } from "@/lib/countries/za/identity";
import { AR_IDENTITY } from "@/lib/countries/ar/identity";

/**
 * Treasury / Finance-Ministry identity overlay for the National Budget surface.
 *
 * The corp `NATIONAL_IDENTITY` describes the *state enterprise*. The budget
 * page is the *finance ministry*, so it overlays its own text (glyph, titles,
 * ministry/public seal). Brand colors are NOT duplicated: `palette` /
 * `accent` / `accentSoft` are pulled from `getNationalIdentity(country)` so
 * budget and corp surfaces stay consistent from one source of truth.
 */
export interface TreasuryIdentity {
  /** Seal-chop glyph — a single CJK character or a short serif monogram. */
  glyph: string;
  /** Whether the glyph renders in a CJK serif (`cjk`) or a serif monogram (`mono`). */
  serif: "cjk" | "mono";
  /** Budget page title (original language). */
  budgetTitle: string;
  /** English title, shown parenthetically when `budgetTitle` is non-English. */
  budgetTitleEn?: string;
  /** Official-view (finance-minister lens) seal label. */
  ministry: string;
  /** Public-view seal label. */
  publicSeal: string;
  /** Finance-ministry registry eyebrow line above the title. */
  registry: string;
  /** Ministry sub-line under the title (original language). */
  native: string;
  /** English ministry sub-line, shown parenthetically when `native` is non-English. */
  nativeEn?: string;
  /** Banner gradient stops (shared brand color, fixed per country). */
  palette: NationalIdentity["palette"];
  /** Accent line / seal stroke (shared brand color). */
  accent: string;
  /** Lighter accent for glyph fill / hairlines (shared brand color). */
  accentSoft: string;
}

/** Finance-ministry text overlay; brand colors are composed from NATIONAL_IDENTITY. */
export const TREASURY_TEXT: Record<
  CountryId,
  Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft">
> = {
  CN: CN_IDENTITY.treasuryText,
  US: US_IDENTITY.treasuryText,
  UK: UK_IDENTITY.treasuryText,
  DE: DE_IDENTITY.treasuryText,
  JP: JP_IDENTITY.treasuryText,
  IE: IE_IDENTITY.treasuryText,
  BR: BR_IDENTITY.treasuryText,
  NG: NG_IDENTITY.treasuryText,
  HU: HU_IDENTITY.treasuryText,
  PL: PL_IDENTITY.treasuryText,
  RO: RO_IDENTITY.treasuryText,
  YU: YU_IDENTITY.treasuryText,
  BG: BG_IDENTITY.treasuryText,
  BLR: BLR_IDENTITY.treasuryText,
  UKR: UKR_IDENTITY.treasuryText,
  CS: CS_IDENTITY.treasuryText,
  BAL: BAL_IDENTITY.treasuryText,
  RU: RU_IDENTITY.treasuryText,
  FR: FR_IDENTITY.treasuryText,
  IT: IT_IDENTITY.treasuryText,
  ES: ES_IDENTITY.treasuryText,
  SE: SE_IDENTITY.treasuryText,
  TR: TR_IDENTITY.treasuryText,
  GR: GR_IDENTITY.treasuryText,
  AT: AT_IDENTITY.treasuryText,
  FI: FI_IDENTITY.treasuryText,
  DD: DD_IDENTITY.treasuryText,
  SCO: SCO_IDENTITY.treasuryText,
  WAL: WAL_IDENTITY.treasuryText,
  CA: CA_IDENTITY.treasuryText,
  QC: QC_IDENTITY.treasuryText,
  AB: AB_IDENTITY.treasuryText,
  RTX: RTX_IDENTITY.treasuryText,
  NEN: NEN_IDENTITY.treasuryText,
  RCA: RCA_IDENTITY.treasuryText,
  IN: IN_IDENTITY.treasuryText,
  AU: AU_IDENTITY.treasuryText,
  KR: KR_IDENTITY.treasuryText,
  TW: TW_IDENTITY.treasuryText,
  SA: SA_IDENTITY.treasuryText,
  IR: IR_IDENTITY.treasuryText,
  MX: MX_IDENTITY.treasuryText,
  ZA: ZA_IDENTITY.treasuryText,
  AR: AR_IDENTITY.treasuryText,
};

export const TREASURY_IDENTITY: Record<CountryId, TreasuryIdentity> = Object.fromEntries(
  (Object.keys(TREASURY_TEXT) as CountryId[]).map((c) => {
    const n = getNationalIdentity(c);
    return [
      c,
      {
        ...TREASURY_TEXT[c],
        palette: n.palette,
        accent: n.accent,
        accentSoft: n.accentSoft,
      },
    ];
  })
) as Record<CountryId, TreasuryIdentity>;

import { getEraCountryIdentity } from "@/lib/countries/eraIdentities";

export function getTreasuryIdentity(c: CountryId, preset?: string): TreasuryIdentity {
  const era = getEraCountryIdentity(c, preset);
  if (era) {
    return {
      ...era.treasuryText,
      palette: era.national.palette,
      accent: era.national.accent,
      accentSoft: era.national.accentSoft,
    };
  }
  return TREASURY_IDENTITY[c] ?? TREASURY_IDENTITY.US;
}
