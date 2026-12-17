/** Regions whose executive has a title other than the country-level one. */
export const UK_REGIONAL_EXECUTIVE_TITLES: Readonly<Record<string, string>> = {
  LON: "Mayor of London",
};

const FIRST_MINISTER_REGIONS = new Set(["SCO", "WAL", "NIR"]);

export function ukRegionalExecutiveTitle(stateId: string): string | null {
  return (
    UK_REGIONAL_EXECUTIVE_TITLES[stateId] ??
    (FIRST_MINISTER_REGIONS.has(stateId) ? "First Minister" : null)
  );
}
