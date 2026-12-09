import type { State } from "@/lib/db/types/state";
import { trRegions } from "./trRegions";
import { allocatePopulationTotal } from "@/lib/seeds/rules/populationAllocation";
import { scaleRegionalGdpToNational } from "@/lib/seeds/reference/rules/anchorBudget1991";
import { gdp1991LegacyLcu } from "@/lib/constants/fiscalAnchors1991";
import { POPULATION_TOTALS_1991 } from "@/lib/seeds/reference/populationTotals1991";

/**
 * 1990 census population in Turkey's seven geographic regions. Ankara province
 * is split from Central Anatolia to match the existing simulation region IDs.
 * The 1990 census gives Ankara 3,236,378 and Central Anatolia 9,913,306.
 * Source: Union of Municipalities of Türkiye, 1990 General Population Census
 * definitive results, https://www.tbb.gov.tr/sites/default/files/online/dergiler/2002_ocak/files/basic-html/page7.html
 * The 1990 national total is also confirmed by TÜİK's census series.
 * Regional census shares are normalized to the dated 1991 national total.
 * GDP: existing regional weights scaled to the sourced 1991 national nominal
 * total in old lira (WDI NY.GDP.MKTP.CN, see fiscalAnchors1991.ts). The Senate was abolished in 1980.
 */
export const TR_1991_REGION_POPULATION: Readonly<Record<string, number>> = {
  TR_IST: 13_295_878,
  TR_ANK: 3_236_378,
  TR_IZM: 7_594_977,
  TR_MED: 7_026_489,
  TR_BLA: 8_136_713,
  TR_ESA: 5_348_512,
  TR_SEA: 5_157_160,
  TR_CEN: 6_676_928,
};

export const trRegions1991: State[] = scaleRegionalGdpToNational(
  allocatePopulationTotal(
    trRegions.map((region) => ({
      ...region,
      population: TR_1991_REGION_POPULATION[region._id],
      stateSenateSeats: 0,
    })),
    POPULATION_TOTALS_1991.TR.population
  ),
  gdp1991LegacyLcu("TR")
);
