import Link from "next/link";
import { Card } from "@/components/ui/Card";
import type { NationalGoal, NationalGoals } from "@/lib/db/types/nationalGoals";
import { NATIONAL_GOAL_APPROVAL, goalProgress } from "@/lib/nationalGoals/rules/nationalGoals";
import { formatPercent, formatScore, formatTurns } from "@/lib/ui/numbers";

export interface NationalGoalsView {
  goals: NationalGoals;
  values: (number | null)[];
  rivalName: string | null;
  partnerName: string | null;
  currentTurn: number;
}

function wording(
  goal: NationalGoal,
  value: number | null,
  view: NationalGoalsView,
  code: string
): { title: string; now: string; href: string; where: string } {
  const page = (path: string) => `/country/${code}/${path}`;
  const percent = (v: number | null) => (v === null ? "not measured" : formatPercent(v));
  switch (goal.kind) {
    case "jobs":
      return {
        title: `Cut unemployment to ${formatPercent(goal.target)}`,
        now: percent(value),
        href: page("policy"),
        where: "Jobs laws",
      };
    case "prices":
      return {
        title: `Bring inflation down to ${formatPercent(goal.target)}`,
        now: percent(value),
        href: page("central-bank"),
        where: "Central bank",
      };
    case "debt":
      return {
        title: `Cut public debt to ${formatPercent(goal.target)} of GDP`,
        now: percent(value),
        href: page("budget"),
        where: "Budget",
      };
    case "growth":
      return {
        title: `Lift growth to ${formatPercent(goal.target)} a year`,
        now: percent(value),
        href: page("economy"),
        where: "Economy",
      };
    case "approval":
      return {
        title: `Raise approval to ${formatPercent(goal.target)}`,
        now: percent(value),
        href: page("approval"),
        where: "Approval",
      };
    case "outgrow":
      return {
        title: `Grow ${formatPercent(goal.target)} a year faster than ${view.rivalName ?? "your rival"}`,
        now: value === null ? "not measured" : `${formatPercent(value)} a year`,
        href: page("economy"),
        where: "Economy",
      };
    case "partner":
      return {
        title: `Bring relations with ${view.partnerName ?? "your partner"} to ${formatScore(goal.target, 0)}`,
        now: value === null ? "not measured" : formatScore(value, 0),
        href: "/world/diplomacy",
        where: "Diplomacy",
      };
    case "peace":
      return {
        title: "End the war you are fighting",
        now: value === 0 ? "at peace" : "at war",
        href: "/world/conflicts",
        where: "Conflicts",
      };
  }
}

/** Three goals drawn from the country's own figures, its rival and its closest partner. */
export function NationalGoalsPanel({ code, view }: { code: string; view: NationalGoalsView }) {
  const { goals } = view;
  const left = Math.max(0, goals.dueTurn - view.currentTurn);
  const ties = [
    { label: "Rival", name: view.rivalName, tie: goals.rival },
    { label: "Natural partner", name: view.partnerName, tie: goals.partner },
  ];
  return (
    <Card
      title="National goals"
      action={<span className="text-body-sm text-muted">{formatTurns(left)} left</span>}
    >
      <p className="text-body-sm text-muted">
        Each goal the government reaches earns {NATIONAL_GOAL_APPROVAL} points of approval. New
        goals are set when the time runs out.
      </p>
      <ul className="mt-3 grid gap-4 md:grid-cols-3">
        {goals.goals.map((goal, index) => {
          const value = view.values[index] ?? null;
          const text = wording(goal, value, view, code);
          const done = goal.metTurn != null;
          const width = Math.round(goalProgress(goal, value) * 100);
          return (
            <li key={goal.kind}>
              <p className="text-body-sm font-semibold text-foreground">{text.title}</p>
              <div
                role="progressbar"
                aria-label={text.title}
                aria-valuenow={width}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-2 h-1.5 overflow-hidden rounded bg-card-muted"
              >
                <div
                  className={`h-full ${done ? "bg-success" : "bg-primary"}`}
                  style={{ width: `${width}%` }}
                />
              </div>
              <p className="mt-1 text-body-sm text-muted">
                {done ? "Reached. " : `Now ${text.now}. `}
                <Link href={text.href} className="text-primary hover:underline">
                  {text.where}
                </Link>
              </p>
            </li>
          );
        })}
      </ul>
      <dl className="mt-4 grid gap-3 border-t border-card-border pt-3 text-body-sm md:grid-cols-2">
        {ties.map(({ label, name, tie }) =>
          tie && name ? (
            <div key={label}>
              <dt className="text-muted">{label}</dt>
              <dd>
                <Link
                  href={`/country/${tie.countryId.toLowerCase()}`}
                  className="font-semibold text-foreground hover:underline"
                >
                  {name}
                </Link>{" "}
                <span className="text-muted">{tie.reason}</span>
              </dd>
            </div>
          ) : null
        )}
      </dl>
    </Card>
  );
}
