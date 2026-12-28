/**
 * G1 gate: does every seeded region have a granular-electorate substrate?
 *
 * `deriveGranularElectorateUnits` returns null when a region has no census
 * entry, no country model, or no cell survives pruning. Today that is a silent
 * degrade to the legacy archetype documents, so a missing census costs a region
 * nothing visible. Once the archetype catalogs are gone the same null is a ZERO
 * ELECTORATE: no units, no votes, no lean.
 *
 * So the deletion cannot be judged safe from the vote path being green — it is
 * green today precisely because the fallback catches the gaps. This module
 * enumerates the real seeded rosters (the same era bundles the seeders write to
 * `states`, not the models own census keys, which would only prove the models
 * agree with themselves) and derives a substrate for each region in each era it
 * seeds in.
 *
 * Consumed by `substrateCoverage.test.ts` (the permanent gate) and by
 * `scripts/audit/substrate-coverage.ts` (the reviewable report).
 */

import type { CountryId } from "@/lib/constants/countries";
import type { State } from "@/lib/db/types/state";
import { deriveGranularElectorateUnits } from "./granularElectorate";
import { type EraId, presetForEra } from "@/lib/seeds/presetSelector";

/** Every era a world can be seeded into, oldest first. */
const COVERAGE_ERAS: readonly EraId[] = [
  "1953",
  "1979",
  "1991",
  "1999",
  "2007",
  "2019",
  "2023",
  "2027",
];

/**
 * Per-country region rosters, keyed by the era the bundle was authored for.
 *
 * Thunks rather than static imports: the rosters together pull in every
 * country seed module, and this file is imported by a client-reachable
 * barrel-free path only from tests and scripts. Lazy keeps that cost off any
 * other importer.
 *
 * A country with no bundle for an era falls back to its "2019" bundle, which is
 * exactly what `selectPresetBundle` does at seed time — see the per-country
 * `seedXXRegions` functions.
 */
type RosterThunk = () => Promise<State[]>;

