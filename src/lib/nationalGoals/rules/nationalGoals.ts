import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { NationalGoal, NationalGoalKind, NationalTie } from "@/lib/db/types/nationalGoals";

/** Two game years to deliver a set of goals. */
export const NATIONAL_GOALS_TURNS = 96;
/** Approval points a government earns for each goal it delivers. */
export const NATIONAL_GOAL_APPROVAL = 2;

export interface CountryReading {
  unemployment: number | null;
  inflation: number | null;
  /** Public debt as a percentage of GDP. */
  debt: number | null;
  growth: number | null;
  approval: number | null;
  rivalGrowth: number | null;
  /** Relations with the partner, -100 to 100. */
  partnerStanding: number;
  atWar: boolean;
}

/** Which way each goal's figure has to move. */
const LOWER_IS_BETTER: ReadonlySet<NationalGoalKind> = new Set(["jobs", "prices", "debt", "peace"]);

function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export function readingFor(kind: NationalGoalKind, reading: CountryReading): number | null {
  switch (kind) {
    case "jobs":
      return reading.unemployment;
    case "prices":
      return reading.inflation;
    case "debt":
      return reading.debt;
    case "growth":
      return reading.growth;
    case "approval":
      return reading.approval;
    case "outgrow":
      return reading.growth === null || reading.rivalGrowth === null
        ? null
        : tenth(reading.growth - reading.rivalGrowth);
    case "partner":
      return reading.partnerStanding;
    case "peace":
      return reading.atWar ? 1 : 0;
  }
}

export function goalMet(goal: Pick<NationalGoal, "kind" | "target">, value: number | null) {
  if (value === null) return false;
  return LOWER_IS_BETTER.has(goal.kind) ? value <= goal.target : value >= goal.target;
}

/** How far along a goal is, 0 to 1. */
export function goalProgress(goal: NationalGoal, value: number | null): number {
  if (goal.metTurn != null) return 1;
  const span = goal.target - goal.start;
  if (value === null || span === 0) return 0;
  return Math.max(0, Math.min(1, (value - goal.start) / span));
}

interface Candidate {
  kind: NationalGoalKind;
  start: number;
  target: number;
  need: number;
}

/**
 * Three goals drawn from the country's own figures: one abroad and the two
 * domestic problems that press hardest. Every target asks for a real change
 * from today, so nothing starts out finished.
 */
export function chooseNationalGoals(reading: CountryReading): NationalGoal[] {
  const { unemployment, inflation, debt, growth, approval } = reading;
  const gap = readingFor("outgrow", reading);
  const home: Candidate[] = [];
  if (unemployment !== null && unemployment > 5)
    home.push({
      kind: "jobs",
      start: tenth(unemployment),
      target: tenth(Math.max(4.5, unemployment - 2)),
      need: (unemployment - 5) / 5,
    });
  if (inflation !== null && inflation > 3)
    home.push({
      kind: "prices",
      start: tenth(inflation),
      target: tenth(Math.max(2.5, inflation * 0.7)),
      need: (inflation - 3) / 5,
    });
  if (debt !== null && debt > 60)
    home.push({
      kind: "debt",
      start: tenth(debt),
      target: tenth(Math.max(60, debt - 5)),
      need: (debt - 60) / 80,
    });
  if (approval !== null && approval < 90)
    home.push({
      kind: "approval",
      start: tenth(approval),
      target: tenth(Math.min(95, approval + 5)),
      need: Math.max(0.05, (50 - approval) / 25),
    });
  if (gap !== null && gap < 0)
    home.push({ kind: "outgrow", start: gap, target: 0.5, need: 0.3 + Math.min(0.5, -gap / 10) });
  if (growth !== null)
    home.push({
      kind: "growth",
      start: tenth(growth),
      target: tenth(Math.max(2, growth + 0.5)),
      need: growth < 1 ? 0.6 : 0.04,
    });
  home.sort((a, b) => b.need - a.need || a.kind.localeCompare(b.kind));

  const abroad: Candidate = reading.atWar
    ? { kind: "peace", start: 1, target: 0, need: 1 }
    : {
        kind: "partner",
        start: reading.partnerStanding,
        target: Math.min(100, reading.partnerStanding + 20),
        need: 1,
      };
  const chosen = goalMet(abroad, abroad.start) ? home.slice(0, 3) : [abroad, ...home.slice(0, 2)];
  return chosen.map(({ kind, start, target }) => ({ kind, start, target }));
}

