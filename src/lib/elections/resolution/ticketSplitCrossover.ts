/**
 * Ticket-split crossover: derive Zweitstimmen (second votes) from Erststimmen.
 *
 * German voters split their ballot: the Erststimme backs a local candidate,
 * while the Zweitstimme expresses a party preference and decides the chamber.
 * The Leihstimme is a CDU/CSU voter lending the FDP a second vote to clear
 * the 5% hurdle.
 *
 * The model is PARTY-TO-PARTY, not by demographic bucket. The vote tally
 * stores only `totalVotes` per candidate (no per-bucket breakdown), and ticket
 * splitting is measured as party-to-party shares.
 *
 * Rates are era-scoped: the two-vote ballot only began in 1953, and
 * deliberate splitting plus FDP lending are features of 1961 onward. Rates
 * are deliberately conservative: they shift seats, so they sit at the low end
 * of the surveyed range rather than the headline figures.
 */

import { largestRemainderAllocate } from "@/lib/redistricting/budget";

/** A single directed crossover: `rate` of `fromParty`'s first votes move. */
export interface PartyCrossoverRate {
  /** Party slug as in `DE_PARTY_SLUG_TO_NAME`, e.g. "cdu". */
  fromParty: string;
  toParty: string;
  /** Fraction of `fromParty`'s Erststimmen that switch. 0–0.3. */
  rate: number;
}

/**
 * 1953 West Germany. The two-vote ballot is one election old and split-ticket
 * voting is marginal, so only the two junior Adenauer partners draw anything,
 * and barely. A near-zero table here is the historically honest reading, not a
 * placeholder.
 */
export const CROSSOVER_RATES_1953: PartyCrossoverRate[] = [
  { fromParty: "cdu", toParty: "dp", rate: 0.02 },
  { fromParty: "cdu", toParty: "gbbhe", rate: 0.015 },
  { fromParty: "cdu", toParty: "fdp", rate: 0.02 },
  { fromParty: "spd", toParty: "gbbhe", rate: 0.01 },
];

/**
 * 1991 (post-reunification). The Leihstimme is established practice by now and
 * the PDS holds an eastern base that draws second votes from the SPD.
 */
export const CROSSOVER_RATES_1991: PartyCrossoverRate[] = [
  { fromParty: "cdu", toParty: "fdp", rate: 0.06 },
  { fromParty: "csu", toParty: "fdp", rate: 0.05 },
  { fromParty: "spd", toParty: "grn", rate: 0.05 },
  { fromParty: "spd", toParty: "pds", rate: 0.03 },
];

/**
 * Modern. Splitting is at its widest: Green second votes lent by SPD voters,
 * FDP second votes lent by CDU/CSU voters, and a Linke eastern base.
 */
export const CROSSOVER_RATES_MODERN: PartyCrossoverRate[] = [
  { fromParty: "cdu", toParty: "fdp", rate: 0.07 },
  { fromParty: "cdu", toParty: "grn", rate: 0.02 },
  { fromParty: "csu", toParty: "fdp", rate: 0.05 },
  { fromParty: "spd", toParty: "grn", rate: 0.07 },
  { fromParty: "spd", toParty: "lnk", rate: 0.03 },
  { fromParty: "grn", toParty: "spd", rate: 0.03 },
];

/** Crossover table for a seed preset. Unknown presets get the modern table. */
export function crossoverRatesForPreset(preset: string | undefined): PartyCrossoverRate[] {
  switch (preset) {
    case "1953-default":
      return CROSSOVER_RATES_1953;
    case "1991-default":
      return CROSSOVER_RATES_1991;
    default:
      return CROSSOVER_RATES_MODERN;
  }
}

export interface ErststimmeInput {
  /** Live party id (`sequentialId` as a string), as stored on the tally. */
  partyId: string;
  votes: number;
}

export interface ZweitstimmeOutput {
  partyId: string;
  votes: number;
}

/**
 * Derive Zweitstimmen from Erststimmen.
 *
 * `slugToPartyId` maps the rate table's slugs onto the live party ids on the
 * tally, and is built per world by `buildDEPartySlugToSeqId` — it only contains
 * parties that exist under the active preset, so a rule naming a party the
 * world does not have is skipped rather than inventing votes for it.
 *
 * Total ballots are conserved: crossover moves votes between parties and never
 * creates or destroys them. A party receiving votes but casting none of its own
 * still appears in the output.
 */
export function deriveZweitstimmen(
  erststimmen: ErststimmeInput[],
  rates: PartyCrossoverRate[],
  slugToPartyId: Record<string, string>
): ZweitstimmeOutput[] {
  const zweitstimmen: Record<string, number> = {};
  for (const e of erststimmen) zweitstimmen[e.partyId] = 0;

  // Resolve the slug-keyed table to live party ids once, dropping any rule
  // whose parties are absent under this preset.
  const resolved = rates.flatMap((rule) => {
    const from = slugToPartyId[rule.fromParty];
    const to = slugToPartyId[rule.toParty];
    if (!from || !to || from === to || rule.rate <= 0) return [];
    return [{ from, to, rate: rule.rate }];
  });

  const outgoingByParty = new Map<string, { to: string; rate: number }[]>();
  for (const rule of resolved) {
    const list = outgoingByParty.get(rule.from);
    if (list) list.push(rule);
    else outgoingByParty.set(rule.from, [rule]);
  }

  let totalBallots = 0;
  for (const { partyId: fromParty, votes } of erststimmen) {
    if (votes <= 0) continue;
    totalBallots += votes;
    const outgoing = outgoingByParty.get(fromParty) ?? [];

    // Clamp so a party can never lend out more than it received.
    let totalRate = outgoing.reduce((sum, r) => sum + r.rate, 0);
    const scale = totalRate > 1 ? 1 / totalRate : 1;
    if (totalRate > 1) totalRate = 1;

    zweitstimmen[fromParty] += votes * (1 - totalRate);
    for (const rule of outgoing) {
      zweitstimmen[rule.to] = (zweitstimmen[rule.to] ?? 0) + votes * rule.rate * scale;
    }
  }

  const rows = Object.entries(zweitstimmen).sort(([a], [b]) => a.localeCompare(b));
  const apportioned = largestRemainderAllocate(
    Math.round(totalBallots),
    rows.map(([, votes]) => votes)
  );
  return rows.map(([partyId], index) => ({
    partyId,
    votes: apportioned[index],
  }));
}

/**
 * Zweitstimmen must sum to the Erststimmen total — crossover redistributes
 * ballots.
 */
export function validateZweitstimmenSum(
  erststimmen: ErststimmeInput[],
  zweitstimmen: ZweitstimmeOutput[]
): boolean {
  const erstsumme = erststimmen.reduce((s, e) => s + Math.max(0, e.votes), 0);
  const zweisumme = zweitstimmen.reduce((s, z) => s + z.votes, 0);
  return zweisumme === Math.round(erstsumme);
}