export const REGION_ROSTERS: Partial<Record<CountryId, Partial<Record<EraId, RosterThunk>>>> = {
  US: {
    "1953": () => import("@/lib/countries/us/data/usStates1953").then((m) => m.states1953),
    "1979": () => import("@/lib/countries/us/data/usStates1979").then((m) => m.states1979),
    "1991": () => import("@/lib/countries/us/data/usStates1991").then((m) => m.states1991),
    "1999": () => import("@/lib/countries/us/data/usStates1999").then((m) => m.states1999),
    "2007": () => import("@/lib/countries/us/data/usStates2007").then((m) => m.states2007),
    "2019": () => import("@/lib/countries/us/data/usStates").then((m) => m.states),
    "2023": () => import("@/lib/countries/us/data/usStates2023").then((m) => m.states2023),
    "2027": () => import("@/lib/countries/us/data/usStates2027").then((m) => m.states2027),
  },
  UK: {
    "1953": () => import("@/lib/countries/uk/data/ukRegions1953").then((m) => m.ukRegions1953),
    "1979": () => import("@/lib/countries/uk/data/ukRegions1979").then((m) => m.ukRegions1979),
    "1991": () => import("@/lib/countries/uk/data/ukRegions1991").then((m) => m.ukRegions1991),
    "1999": () => import("@/lib/countries/uk/data/ukRegions1999").then((m) => m.ukRegions1999),
    "2007": () => import("@/lib/countries/uk/data/ukRegions2007").then((m) => m.ukRegions2007),
    "2019": () => import("@/lib/countries/uk/data/ukRegions").then((m) => m.ukRegions),
    "2023": () => import("@/lib/countries/uk/data/ukRegions2023").then((m) => m.ukRegions2023),
    "2027": () => import("@/lib/countries/uk/data/ukRegions2027").then((m) => m.ukRegions2027),
  },
  DE: {
    "1953": () => import("@/lib/countries/de/data/deRegions1953").then((m) => m.deRegions1953),
    "1979": () => import("@/lib/countries/de/data/deRegions1979").then((m) => m.deRegions1979),
    "1991": () => import("@/lib/countries/de/data/deRegions1991").then((m) => m.deRegions1991),
    "1999": () => import("@/lib/countries/de/data/deRegions1999").then((m) => m.deRegions1999),
    "2007": () => import("@/lib/countries/de/data/deRegions2007").then((m) => m.deRegions2007),
    "2019": () => import("@/lib/countries/de/data/deRegions").then((m) => m.deRegions),
    "2023": () => import("@/lib/countries/de/data/deRegions2023").then((m) => m.deRegions2023),
    "2027": () => import("@/lib/countries/de/data/deRegions2027").then((m) => m.deRegions2027),
  },
  JP: {
    "1953": () => import("@/lib/countries/jp/data/jpRegions1953").then((m) => m.jpRegions1953),
    "1979": () => import("@/lib/countries/jp/data/jpRegions1979").then((m) => m.jpRegions1979),
    "1991": () => import("@/lib/countries/jp/data/jpRegions1991").then((m) => m.jpRegions1991),
    "1999": () => import("@/lib/countries/jp/data/jpRegions1999").then((m) => m.jpRegions1999),
    "2007": () => import("@/lib/countries/jp/data/jpRegions2007").then((m) => m.jpRegions2007),
    "2019": () => import("@/lib/countries/jp/data/jpRegions").then((m) => m.jpRegions),
    "2023": () => import("@/lib/countries/jp/data/jpRegions2023").then((m) => m.jpRegions2023),
    "2027": () => import("@/lib/countries/jp/data/jpRegions2027").then((m) => m.jpRegions2027),
  },
  IE: {
    "1953": () => import("@/lib/countries/ie/data/ieRegions1953").then((m) => m.ieRegions1953),
    "1979": () => import("@/lib/countries/ie/data/ieRegions1979").then((m) => m.ieRegions1979),
    "1991": () => import("@/lib/countries/ie/data/ieRegions1991").then((m) => m.ieRegions1991),
    "1999": () => import("@/lib/countries/ie/data/ieRegions1999").then((m) => m.ieRegions1999),
    "2007": () => import("@/lib/countries/ie/data/ieRegions2007").then((m) => m.ieRegions2007),
    "2019": () => import("@/lib/countries/ie/data/ieRegions").then((m) => m.ieRegions),
    "2023": () => import("@/lib/countries/ie/data/ieRegions2023").then((m) => m.ieRegions2023),
  },
  BR: {
    "1953": () => import("@/lib/countries/br/data/brRegions1953").then((m) => m.brRegions1953),
    "1979": () => import("@/lib/countries/br/data/brRegions1979").then((m) => m.brRegions1979),
    "1991": () => import("@/lib/countries/br/data/brRegions1991").then((m) => m.brRegions1991),
    "1999": () => import("@/lib/countries/br/data/brRegions1999").then((m) => m.brRegions1999),
    "2007": () => import("@/lib/countries/br/data/brRegions2007").then((m) => m.brRegions2007),
    "2019": () => import("@/lib/countries/br/data/brRegions").then((m) => m.brRegions),
    "2023": () => import("@/lib/countries/br/data/brRegions2023").then((m) => m.brRegions2023),
  },
  CN: {
    "1953": () => import("@/lib/countries/cn/data/cnRegions1953").then((m) => m.cnRegions1953),
    "1979": () => import("@/lib/countries/cn/data/cnRegions1979").then((m) => m.cnRegions1979),
    "1991": () => import("@/lib/countries/cn/data/cnRegions1991").then((m) => m.cnRegions1991),
    "1999": () => import("@/lib/countries/cn/data/cnRegions1999").then((m) => m.cnRegions1999),
    "2007": () => import("@/lib/countries/cn/data/cnRegions2007").then((m) => m.cnRegions2007),
    "2019": () => import("@/lib/countries/cn/data/cnRegions").then((m) => m.cnRegions),
    "2023": () => import("@/lib/countries/cn/data/cnRegions2023").then((m) => m.cnRegions2023),
    "2027": () => import("@/lib/countries/cn/data/cnRegions2027").then((m) => m.cnRegions2027),
  },
  NG: {
    "1953": () => import("@/lib/countries/ng/data/ngRegions1953").then((m) => m.ngRegions1953),
    "1979": () => import("@/lib/countries/ng/data/ngRegions1979").then((m) => m.ngRegions1979),
    "1991": () => import("@/lib/countries/ng/data/ngRegions1991").then((m) => m.ngRegions1991),
    "1999": () => import("@/lib/countries/ng/data/ngRegions1999").then((m) => m.ngRegions1999),
    "2007": () => import("@/lib/countries/ng/data/ngRegions2007").then((m) => m.ngRegions2007),
    "2019": () => import("@/lib/countries/ng/data/ngRegions").then((m) => m.ngRegions),
    "2023": () => import("@/lib/countries/ng/data/ngRegions2023").then((m) => m.ngRegions2023),
  },
  HU: {
    "1953": () => import("@/lib/countries/hu/data/huRegions1953").then((m) => m.huRegions1953),
    "2019": () => import("@/lib/countries/hu/data/huRegions").then((m) => m.huRegions),
  },
  PL: {
    "1953": () => import("@/lib/countries/pl/data/plRegions1953").then((m) => m.plRegions1953),
    "2019": () => import("@/lib/countries/pl/data/plRegions").then((m) => m.plRegions),
  },
  RO: {
    "1953": () => import("@/lib/countries/ro/data/roRegions1953").then((m) => m.roRegions1953),
    "2019": () => import("@/lib/countries/ro/data/roRegions").then((m) => m.roRegions),
  },
  YU: {
    "1953": () => import("@/lib/countries/yu/data/yuRegions1953").then((m) => m.yuRegions1953),
    "2019": () => import("@/lib/countries/yu/data/yuRegions").then((m) => m.yuRegions),
  },
  BG: {
    "1953": () => import("@/lib/countries/bg/data/bgRegions1953").then((m) => m.bgRegions1953),
    "2019": () => import("@/lib/countries/bg/data/bgRegions").then((m) => m.bgRegions),
    "2027": () => import("@/lib/countries/bg/data/bgRegions2027").then((m) => m.bgRegions2027),
  },
  BLR: {
    "1953": () => import("@/lib/countries/blr/data/blrRegions1953").then((m) => m.blrRegions1953),
    "2019": () => import("@/lib/countries/blr/data/blrRegions").then((m) => m.blrRegions),
  },
  UKR: {
    "1953": () => import("@/lib/countries/ukr/data/uaRegions1953").then((m) => m.uaRegions1953),
    "2019": () => import("@/lib/countries/ukr/data/uaRegions").then((m) => m.uaRegions),
  },
  CS: {
    "1953": () => import("@/lib/countries/cs/data/csRegions1953").then((m) => m.csRegions1953),
    "2019": () => import("@/lib/countries/cs/data/csRegions").then((m) => m.csRegions),
  },
  BAL: {
    "1953": () => import("@/lib/countries/bal/data/balRegions1953").then((m) => m.balRegions1953),
    "2019": () => import("@/lib/countries/bal/data/balRegions").then((m) => m.balRegions),
  },
  RU: {
    "1953": () => import("@/lib/countries/ru/data/ruRegions1953").then((m) => m.ruRegions1953),
    "1991": () =>
      import("@/lib/countries/ru/data/sovietUnionRegions1991").then(
        (m) => m.sovietUnionRegions1991
      ),
    "2019": () => import("@/lib/countries/ru/data/ruRegions").then((m) => m.ruRegions),
    "2027": () => import("@/lib/countries/ru/data/ruRegions2027").then((m) => m.ruRegions2027),
  },
  FR: {
    "1953": () => import("@/lib/countries/fr/data/frRegions1953").then((m) => m.frRegions1953),
    "2019": () => import("@/lib/countries/fr/data/frRegions").then((m) => m.frRegions),
  },
  IT: {
    "1953": () => import("@/lib/countries/it/data/itRegions1953").then((m) => m.itRegions1953),
    "2019": () => import("@/lib/countries/it/data/itRegions").then((m) => m.itRegions),
  },
  ES: {
    "1953": () => import("@/lib/countries/es/data/esRegions1953").then((m) => m.esRegions1953),
    "2019": () => import("@/lib/countries/es/data/esRegions").then((m) => m.esRegions),
  },
  SE: {
    "1953": () => import("@/lib/countries/se/data/seRegions1953").then((m) => m.seRegions1953),
    "2019": () => import("@/lib/countries/se/data/seRegions").then((m) => m.seRegions),
  },
  TR: {
    "1953": () => import("@/lib/countries/tr/data/trRegions1953").then((m) => m.trRegions1953),
    "2019": () => import("@/lib/countries/tr/data/trRegions").then((m) => m.trRegions),
  },
  GR: {
    "1953": () => import("@/lib/countries/gr/data/grRegions1953").then((m) => m.grRegions1953),
    "2019": () => import("@/lib/countries/gr/data/grRegions").then((m) => m.grRegions),
  },
  AT: {
    "1953": () => import("@/lib/countries/at/data/atRegions1953").then((m) => m.atRegions1953),
    "2019": () => import("@/lib/countries/at/data/atRegions").then((m) => m.atRegions),
  },
  FI: {
    "1953": () => import("@/lib/countries/fi/data/fiRegions1953").then((m) => m.fiRegions1953),
    "2019": () => import("@/lib/countries/fi/data/fiRegions").then((m) => m.fiRegions),
  },
  DD: {
    "1953": () => import("@/lib/countries/dd/data/ddRegions1953").then((m) => m.ddRegions1953),
    "2019": () => import("@/lib/countries/dd/data/ddRegions").then((m) => m.ddRegions),
  },
  SCO: {
    "2019": () => import("@/lib/countries/sco/data/scoRegions").then((m) => m.scoRegions),
  },
  WAL: {
    "2019": () => import("@/lib/countries/wal/data/walRegions").then((m) => m.walRegions),
  },
  // Canada exists only in the 2027 world, so it has no 2019 fallback bundle.
  CA: {
    "2027": () => import("@/lib/countries/ca/data/caRegions2027").then((m) => m.caRegions2027),
  },
  QC: {
    "2027": () => import("@/lib/countries/qc/data/qcRegions").then((m) => m.qcRegions),
  },
  AB: {
    "2027": () => import("@/lib/countries/ab/data/abRegions").then((m) => m.abRegions),
  },
  RTX: {
    "2027": () => import("@/lib/countries/rtx/data/rtxRegions").then((m) => m.rtxRegions),
  },
  NEN: {
    "2027": () => import("@/lib/countries/nen/data/nenRegions").then((m) => m.nenRegions),
  },
  RCA: {
    "2027": () => import("@/lib/countries/rca/data/rcaRegions").then((m) => m.rcaRegions),
  },
  IN: {
    "2027": () => import("@/lib/countries/in/data/inRegions2027").then((m) => m.inRegions2027),
  },
  AU: {
    "2027": () => import("@/lib/countries/au/data/auRegions2027").then((m) => m.auRegions2027),
  },
  KR: {
    "2027": () => import("@/lib/countries/kr/data/krRegions2027").then((m) => m.krRegions2027),
  },
  TW: {
    "2027": () => import("@/lib/countries/tw/data/twRegions2027").then((m) => m.twRegions2027),
  },
  SA: {
    "2027": () => import("@/lib/countries/sa/data/saRegions2027").then((m) => m.saRegions2027),
  },
  IR: {
    "2027": () => import("@/lib/countries/ir/data/irRegions2027").then((m) => m.irRegions2027),
  },
  MX: {
    "2027": () => import("@/lib/countries/mx/data/mxRegions2027").then((m) => m.mxRegions2027),
  },
  ZA: {
    "2027": () => import("@/lib/countries/za/data/zaRegions2027").then((m) => m.zaRegions2027),
  },
  AR: {
    "2027": () => import("@/lib/countries/ar/data/arRegions2027").then((m) => m.arRegions2027),
  },
};

