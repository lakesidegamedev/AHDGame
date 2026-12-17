/**
 * Board removal of a CEO. Pure data in, plain data out: no DB, no clock, no randomness.
 */

export const CEO_OUSTER_COOLDOWN_TURNS = 48;
export const CEO_OUSTER_PRICE_PENALTY_TURNS = 20;
export const CEO_OUSTER_PRICE_MULTIPLIER = 0.95;

export interface CeoOusterPricePenalty {
  multiplier: number;
  untilTurn: number;
}

export interface CeoOusterSituation {
  ceoName: string;
  ayes: number;
  nos: number;
  earningsHistory?: readonly number[];
  sharePrice?: number;
  fundamentalSharePrice?: number;
  liquidCapital?: number;
  dividendRate?: number;
  financialDistressSinceTurn?: number;
  currentTurn?: number;
  ceoSalary?: number;
  ceoInterim?: boolean;
  formerCeoCanReturn: boolean;
  seed?: string;
}

export const CEO_OUSTER_DESCRIPTIONS = [
  "Directors cited negative cash reserves of {cash} and a financial distress period that has lasted {distressTurns}.",
  "The board pointed to an insolvent balance sheet, with cash below zero at {cash}, as the reason for removing {ceoName}.",
  "With liabilities pressing on a cash position of {cash}, directors said the company could not wait another term under {ceoName}.",
  "The board voted to remove {ceoName} after {distressTurns} of financial distress left the company short of cash.",
  "Directors warned that the company was running out of money, citing a cash shortfall of {cash}, and ended {ceoName}'s leadership.",
  "The latest period closed with a loss of {loss}, and the board said {ceoName} had no credible path back to profit.",
  "Directors removed {ceoName} after the company posted a loss of {loss} in its most recent results.",
  "A loss of {loss} in the latest reporting period convinced the board that {ceoName} should step aside.",
  "The board acted after a reported loss of {loss}, saying the company needs a new direction.",
  "With the last period showing a loss of {loss}, directors voted to replace {ceoName}.",
  "Earnings fell from {priorIncome} to {lastIncome}, and the board said the decline had gone on long enough under {ceoName}.",
  "The board removed {ceoName} after income dropped from {priorIncome} to {lastIncome} in the latest period.",
  "Directors pointed to weakening results, with income sliding from {priorIncome} to {lastIncome}, as their reason to replace {ceoName}.",
  "A decline from {priorIncome} to {lastIncome} in recent earnings led the board to end {ceoName}'s term.",
  "The board said the company was losing ground, noting earnings moved from {priorIncome} down to {lastIncome}, and removed {ceoName}.",
  "Shares trade at {price}, about {priceDropPct}% below the company's {fairValue} fundamental value, and the board blamed {ceoName}.",
  "With the share price at {price} against a fundamental value of {fairValue}, directors said {ceoName} had lost investor confidence.",
  "The board removed {ceoName} after the stock slipped to {price}, {priceDropPct}% under its estimated fundamental value of {fairValue}.",
  "Directors cited a share price of {price}, below the {fairValue} fundamental value, as a sign that {ceoName} should go.",
  "The stock's gap to fair value, {price} against {fairValue}, was too wide for the board to keep {ceoName} in charge.",
  "The board removed {ceoName} while the dividend stands at {dividendRate}%, saying investors deserve a clearer return.",
  "Directors objected to a salary of {salary} while the dividend rate sits at {dividendRate}%, and voted out {ceoName}.",
  "With the dividend at {dividendRate}%, the board said {ceoName} had not delivered enough value for shareholders.",
  "Directors removed {ceoName} after deciding the company's {dividendRate}% payout and executive pay of {salary} did not match performance.",
  "With {ceoName} serving on an interim basis, the board decided to clear the leadership question and open a fresh vote.",
  "The board removed interim CEO {ceoName}, saying the company needs a permanent leader chosen by the directors.",
  "Directors voted out {ceoName} after concluding the interim arrangement had delayed long-term decisions.",
  "The board voted to remove {ceoName}, saying it had lost confidence in the direction of the company.",
  "Directors decided a change at the top was needed and voted to remove {ceoName} as CEO.",
  "After a review of leadership, the board concluded that {ceoName} should step down as CEO.",
] as const;

interface DescriptionBucket {
  start: number;
  count: number;
}

function formatWhole(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return Math.round(n).toLocaleString("en-US");
}

