import Link from "next/link";
import type { FirstCampaignChain } from "@/lib/onboarding/firstCampaign";

/** Server-rendered first-campaign chain. Every step derives from existing state. */
export function FirstCampaignPanel({ chain }: { chain: FirstCampaignChain }) {
  const pct = chain.total > 0 ? Math.round((chain.completed / chain.total) * 100) : 0;
  return (
    <section className="rounded-xl border border-card-border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-body-lg font-semibold text-foreground">Your first campaign</h2>
          <p className="text-body-sm text-muted">
            {chain.completed} of {chain.total} steps done. This panel disappears when the chain is
            complete.
          </p>
        </div>
        <span className="tabular text-body-sm text-muted">{pct}%</span>
      </div>
      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-background">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <ol className="mt-4 grid gap-2 md:grid-cols-2">
        {chain.steps.map((step) => (
          <li
            key={step.id}
            className="flex items-start justify-between gap-3 rounded-lg border border-card-border/70 px-3 py-2"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-body-sm ${
                    step.done
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-card-border text-muted"
                  }`}
                >
                  {step.done ? "✓" : ""}
                </span>
                <span className="text-body-sm font-medium text-foreground">{step.title}</span>
                {step.optional && <span className="text-body-sm text-muted">optional</span>}
              </div>
              <p className="mt-1 text-body-sm text-muted">{step.body}</p>
            </div>
            {!step.done && (
              <Link className="shrink-0 text-body-sm text-primary" href={step.href}>
                Go
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