/** The region ids a country seeds for an era, via the same fallback as seeding. */
async function regionRosterFor(countryId: CountryId, era: EraId): Promise<string[]> {
  const byEra = REGION_ROSTERS[countryId];
  if (!byEra) return [];
  const thunk = byEra[era] ?? byEra["2019"];
  if (!thunk) return [];
  const regions = await thunk();
  return regions.map((r) => String(r._id));
}

export interface CoverageRow {
  countryId: CountryId;
  era: EraId;
  regionId: string;
  /** null when the region has no substrate at all. */
  units: number | null;
  /** Sum of unit electorate shares; must be ~1 when units exist. */
  shareSum: number | null;
  /** Set when the year-driven path was exercised rather than the preset path. */
  year: number | null;
}

/** An era anchor year is its id — the era ids ARE their anchor years. */
function anchorYearFor(era: EraId): number {
  return Number(era);
}

/**
 * Derive coverage rows for one country across every era it seeds in.
 *
 * Each region is probed twice: once on the preset path (`year: null`, what a
 * freshly seeded world reads) and once on the year-driven path at the era
 * anchor (what a world reads once the era clock is live). Both must resolve —
 * the year path degrades to the preset path internally, so a null there is a
 * structural gap rather than an interpolation miss.
 */
export async function coverageForCountry(countryId: CountryId): Promise<CoverageRow[]> {
  const rows: CoverageRow[] = [];
  for (const era of COVERAGE_ERAS) {
    const regionIds = await regionRosterFor(countryId, era);
    const preset = presetForEra(era);
    const year = anchorYearFor(era);
    for (const regionId of regionIds) {
      for (const yearCtx of [null, { year, startingYear: year }]) {
        const derived = deriveGranularElectorateUnits(
          countryId,
          regionId,
          preset,
          null,
          null,
          null,
          yearCtx ?? undefined
        );
        rows.push({
          countryId,
          era,
          regionId,
          units: derived ? derived.units.length : null,
          shareSum: derived ? derived.units.reduce((s, u) => s + u.share, 0) : null,
          year: yearCtx ? yearCtx.year : null,
        });
      }
    }
  }
  return rows;
}

/** Rows that would be a zero electorate once the archetype fallback is gone. */
export function failingRows(rows: CoverageRow[]): CoverageRow[] {
  return rows.filter(
    (r) => r.units === null || r.units < 1 || r.shareSum === null || Math.abs(r.shareSum - 1) > 1e-6
  );
}
