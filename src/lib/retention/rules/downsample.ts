export interface DownsampleCohort {
  protectedBeforeTurn: number;
  keepEveryK: number;
}

export function keepDownsampleTurn(turn: number, cohort: DownsampleCohort): boolean {
  return (turn - cohort.protectedBeforeTurn) % cohort.keepEveryK === 0;
}
