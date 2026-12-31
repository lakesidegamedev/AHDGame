/** Writes a verdict for a reader who knows the game but not the statistics. Pure. */
import type { ForecastRow } from "./forecastRules";
import type { Effect, ProofVerdict } from "./proofRules";
import type { ProofSpec } from "./specRules";

export interface ProofProvenance {
  currentCommit: string;
  proposedCommit: string;
  worlds: { world: string; turn: number; capturedAt: string }[];
  /** Engine phases that failed in any run, by side. */
  failedPhases: { current: string[]; proposed: string[] };
  minutes: number;
}

const amount = (metric: string, value: number) => {
  if (!Number.isFinite(value)) return "unknown";
  const shown = metric.startsWith("level.") ? Math.expm1(value) : value;
  const sign = shown >= 0 ? "+" : "-";
  return `${sign}${Math.abs(shown * 100).toFixed(2)}${metric.startsWith("level.") ? "%" : " pts"}`;
};

const range = (e: Effect) => `${amount(e.metric, e.low)} to ${amount(e.metric, e.high)}`;

const HEADLINE = {
  proven:
    "PROVEN: every claim holds in every world, nothing protected was hurt, the books balance.",
  refuted: "REFUTED: at least one test failed outright.",
  "not shown": "NOT SHOWN: the evidence does not settle it. This is not a pass.",
} as const;

export function renderReport(
  spec: ProofSpec,
  verdict: ProofVerdict,
  provenance: ProofProvenance,
  forecast: readonly ForecastRow[] = []
): string {
  const lines = [`# ${HEADLINE[verdict.finding]}`, "", spec.question, ""];
  if (verdict.reasons.length > 0)
    lines.push("Why:", ...verdict.reasons.map((reason) => `- ${reason}`), "");
  for (const world of verdict.worlds) {
    lines.push(`## ${world.world}`, "");
    lines.push(
      world.accounting.pass
        ? "Books balance on every turn."
        : `Books do not balance: ${world.accounting.failures.join(", ")}.`,
      "",
      "| Figure | Test | Change | 95% range | Same rules drift by | Result |",
      "| --- | --- | --- | --- | --- | --- |"
    );
    const row = (e: Effect, test: string, result: string) =>
      `| ${e.metric} | ${test} | ${amount(e.metric, e.effect)} | ${range(e)} | ${amount(e.metric, e.noise).slice(1)} | ${result}${e.settling ? "" : ", still moving"} |`;
    for (const claim of world.claims)
      lines.push(
        row(
          claim,
          `claim: ${claim.direction} by at least ${(claim.atLeast * 100).toFixed(2)}`,
          claim.finding
        )
      );
    for (const guard of world.guards)
      lines.push(
        row(
          guard,
          `protect: no more than ${(guard.allow * 100).toFixed(2)} ${guard.harm}`,
          guard.finding
        )
      );
    if (world.surprises.length > 0) {
      lines.push("", "Also moved, and nobody claimed it:");
      for (const e of world.surprises)
        lines.push(`- ${e.metric}: ${amount(e.metric, e.effect)} (${range(e)})`);
    }
    lines.push("");
  }
  if (forecast.length > 0) {
    lines.push(
      "## Against what really happened",
      "",
      "The current rules, run here, compared with the live turns played since the capture.",
      ""
    );
    for (const row of forecast) {
      const unit = row.metric.startsWith("level.") ? "%" : " pts";
      const sign = row.miss >= 0 ? "+" : "-";
      lines.push(
        `- Turn ${row.turn}, ${row.metric}: off by ${sign}${Math.abs(row.miss * 100).toFixed(2)}${unit}`
      );
    }
    lines.push("");
  }
  lines.push(
    "## What this covers",
    "",
    `- ${spec.repeats} runs of each version for ${spec.turns} turns per world, ${provenance.minutes} minutes in total.`,
    `- Current code ${provenance.currentCommit.slice(0, 10)}, proposed code ${provenance.proposedCommit.slice(0, 10)}.`,
    ...provenance.worlds.map((w) => `- ${w.world}: turn ${w.turn}, taken ${w.capturedAt}.`),
    "- Balanced books are exact. Effects are 95% statistical statements about the market's response over this window.",
    "- Players and politics hold still, so it does not cover how players react, or slow growth over hundreds of turns."
  );
  const failed = [
    ...provenance.failedPhases.current.map((phase) => `${phase} (current)`),
    ...provenance.failedPhases.proposed.map((phase) => `${phase} (proposed)`),
  ];
  if (failed.length > 0)
    lines.push(`- Engine steps that failed during runs: ${failed.join(", ")}.`);
  return lines.join("\n") + "\n";
}
