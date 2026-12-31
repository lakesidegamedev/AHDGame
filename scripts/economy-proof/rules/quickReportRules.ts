/** Writes a quick check up in plain words. Pure. */
import type { Limits } from "./limitReportRules";
import type { MarketSummary } from "./marketSummaryRules";
import type { QuickCall, QuickEffect } from "./quickRules";

export interface QuickWorld {
  world: string;
  turn: number;
  capturedAt: string;
  before: Limits;
  after: Limits;
  summary: MarketSummary;
  effects: QuickEffect[];
  claims: {
    metric: string;
    direction: "up" | "down";
    atLeast: number;
    call: QuickCall;
    why: string;
  }[];
  faults: string[];
  /** Extreme markets solved while looking for a broken rule. */
  extremes: number;
}

export interface QuickResult {
  question: string;
  changed: boolean;
  commits: { current: string; proposed: string };
  worlds: QuickWorld[];
  lessons: string[];
  seconds: number;
}

const percent = (value: number) => `${(100 * value).toFixed(1)}%`;
const amount = (metric: string, value: number) =>
  `${value >= 0 ? "+" : ""}${(100 * value).toFixed(2)}${metric.startsWith("level.") ? "%" : " points"}`;
const moved = (before: number, after: number, changed: boolean) =>
  changed && percent(before) !== percent(after)
    ? `${percent(before)} to ${percent(after)}`
    : percent(after);

function limitLines({ before, after, summary }: QuickWorld, changed: boolean): string[] {
  const lines = [
    `Proved limits, averaged over ${after.horizon} turns with these plants and orders:`,
    "",
    `- Final buyers can get at most ${moved(before.mostOrdersFilled, after.mostOrdersFilled, changed)} of what they order, by value.`,
    `- Plants can run at most ${moved(before.mostCapacityRun, after.mostCapacityRun, changed)} of capacity. They ran ${percent(summary.capacityUsed)} this turn.`,
  ];
  const held = Object.entries(after.sectors)
    .filter(([sector, share]) => share < 0.995 || (before.sectors[sector] ?? 1) < 0.995)
    .map(([sector, share]) => `${sector} ${moved(before.sectors[sector] ?? 1, share, changed)}`);
  if (held.length > 0)
    lines.push(`- Even with everything else working for them: ${held.join(", ")}.`);
  const old = new Map(before.goods.map((row) => [row.good, row]));
  const short = after.goods
    .filter((row) => row.coverage < 0.95 || (old.get(row.good)?.coverage ?? 1) < 0.5)
    .sort((a, b) => a.coverage - b.coverage)
    .slice(0, 10);
  if (short.length > 0) {
    lines.push(
      "",
      "| Good | Supply over full need | Final orders fillable at most |",
      "| --- | --- | --- |",
      ...short.map((row) => {
        const was = old.get(row.good) ?? row;
        return `| ${row.good} | ${moved(was.coverage, row.coverage, changed)} | ${moved(was.mostFilled, row.mostFilled, changed)} |`;
      })
    );
  }
  const worth = after.bottlenecks.slice(0, 5);
  if (worth.length > 0)
    lines.push(
      "",
      `Most that 10% more could add to orders filled: ${worth.map((row) => `${row.name} ${(100 * row.addsAtMost).toFixed(1)} points`).join(", ")}.`
    );
  return lines;
}

export function quickReport(result: QuickResult): string {
  const lines = [`# Quick check`, "", result.question, ""];
  for (const world of result.worlds) {
    lines.push(`## ${world.world}, turn ${world.turn}`, "");
    if (world.faults.length > 0)
      lines.push("**Broken rules:**", "", ...world.faults.map((fault) => `- ${fault}`), "");
    for (const claim of world.claims)
      lines.push(
        `- **${claim.call}**: ${claim.metric} ${claim.direction} by ${amount(claim.metric, claim.atLeast)}. ${claim.why}.`
      );
    if (world.claims.length > 0) lines.push("");
    const clear = world.effects
      .filter((row) => row.clear)
      .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
      .slice(0, 12);
    if (result.changed)
      lines.push(
        ...(clear.length > 0
          ? [
              "| First-turn effect | Now | With change | Difference | Wobble |",
              "| --- | --- | --- | --- | --- |",
              ...clear.map(
                (row) =>
                  `| ${row.metric} | ${row.current.toPrecision(5)} | ${row.proposed.toPrecision(5)} | ${amount(row.metric, row.effect)} | ${(100 * row.noise).toFixed(2)} |`
              ),
            ]
          : ["Nothing moved by more than the solver's own wobble."]),
        ""
      );
    lines.push(...limitLines(world, result.changed), "");
    if (world.faults.length === 0)
      lines.push(
        `Money, stock and capacity rules held in this market${world.extremes > 0 ? ` and in ${world.extremes} extreme ones` : ""}.`,
        ""
      );
  }
  if (result.lessons.length > 0)
    lines.push("## Learned earlier", "", ...result.lessons.map((lesson) => `- ${lesson}`), "");
  lines.push(
    "## How far to trust this",
    "",
    "The limits are proofs: nothing done with these plants, recipes and orders can beat them. They do not say prices will let the economy get there.",
    ...(result.changed
      ? [
          "The effects are one solved turn. They miss what companies build, close or reprice later. Before shipping, run a full proof or watch the next live turns.",
        ]
      : []),
    "",
    `Took ${result.seconds}s. Commits ${result.commits.current.slice(0, 10)} and ${result.commits.proposed.slice(0, 10)}.`
  );
  return lines.join("\n");
}
