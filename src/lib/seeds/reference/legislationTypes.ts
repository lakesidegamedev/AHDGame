import { arLegislationTypes } from "@/lib/countries/ar/data/arLegislationTypes";
import type { LegislationType } from "@/lib/db/types/legislation";
import { successorTaxTypes } from "@/lib/resetLegislation/successorTaxTypes";
import { expandIncomeTaxTypes } from "@/lib/budget/incomeTaxCatalog";
import { withEraCosts } from "@/lib/era/legislationCostCatalog";
import { jpRegionalLevers } from "@/lib/countries/jp/data/jpRegionalLevers";
import { cnRegionalLevers } from "@/lib/countries/cn/data/cnRegionalLevers";
import { ieLegislationTypes } from "@/lib/countries/ie/data/ieLegislationTypes";
import { ngLegislationTypes } from "@/lib/countries/ng/data/ngLegislationTypes";
import { frLegislationTypes } from "@/lib/countries/fr/data/frLegislationTypes";
import { itLegislationTypes } from "@/lib/countries/it/data/itLegislationTypes";
import { itLegislation2027 } from "@/lib/countries/it/data/itLegislation2027";
import { esLegislationTypes } from "@/lib/countries/es/data/esLegislationTypes";
import { seLegislationTypes } from "@/lib/countries/se/data/seLegislationTypes";
import { trLegislationTypes } from "@/lib/countries/tr/data/trLegislationTypes";
import { trLegislation2027 } from "@/lib/countries/tr/data/trLegislation2027";
import { grLegislationTypes } from "@/lib/countries/gr/data/grLegislationTypes";
import { atLegislationTypes } from "@/lib/countries/at/data/atLegislationTypes";
import { fiLegislationTypes } from "@/lib/countries/fi/data/fiLegislationTypes";
import { huLegislationTypes } from "../hu/huLegislation";
import { plLegislationTypes } from "@/lib/countries/pl/data/plLegislation";
import { roLegislationTypes } from "../ro/roLegislation";
import { yuLegislationTypes } from "../yu/yuLegislation";
import { bgLegislationTypes } from "../bg/bgLegislation";
import { uaLegislationTypes } from "../ua/uaLegislation";
import { ukrLegislation2027 } from "@/lib/countries/ukr/data/ukrLegislation2027";
import { blrLegislationTypes } from "../blr/blrLegislation";
import { csLegislationTypes } from "../cs/csLegislation";
import { balLegislationTypes } from "../bal/balLegislation";
import { brLegislationTypes } from "@/lib/countries/br/data/brLegislationTypes";
import { bankingSeparationLegislationTypes } from "../shared/bankingSeparationLegislation";
import { universalTaxLegislationTypes } from "../shared/universalTaxLegislation";
import { expanded2027LegislationTypes } from "./expanded2027Legislation";
import { inLegislationTypes } from "@/lib/countries/in/data/inLegislationTypes";
import { auLegislationTypes } from "@/lib/countries/au/data/auLegislationTypes";
import { krLegislationTypes } from "@/lib/countries/kr/data/krLegislationTypes";
import { twLegislationTypes } from "@/lib/countries/tw/data/twLegislationTypes";
import { saLegislationTypes } from "@/lib/countries/sa/data/saLegislationTypes";
import { irLegislationTypes } from "@/lib/countries/ir/data/irLegislationTypes";
import { mxLegislationTypes } from "@/lib/countries/mx/data/mxLegislationTypes";
import { zaLegislationTypes } from "@/lib/countries/za/data/zaLegislationTypes";
import { mechanicalLegislationTypes } from "@/lib/mechanicalLaws/legislation";
import { modernEraLegislationTypes } from "../shared/modernEraLegislation";
import { withLawAdministration } from "@/lib/governmentFinance/lawAdministrationCatalog";
import { redistrictingLegislationTypes } from "@/lib/countries/us/data/redistrictingLegislation";
import { houseApportionmentLegislation } from "@/lib/countries/us/data/houseApportionmentLegislation";
import { primeMinisterSuccessionLegislationTypes } from "@/lib/legislature/primeMinisterSuccessionLaw";

