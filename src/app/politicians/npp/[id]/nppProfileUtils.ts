import type { NPP } from "@/lib/db/types/npp";
import { calendarTurn, turnToGameMonth, type CalendarClock } from "@/lib/utils/gameDate";
import { getEconomicPositionName, getSocialPositionName } from "@/lib/utils/politics";
import { formatCount } from "@/lib/ui/numbers";
import { buildCareerHeadline } from "@/lib/nppAutonomy/v7/rules/politicalMemory";

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export interface TurnDateContext {
  currentTurn: number | null;
  startingYear: number;
  clock?: CalendarClock;
}

export interface FormattedTurnTiming {
  turnLabel: string;
  relative: string | null;
  gameMonth: string | null;
  turnsAgo: number | null;
}

/**
 * Formats a turn number into human-readable context: the turn label, how many
 * turns ago it occurred, and the in-game month/year when available.
 */
export function formatTurnTiming(
  turn: number,
  dateCtx?: TurnDateContext | null
): FormattedTurnTiming {
  const safeTurn = Math.max(1, Math.round(Number.isFinite(turn) ? turn : 1));
  const turnLabel = `Turn ${formatCount(safeTurn)}`;
  const currentTurn = dateCtx?.currentTurn ?? null;
  const turnsAgo = currentTurn != null && currentTurn >= safeTurn ? currentTurn - safeTurn : null;

  let relative: string | null = null;
  if (turnsAgo === 0) relative = "This turn";
  else if (turnsAgo === 1) relative = "1 turn ago";
  else if (turnsAgo != null) relative = `${formatCount(turnsAgo)} turns ago`;

  let gameMonth: string | null = null;
  if (dateCtx && Number.isFinite(dateCtx.startingYear)) {
    const calTurn = calendarTurn(safeTurn, dateCtx.clock);
    const { year, month } = turnToGameMonth(calTurn, dateCtx.startingYear);
    const monthName = MONTH_NAMES[month];
    if (monthName) {
      gameMonth = `${monthName} ${year}`;
    }
  }

  return { turnLabel, relative, gameMonth, turnsAgo };
}

