import type { Bill } from "@/lib/db/types";

export function SupplyBillTerms({
  plan,
  outcome,
}: {
  plan: NonNullable<Bill["supplyPlan"]>;
  outcome?: Bill["supplyOutcome"];
}) {
  return (
    <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
      <h2 className="text-lg font-semibold">Funding terms</h2>
      <p>Fiscal period beginning on turn {plan.periodStart}.</p>
      {plan.kind === "continuation" ? (
        <p>
          This resolution continues the existing program rates for up to four turns within this
          fiscal period.
        </p>
      ) : plan.lines.length ? (
        <ul className="list-disc pl-5">
          {plan.lines.map((line) => (
            <li key={line.programId}>
              {line.title ?? line.programId}: {line.percent}% of the enacted program level
            </li>
          ))}
        </ul>
      ) : (
        <p>This bill renews the existing program rates for the fiscal period.</p>
      )}
      {outcome === "ineligible" && (
        <p className="text-warning">
          The measure was ineligible when it reached enactment. It granted no funding.
        </p>
      )}
      {outcome === "enacted" && <p>These funding terms took effect.</p>}
    </section>
  );
}