const rawLegislationTypes: LegislationType[] = [
  // US state redistricting levers: mechanical, read by id from statePolicies.
  ...redistrictingLegislationTypes,
  houseApportionmentLegislation,
  ...primeMinisterSuccessionLegislationTypes,
  ...jpRegionalLevers,
  ...cnRegionalLevers,
  // ── Ireland legislation types ─────────────────────────────────────────────
  ...ieLegislationTypes,
  // ── Nigeria legislation types ─────────────────────────────────────────────
  ...ngLegislationTypes,
  // ── Brazil legislation types (Vargas-era developmentalism; Petrobras 1953) ──
  ...brLegislationTypes,
  // ── USSR legislation types (SU-continuing ↔ Russia-liberalizing levers) ────
  // ── France legislation types (Fifth Republic; nationalization ↔ privatization) ──
  ...frLegislationTypes,
  // ── Italy legislation types (First Republic; IRI/ENI state holdings) ──
  ...itLegislationTypes,
  ...itLegislation2027,
  // ── Spain legislation types (Transition; INI state holdings) ──
  ...esLegislationTypes,
  // ── Sweden legislation types (Swedish model; wage-earner funds) ──
  ...seLegislationTypes,
  // ── Turkey legislation types (étatism; KİT state enterprises) ──
  ...trLegislationTypes,
  ...trLegislation2027,
  ...grLegislationTypes,
  // ── Austria legislation types (ÖIAG nationalised sector; Sozialpartnerschaft) ──
  ...atLegislationTypes,
  // ── Finland legislation types (state companies; tulopolitiikka settlements) ──
  ...fiLegislationTypes,
  // ── East Germany legislation types (GDR; plan ↔ reform/reunification) ──
  // ── Eastern-bloc one-party legislation (HU/PL/RO/YU/BG/CS + UKR/BLR/BAL) ──
  ...huLegislationTypes,
  ...plLegislationTypes,
  ...roLegislationTypes,
  ...yuLegislationTypes,
  ...bgLegislationTypes,
  ...uaLegislationTypes,
  ...ukrLegislation2027,
  ...blrLegislationTypes,
  ...csLegislationTypes,
  ...balLegislationTypes,

  // ── Banking separation (reusable per-country charter law; all legislatures) ──
  ...bankingSeparationLegislationTypes,
  // ── Universal national tax suite (reusable per-country standalone tax bills) ──
  ...universalTaxLegislationTypes,
  ...mechanicalLegislationTypes,
  // 2027 to 2040 law types for the legacy-catalog legislatures (DE, JP, CN, IE).
  ...modernEraLegislationTypes,

  // National tax instruments for independent Scotland and Wales.
  ...successorTaxTypes,
  // Baseline income tax statutes for the 2027-default expanded NPP countries.
  ...expanded2027LegislationTypes,
  // 2027 statutory tax, spending, and transfer catalogs for IN, AU, KR, TW.
  ...inLegislationTypes,
  ...auLegislationTypes,
  ...krLegislationTypes,
  ...twLegislationTypes,
  // 2027 Realpolitik country-specific statute books (SA, IR, MX, ZA, AR).
  ...saLegislationTypes,
  ...irLegislationTypes,
  ...mxLegislationTypes,
  ...zaLegislationTypes,
  ...arLegislationTypes,
];

/**
 * Spec B: materialize the era cost fractions (gdpCostFraction / incomeCostFraction)
 * onto every spending option from the central calibration model. Hand-set fractions
 * on any option are preserved. Flag-off ignores these; flag-on uses them.
 */
export const legislationTypes: LegislationType[] = withLawAdministration(
  withEraCosts(expandIncomeTaxTypes(rawLegislationTypes))
);

export default legislationTypes;
