/** Regions whose executive has a title other than the country-level one. */
export const IE_REGIONAL_EXECUTIVE_TITLES: Readonly<Record<string, string>> = {
  DUB: "Lord Mayor of Dublin",
  COR: "Lord Mayor of Cork",
  LIM: "Mayor of Limerick",
  GAL: "Mayor of Galway",
};

export function ieRegionalExecutiveTitle(stateId: string): string {
  return IE_REGIONAL_EXECUTIVE_TITLES[stateId] ?? "Cathaoirleach";
}