function formatPrice(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function formatRate(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function selectBucket(situation: CeoOusterSituation): DescriptionBucket {
  const earnings = situation.earningsHistory ?? [];
  const lastIncome = earnings.length > 0 ? earnings[earnings.length - 1] : 0;
  const priorIncome = earnings.length > 1 ? earnings[earnings.length - 2] : undefined;
  const cash = situation.liquidCapital ?? 0;
  const sharePrice = situation.sharePrice ?? 0;
  const fundamentalPrice = situation.fundamentalSharePrice ?? 0;
  const distressed = situation.financialDistressSinceTurn != null || cash < 0;
  const belowFundamental =
    fundamentalPrice > 0 && sharePrice > 0 && sharePrice < fundamentalPrice * 0.95;
  const salaryHeavy =
    (situation.ceoSalary ?? 0) > 0 &&
    lastIncome >= 0 &&
    (situation.ceoSalary ?? 0) * 20 > lastIncome;
  const weakPayout = (situation.dividendRate ?? 0) <= 1 || salaryHeavy;

  if (distressed) return { start: 0, count: 5 };
  if (lastIncome < 0) return { start: 5, count: 5 };
  if (priorIncome != null && lastIncome < priorIncome) return { start: 10, count: 5 };
  if (belowFundamental) return { start: 15, count: 5 };
  if (situation.ceoInterim) return { start: 24, count: 3 };
  if (weakPayout) return { start: 20, count: 4 };
  return { start: 27, count: 3 };
}

export function pickCeoOusterDescription(situation: CeoOusterSituation): string {
  const earnings = situation.earningsHistory ?? [];
  const lastIncome = earnings.length > 0 ? earnings[earnings.length - 1] : 0;
  const priorIncome = earnings.length > 1 ? earnings[earnings.length - 2] : 0;
  const cash = situation.liquidCapital ?? 0;
  const sharePrice = situation.sharePrice ?? 0;
  const fundamentalPrice = situation.fundamentalSharePrice ?? 0;
  const priceDropPct =
    fundamentalPrice > 0
      ? Math.abs(Math.round(((sharePrice - fundamentalPrice) / fundamentalPrice) * 100))
      : 0;
  const distressTurnCount =
    situation.financialDistressSinceTurn != null
      ? Math.max(
          1,
          (situation.currentTurn ?? situation.financialDistressSinceTurn) -
            situation.financialDistressSinceTurn
        )
      : 1;
  const distressTurns = `${distressTurnCount} ${distressTurnCount === 1 ? "turn" : "turns"}`;
  const bucket = selectBucket(situation);
  const seed = situation.seed ?? `${situation.ceoName}:${situation.currentTurn ?? 0}`;
  const index = bucket.start + (hashSeed(seed) % bucket.count);
  const template = CEO_OUSTER_DESCRIPTIONS[index] ?? CEO_OUSTER_DESCRIPTIONS[27];
  const values: Record<string, string> = {
    ceoName: situation.ceoName.trim() || "The chief executive",
    cash: formatWhole(Math.abs(cash)),
    distressTurns: String(distressTurns),
    loss: formatWhole(Math.abs(lastIncome)),
    priorIncome: formatWhole(priorIncome),
    lastIncome: formatWhole(lastIncome),
    price: formatPrice(sharePrice),
    fairValue: formatPrice(fundamentalPrice),
    priceDropPct: String(priceDropPct),
    dividendRate: formatRate(situation.dividendRate ?? 0),
    salary: formatWhole(situation.ceoSalary ?? 0),
  };
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
}

export function buildCeoOusterNews(
  corpName: string,
  situation: CeoOusterSituation
): { title: string; content: string } {
  const ceoName = situation.ceoName.trim() || "The chief executive";
  const title = `${corpName} CEO OUSTED BY BOARD OF DIRECTORS`;
  const description = pickCeoOusterDescription(situation);
  const penaltyPct = Math.round((1 - CEO_OUSTER_PRICE_MULTIPLIER) * 100);
  const lines = [
    `Ayes: ${situation.ayes}, Nos: ${situation.nos}.`,
    description,
    `${ceoName} has been removed as CEO of ${corpName}. The share price takes a ${penaltyPct}% penalty for the next ${CEO_OUSTER_PRICE_PENALTY_TURNS} turns.`,
    ...(situation.formerCeoCanReturn
      ? [`${ceoName} cannot return to the company as CEO for ${CEO_OUSTER_COOLDOWN_TURNS} turns.`]
      : []),
    "The board may appoint an interim CEO or elect a permanent replacement.",
  ];
  return { title, content: lines.join("\n\n") };
}

export function ceoOusterCooldownRemaining(
  corporation: { ceoOusterCooldowns?: Record<string, number> },
  characterId: string,
  currentTurn: number
): number {
  const until = corporation.ceoOusterCooldowns?.[characterId];
  if (typeof until !== "number" || !Number.isFinite(until)) return 0;
  return Math.max(0, until - currentTurn);
}

export function recordCeoOusterCooldown(
  existing: Record<string, number> | undefined,
  characterId: string,
  currentTurn: number
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [id, until] of Object.entries(existing ?? {})) {
    if (typeof until === "number" && until > currentTurn) next[id] = until;
  }
  next[characterId] = currentTurn + CEO_OUSTER_COOLDOWN_TURNS;
  return next;
}

export function ceoOusterPriceMultiplier(
  penalty: CeoOusterPricePenalty | null | undefined,
  currentTurn: number
): number {
  if (!penalty) return 1;
  if (!Number.isFinite(penalty.multiplier) || penalty.multiplier <= 0) return 1;
  return currentTurn < penalty.untilTurn ? penalty.multiplier : 1;
}
