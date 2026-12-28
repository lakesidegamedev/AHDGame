/**
 * Per-country "National Accounts" identity overlay for the Economic Outlook
 * surface (`/country/[code]/economy`).
 *
 * Text only — the accent + gradient palettes are composed from the country's
 * statistics-office identity (`nationalStatsIdentity`) so the Economy, Metrics,
 * Budget, and NatCorp mastheads stay one color family with a single source of
 * brand truth. Identity values are intentionally not theme tokens: the masthead
 * is always dark, and consumers scope them as CSS custom properties on the
 * masthead container only.
 */
import type { CountryId } from "./countries";
import { getStatsIdentity, type StatsAccent } from "./nationalStatsIdentity";
import { JP_IDENTITY } from "@/lib/countries/jp/identity";
import { US_IDENTITY } from "@/lib/countries/us/identity";
import { UK_IDENTITY } from "@/lib/countries/uk/identity";
import { DE_IDENTITY } from "@/lib/countries/de/identity";
import { CN_IDENTITY } from "@/lib/countries/cn/identity";
import { IE_IDENTITY } from "@/lib/countries/ie/identity";
import { NG_IDENTITY } from "@/lib/countries/ng/identity";
import { BR_IDENTITY } from "@/lib/countries/br/identity";
import { CA_IDENTITY } from "@/lib/countries/ca/identity";
import { IN_IDENTITY } from "@/lib/countries/in/identity";
import { AU_IDENTITY } from "@/lib/countries/au/identity";
import { KR_IDENTITY } from "@/lib/countries/kr/identity";
import { TW_IDENTITY } from "@/lib/countries/tw/identity";
import { SA_IDENTITY } from "@/lib/countries/sa/identity";
import { IR_IDENTITY } from "@/lib/countries/ir/identity";
import { MX_IDENTITY } from "@/lib/countries/mx/identity";
import { ZA_IDENTITY } from "@/lib/countries/za/identity";
import { AR_IDENTITY } from "@/lib/countries/ar/identity";

export interface EconomyIdentity {
  /** Watermark / chop glyph (经 / US / …). */
  glyph: string;
  /** Seal font treatment. */
  serif: "cjk" | "mono";
  /** Page title (native). */
  title: string;
  /** English title, or null when the title is already English. */
  titleEn: string | null;
  /** Office line under the title (native). */
  office: string;
  /** English office name. */
  officeEn: string;
  /** Registry eyebrow line above the title. */
  registry: string;
  /** Accent + gradient palette (shared with the stats identity). */
  accent: StatsAccent;
}

export const ECONOMY_TEXT: Partial<Record<CountryId, Omit<EconomyIdentity, "accent">>> = {
  US: US_IDENTITY.economyText,
  CN: CN_IDENTITY.economyText,
  UK: UK_IDENTITY.economyText,
  DE: DE_IDENTITY.economyText,
  JP: JP_IDENTITY.economyText,
  IE: IE_IDENTITY.economyText,
  CA: CA_IDENTITY.economyText,
  BR: BR_IDENTITY.economyText,
  NG: NG_IDENTITY.economyText,
  IN: IN_IDENTITY.economyText,
  AU: AU_IDENTITY.economyText,
  KR: KR_IDENTITY.economyText,
  TW: TW_IDENTITY.economyText,
  SA: SA_IDENTITY.economyText,
  IR: IR_IDENTITY.economyText,
  MX: MX_IDENTITY.economyText,
  ZA: ZA_IDENTITY.economyText,
  AR: AR_IDENTITY.economyText,
};

const DEFAULT_ECONOMY_TEXT: Omit<EconomyIdentity, "accent"> = {
  glyph: "EO",
  serif: "mono",
  title: "Economic Outlook",
  titleEn: null,
  office: "National Accounts Office",
  officeEn: "National Accounts Office",
  registry: "National Accounts Registry",
};

/** Resolve the economy identity for a country, with a neutral fallback. */
export function getEconomyIdentity(countryId: string): EconomyIdentity {
  const text = ECONOMY_TEXT[countryId as CountryId] ?? DEFAULT_ECONOMY_TEXT;
  // getStatsIdentity falls back to DEFAULT_STATS_IDENTITY's neutral palette
  // for countries without a bespoke stats identity (e.g. BR, NG).
  return { ...text, accent: getStatsIdentity(countryId).accent };
}
