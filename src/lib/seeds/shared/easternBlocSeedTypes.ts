import type { State, StateMetrics } from "@/lib/db/types";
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
