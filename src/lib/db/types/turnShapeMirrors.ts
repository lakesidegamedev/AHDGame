// Match the turn engine shapes without making persisted types depend on its modules.
export type NppCorpStrategy = "expand" | "harvest" | "defend" | "retrench" | "pivot";

export interface NppStrategyState {
  id: NppCorpStrategy;
  adoptedTurn: number;
  baselineScore: number;
  lastScore?: number;
  scores?: Partial<Record<NppCorpStrategy, number>>;
}

export interface SubhourStepStamp {
  turn: number;
  fraction: number;
}

export interface SubhourBaseValue {
  base: number;
  written: number;
}

export interface SubhourGrowthMetricBase {
  turn: number;
  gdpGrowth: SubhourBaseValue;
}

export interface SubhourInflationBase {
  turn: number;
  inflationRate: SubhourBaseValue;
  householdPriceIndex: SubhourBaseValue;
}

export interface SubhourForexBase {
  turn: number;
  rate: SubhourBaseValue;
  macroTarget?: SubhourBaseValue;
}

export interface TurnBuild {
  commit: string;
  engineVersion?: string;
}

export interface TurnMemoryPeak {
  peakRssMb: number;
  peakHeapUsedMb: number;
  peakHeapPhase?: string;
}
