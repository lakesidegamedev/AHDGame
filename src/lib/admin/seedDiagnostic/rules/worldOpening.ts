/** What one seeded country has in place on its first turn. */
export interface CountryOpening {
  countryId: string;
  /** Seats of the lower chamber, and how many of them have a holder. */
  chamberSeats: number;
  seatedSeats: number;
  /** Scheduled races that are not for a president or governor. */
  legislativeRaces: number;
  /** Holders per national office. */
  executives: Readonly<Record<string, number>>;
  /** National offices with a scheduled election. */
  contestedExecutives: readonly string[];
  /** Average opening organization of each party. */
  partyStrengths: readonly number[];
  regions: number;
  regionsWithRatings: number;
  regionsWithBudget: number;
  /** Opening national balance as a share of GDP, or null without a budget. */
  balanceShare: number | null;
}

export interface OpeningFault {
  id: string;
  metric: string;
  expected: string | number;
  actual: string | number | null;
  severity: "critical" | "warn";
}

/** Share of a chamber that must have a holder on turn 1. */
export const MIN_SEATED_SHARE = 0.95;
/** Largest opening surplus or deficit that is plausible, as a share of GDP. */
export const MAX_OPENING_SURPLUS_SHARE = 0.03;
export const MAX_OPENING_DEFICIT_SHARE = 0.1;

/** Parties closer together than this were given equal shares, not an election result. */
export const MIN_STRENGTH_SPREAD = 1;

/** Everything wrong with one country's opening. Empty when it is playable. */
export function countryOpeningFaults(opening: CountryOpening): OpeningFault[] {
  const faults: OpeningFault[] = [];
  const add = (
    id: string,
    metric: string,
    expected: string | number,
    actual: string | number | null,
    severity: OpeningFault["severity"]
  ) =>
    faults.push({ id: `opening.${opening.countryId}.${id}`, metric, expected, actual, severity });

  if (opening.seatedSeats < opening.chamberSeats * MIN_SEATED_SHARE)
    add(
      "parliament",
      "seated lower chamber",
      opening.chamberSeats,
      opening.seatedSeats,
      "critical"
    );
  if (opening.seatedSeats > opening.chamberSeats)
    add("overfull", "seated lower chamber", opening.chamberSeats, opening.seatedSeats, "critical");
  if (opening.legislativeRaces === 0)
    add("elections", "scheduled legislative elections", "at least 1", 0, "critical");
  for (const [office, holders] of Object.entries(opening.executives))
    if (holders > 1) add(`executive.${office}`, `holders of ${office}`, 1, holders, "critical");
  for (const office of opening.contestedExecutives)
    if (!opening.executives[office]) add(`vacant.${office}`, `holders of ${office}`, 1, 0, "warn");
  const strengths = opening.partyStrengths;
  if (strengths.length < 2)
    add("strength", "parties with an organization", "at least 2", strengths.length, "warn");
  else if (Math.max(...strengths) - Math.min(...strengths) < MIN_STRENGTH_SPREAD)
    add("strength", "party strengths", "not all equal", Math.round(strengths[0]!), "warn");
  if (opening.regionsWithRatings < opening.regions)
    add("ratings", "regions with ratings", opening.regions, opening.regionsWithRatings, "warn");
  if (opening.regionsWithBudget < opening.regions)
    add("budgets", "regions with a budget", opening.regions, opening.regionsWithBudget, "warn");
  const share = opening.balanceShare;
  if (share === null) add("balance", "national budget", "present", null, "critical");
  else if (share > MAX_OPENING_SURPLUS_SHARE || share < -MAX_OPENING_DEFICIT_SHARE)
    add("balance", "opening balance, % of GDP", "-10 to 3", Math.round(share * 1000) / 10, "warn");
  return faults;
}