export interface TieEvidence {
  countryId: CountryId;
  atWar: boolean;
  sameWarSide: boolean;
  embargoed: boolean;
  /** Relations built up in play, -100 to 100. */
  standing: number;
  /** Shared outlook between the two governments, 0 to 1, when it is tracked. */
  similarity: number | null;
  sharedOrganizations: number;
  /** Share of this country's trade done with the other, 0 to 1. */
  tradeShare: number;
  /** Size of the other economy relative to this one. */
  sizeRatio: number;
}

/** 1 for an equal economy, falling to 0 at ten times larger or smaller. */
function peerWeight(sizeRatio: number): number {
  if (!(sizeRatio > 0)) return 0;
  return Math.max(0, 1 - Math.abs(Math.log10(sizeRatio)));
}

function rivalry(e: TieEvidence): { score: number; reason: string } {
  const outlook = e.similarity === null ? 0 : (0.5 - e.similarity) * 40;
  const peer = peerWeight(e.sizeRatio) * 20;
  const score =
    (e.atWar ? 200 : 0) +
    (e.embargoed ? 50 : 0) -
    e.standing * 0.5 +
    outlook +
    peer -
    e.sharedOrganizations * 8 -
    (e.sameWarSide ? 80 : 0);
  const reason = e.atWar
    ? "You are at war."
    : e.embargoed
      ? "An embargo stands between you."
      : e.standing <= -10
        ? "Relations are already poor."
        : outlook > peer
          ? "Your governments stand on opposite sides of world politics."
          : "Your economies are close in size and compete.";
  return { score, reason };
}

function kinship(e: TieEvidence): { score: number; reason: string } {
  const trade = Math.min(1, e.tradeShare * 2) * 40;
  const clubs = Math.min(30, e.sharedOrganizations * 10);
  const outlook = e.similarity === null ? 0 : (e.similarity - 0.5) * 40;
  const score =
    trade +
    clubs +
    outlook +
    e.standing * 0.5 +
    peerWeight(e.sizeRatio) * 5 +
    (e.sameWarSide ? 40 : 0) -
    (e.atWar ? 400 : 0) -
    (e.embargoed ? 100 : 0);
  const reason = e.sameWarSide
    ? "You fight on the same side."
    : trade >= clubs && trade >= outlook && trade > 4
      ? `It handles ${Math.round(e.tradeShare * 100)}% of your trade.`
      : clubs >= outlook && clubs > 0
        ? "You belong to the same international organizations."
        : e.standing >= 10
          ? "Relations are already warm."
          : "Your governments see the world in a similar way.";
  return { score, reason };
}

function strongest(
  evidence: readonly TieEvidence[],
  rate: (e: TieEvidence) => { score: number; reason: string }
): NationalTie | null {
  let best: { countryId: CountryId; score: number; reason: string } | null = null;
  for (const e of evidence) {
    const { score, reason } = rate(e);
    if (
      !best ||
      score > best.score ||
      (score === best.score && e.countryId.localeCompare(best.countryId) < 0)
    )
      best = { countryId: e.countryId, score, reason };
  }
  return best && { countryId: best.countryId, reason: best.reason };
}

export function chooseTies(evidence: readonly TieEvidence[]): {
  rival: NationalTie | null;
  partner: NationalTie | null;
} {
  const rival = strongest(evidence, rivalry);
  const friendly = evidence.filter((e) => e.countryId !== rival?.countryId && !e.atWar);
  return { rival, partner: strongest(friendly, kinship) };
}
