import type { Bill } from "@/lib/db/types";
import { US_APPROPRIATIONS } from "@/lib/appropriations/rules/usAppropriations";
import { SupplyStatementTable } from "./SupplyStatementTable";

export function SupplyBillTerms({
  plan,
  outcome,
  statement,
}: {
  plan: NonNullable<Bill["supplyPlan"]>;
  outcome?: Bill["supplyOutcome"];
  statement?: Bill["supplyStatement"];
}) {
  const coverage = US_APPROPRIATIONS.find((item) => item.id === plan.packageId);
  return (
    <div className="min-w-0 space-y-3">
      <section className="space-y-2 rounded-xl border border-card-border bg-card p-5">
        <h2 className="text-lg font-semibold">Funding terms</h2>
        {coverage && (
          <p>
            <strong>{coverage.title}.</strong> This measure covers one of the twelve federal
            appropriations bills.
          </p>
        )}
        {!statement && <p>Fiscal period beginning on turn {plan.periodStart}.</p>}
        {plan.kind === "continuation" ? (
          <p>
            This resolution continues the existing program rates for up to four turns within this
            fiscal period.
          </p>
        ) : plan.lines.length ? (
          statement ? (
            <p>
              This bill amends {plan.lines.length} program{" "}
              {plan.lines.length === 1 ? "rate" : "rates"} and renews the remaining annual programs
              {coverage ? " within its jurisdiction" : ""}.
            </p>
          ) : (
            <ul className="list-disc pl-5">
              {plan.lines.map((line) => (
                <li key={line.programId}>
                  {line.title ?? line.programId}: {line.percent}% of the enacted program level
                </li>
              ))}
            </ul>
          )
        ) : (
          <p>
            This bill renews the existing program rates {coverage ? "within its jurisdiction " : ""}
            for the fiscal period.
          </p>
        )}
        {outcome === "ineligible" && (
          <p className="text-warning">
            The measure was ineligible when it reached enactment. It granted no funding.
          </p>
        )}
        {outcome === "enacted" && <p>These funding terms took effect.</p>}
        {statement && (
          <p className="text-body-sm text-muted">
            The statement uses the budget and rates on file when the bill was introduced.
          </p>
        )}
      </section>
      {statement && <SupplyStatementTable statement={statement} plan={plan} />}
    </div>
  );
}
