/**
 * Canonical pure-TS FiscalBase loader shared by API routes and offline scripts.
 */

import type { State } from "@/lib/db/types/state";
import type { FiscalBase } from "@/lib/politicalLegislation/costEngine";
import type { LawCountryId } from "@/lib/politicalLegislation/types";

import { caRegions2027 } from "@/lib/countries/ca/data/caRegions2027";
import { cnRegions1953 } from "@/lib/countries/cn/data/cnRegions1953";
import { cnRegions1991 } from "@/lib/countries/cn/data/cnRegions1991";
import { cnRegions2027 } from "@/lib/countries/cn/data/cnRegions2027";
import { ddRegions1953 } from "@/lib/countries/dd/data/ddRegions1953";
import { deRegions1953 } from "@/lib/countries/de/data/deRegions1953";
import { deRegions1991 } from "@/lib/countries/de/data/deRegions1991";
import { deRegions2027 } from "@/lib/countries/de/data/deRegions2027";
import { jpRegions1953 } from "@/lib/countries/jp/data/jpRegions1953";
import { jpRegions1991 } from "@/lib/countries/jp/data/jpRegions1991";
import { jpRegions2027 } from "@/lib/countries/jp/data/jpRegions2027";
import { ruRegions1953 } from "@/lib/countries/ru/data/ruRegions1953";
import { ruRegions1991 } from "@/lib/countries/ru/data/ruRegions1991";
import { ruRegions2027 } from "@/lib/countries/ru/data/ruRegions2027";
import { ukRegions1953 } from "@/lib/countries/uk/data/ukRegions1953";
import { ukRegions1991 } from "@/lib/countries/uk/data/ukRegions1991";
import { ukRegions2027 } from "@/lib/countries/uk/data/ukRegions2027";
import { states1953 } from "@/lib/countries/us/data/usStates1953";
import { states1991 } from "@/lib/countries/us/data/usStates1991";
import { states2027 } from "@/lib/countries/us/data/usStates2027";

type SeedEraYear = 1953 | 1991 | 2027;

const GDP_MILLIONS = 1_000_000;

const REGION_SEEDS: Record<SeedEraYear, Partial<Record<LawCountryId, readonly State[]>>> = {
  1953: {
    US: states1953,
    UK: ukRegions1953,
    RU: ruRegions1953,
    DD: ddRegions1953,
    DE: deRegions1953,
    JP: jpRegions1953,
    CN: cnRegions1953,
  },
  1991: {
    US: states1991,
    UK: ukRegions1991,
    RU: ruRegions1991,
    DE: deRegions1991,
    JP: jpRegions1991,
    CN: cnRegions1991,
  },
  2027: {
    US: states2027,
    UK: ukRegions2027,
    RU: ruRegions2027,
    DE: deRegions2027,
    CA: caRegions2027,
    JP: jpRegions2027,
    CN: cnRegions2027,
  },
};

function resolveSeedEraYear(year: number): SeedEraYear {
  if (year <= 1970) return 1953;
  if (year <= 2005) return 1991;
  return 2027;
}

function fiscalBaseFromStates(states: readonly State[]): FiscalBase {
  let gdp = 0;
  let population = 0;
  for (const state of states) {
    gdp += (state.gdp ?? 0) * GDP_MILLIONS;
    population += state.population ?? 0;
  }
  return { gdp, population };
}

export interface LoadedCountryFiscalBase {
  countryId: LawCountryId;
  eraYear: SeedEraYear;
  base: FiscalBase;
  regionCount: number;
}

export function loadCountryFiscalBases(
  year: number,
  countryFilter?: readonly LawCountryId[]
): LoadedCountryFiscalBase[] {
  const eraYear = resolveSeedEraYear(year);
  const table = REGION_SEEDS[eraYear];
  const entries = (
    Object.entries(table) as Array<[LawCountryId, readonly State[] | undefined]>
  ).filter(
    ([cid, states]) =>
      states !== undefined &&
      states.length > 0 &&
      (countryFilter == null || countryFilter.includes(cid))
  );
  return entries.map(([countryId, states]) => ({
    countryId,
    eraYear,
    base: fiscalBaseFromStates(states ?? []),
    regionCount: (states ?? []).length,
  }));
}