/** Clamp a cross-pressure force into [-100, +100] and round to 1 decimal place. */
export function roundForce(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(-100, Math.min(100, value));
  const rounded = Math.round(clamped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Format a rounded force score with an explicit sign when non-zero (e.g. "+35.3", "-18", "0"). */
export function formatForceValue(value: number): string {
  const rounded = roundForce(value);
  if (rounded === 0) return "0";
  const abs = Math.abs(rounded);
  const body = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return rounded > 0 ? `+${body}` : `-${body}`;
}

export function describeForcePull(value: number): {
  direction: "aye" | "nay" | "neutral";
  label: string;
} {
  const rounded = roundForce(value);
  if (rounded > 0) {
    return { direction: "aye", label: `${formatForceValue(rounded)} toward Aye` };
  }
  if (rounded < 0) {
    return { direction: "nay", label: `${formatForceValue(rounded)} toward Nay` };
  }
  return { direction: "neutral", label: "Neutral (0)" };
}

function extractLeadingLevel(text: string): string | null {
  if (!text.startsWith("L")) return null;
  const spaceIdx = text.indexOf(" ");
  if (spaceIdx <= 1) return null;
  const candidate = text.slice(1, spaceIdx);
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (ch < "0" || ch > "9") return null;
  }
  return candidate;
}

/**
 * Translate raw cross-pressure donor narrative labels (e.g.
 * "L3 donor base - stance opposes bill - donors push AGAINST") into clear,
 * plain English without developer shorthand.
 */
export function describeDonorsPull(
  donorsLabel: string | undefined,
  donorForce: number
): string | null {
  const trimmed = donorsLabel?.trim() ?? "";
  if (!trimmed) return null;

  const level = extractLeadingLevel(trimmed);
  const baseLabel = level ? `Level ${level} donor base` : "Donor base";

  if (trimmed.includes("No donor base")) {
    return "No donor base backing this vote.";
  }
  if (trimmed.includes("not policy-coded")) {
    return `${baseLabel} had no clear stance because this bill is not policy-coded.`;
  }
  if (trimmed.includes("no clear policy alignment")) {
    return `${baseLabel} is neutral on this issue.`;
  }
  if (trimmed.includes("weakly aligns")) {
    return `${baseLabel} is split and carries minimal weight here.`;
  }
  if (trimmed.includes("aligns with bill") || donorForce > 0) {
    return `${baseLabel} supports this bill.`;
  }
  if (trimmed.includes("opposes bill") || donorForce < 0) {
    return `${baseLabel} opposes this bill.`;
  }
  return trimmed.replaceAll(" - ", ". ");
}

export function describePersonalityLevel(value: number): string {
  if (value >= 70) return "High";
  if (value >= 40) return "Moderate";
  return "Low";
}

function withIndefiniteArticle(label: string): string {
  const first = label.trim().charAt(0).toLowerCase();
  if (first === "a" || first === "e" || first === "i" || first === "o" || first === "u") {
    return `an ${label}`;
  }
  return `a ${label}`;
}

/**
 * Build a readable, specific biography for an NPP instead of generic boilerplate.
 */
export function buildNppSummary(args: {
  npp: Pick<
    NPP,
    | "name"
    | "party"
    | "currentOffice"
    | "retiredAt"
    | "isTechnocrat"
    | "technocratRole"
    | "policies"
    | "personality"
    | "politicalInfluence"
    | "favorability"
    | "politicalMemory"
  >;
  partyName: string;
  stateName: string;
  officeLabel: string;
  currentTurn: number;
  ledCorporationName?: string | null;
  activeRaceLabel?: string | null;
}): string {
  const {
    npp,
    partyName,
    stateName,
    officeLabel,
    currentTurn,
    ledCorporationName,
    activeRaceLabel,
  } = args;

  const partyPhrase =
    npp.party === "independent" ? "an independent" : withIndefiniteArticle(partyName);

  let roleClause: string;
  if (npp.retiredAt) {
    roleClause =
      officeLabel === "Private Citizen"
        ? "who has retired from active politics"
        : `who previously served as ${officeLabel} and is now retired`;
  } else if (npp.isTechnocrat) {
    roleClause = `serving as a non-partisan technocrat (${npp.technocratRole || officeLabel})`;
  } else if (npp.currentOffice) {
    roleClause = `currently serving as ${officeLabel}`;
  } else {
    roleClause = "currently out of elected office";
  }

  const sentences: string[] = [
    `${npp.name} is ${partyPhrase} politician from ${stateName}, ${roleClause}.`,
  ];

  if (ledCorporationName) {
    sentences.push(`Outside government, they serve as chief executive of ${ledCorporationName}.`);
  } else if (activeRaceLabel) {
    sentences.push(`They are currently running in ${activeRaceLabel}.`);
  }

  const econName = getEconomicPositionName(npp.policies?.economic ?? 0).toLowerCase();
  const socialName = getSocialPositionName(npp.policies?.social ?? 0).toLowerCase();
  const headline = buildCareerHeadline(npp, currentTurn);
  const openParen = headline.indexOf(" (");
  const temperament = openParen > 0 ? headline.slice(0, openParen) : "Pragmatic lawmaker";
  sentences.push(
    `Politically, they are ${econName} on economics and ${socialName} on social issues, with a reputation as ${withIndefiniteArticle(temperament.toLowerCase())}.`
  );

  return sentences.join(" ");
}

/** Formats raw snake_case status strings (e.g. "campaigning", "passed") for UI badges. */
export function formatStatusLabel(status: string): string {
  const words = status.split("_").filter(Boolean);
  if (words.length === 0) return status;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}
