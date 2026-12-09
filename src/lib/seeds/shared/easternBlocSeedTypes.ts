import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { CountryId } from "@/lib/constants/countries";

export interface EasternBlocSeedConfig {
  countryId: CountryId;
  regions: State[];
  parties: PartySeed[];
  metrics: StateMetrics[];
  baselines: StateMetricBaseline[];
}
