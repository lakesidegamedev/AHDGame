import { atRegions } from "@/lib/countries/at/data/atRegions";
import { esRegions } from "@/lib/countries/es/data/esRegions";
import { fiRegions } from "@/lib/countries/fi/data/fiRegions";
import { frRegions } from "@/lib/countries/fr/data/frRegions";
import { grRegions } from "@/lib/countries/gr/data/grRegions";
import { itRegions } from "@/lib/countries/it/data/itRegions";
import { ngRegions } from "@/lib/countries/ng/data/ngRegions";
import { seRegions } from "@/lib/countries/se/data/seRegions";
import { trRegionsModern } from "@/lib/countries/tr/data/trRegionsModern";
import { scaleRegions2019 } from "@/lib/seeds/shared/scaleRegions2019";

/**
 * 2019-default regional rosters projected onto the 2019 national budget
 * population and GDP anchors. Relative regional shares are preserved from the
 * existing authored tables; `gdp` remains in millions of local currency.
 */
export const AT_REGIONS_2019 = scaleRegions2019(atRegions, 8_900_000, 5_300_000);
export const ES_REGIONS_2019 = scaleRegions2019(esRegions, 47_000_000, 93_400_000);
export const FI_REGIONS_2019 = scaleRegions2019(fiRegions, 5_500_000, 1_000_000);
export const FR_REGIONS_2019 = scaleRegions2019(frRegions, 67_000_000, 11_700_000);
export const GR_REGIONS_2019 = scaleRegions2019(grRegions, 10_700_000, 5_600_000);
export const IT_REGIONS_2019 = scaleRegions2019(itRegions, 60_400_000, 1_670_000_000);
export const NG_REGIONS_2019 = scaleRegions2019(ngRegions, 200_000_000, 144_000_000);
export const SE_REGIONS_2019 = scaleRegions2019(seRegions, 10_300_000, 2_300_000);
export const TR_REGIONS_2019 = scaleRegions2019(trRegionsModern, 83_400_000, 26_200_000);
