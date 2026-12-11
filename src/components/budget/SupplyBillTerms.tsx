import type { Bill } from "@/lib/db/types";
import { US_APPROPRIATIONS } from "@/lib/appropriations/rules/usAppropriations";
import { summarizeNationalBonusImpacts } from "@/lib/appropriations/rules/bonuses";
import {
  numberToTitleWord,
  type NationalBudgetProfile,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { NationalMetricImpactPanel } from "./BonusImpactPills";
import { SupplyStatementTable } from "./SupplyStatementTable";

function describeEscalation(plan: NonNullable<Bill["supplyPlan"]>, durationYears: number): string {
  const escalation = plan.escalation;
  const durationWordLower = numberToTitleWord(durationYears).toLowerCase();
  if (!escalation || escalation.mode === "none") {
    return `Annual spending rates stay flat across all ${durationWordLower} fiscal years.`;
  }
  if (escalation.mode === "economic") {
    return "Program rates automatically increase each fiscal year with realized GDP growth and inflation (capped at 200%).";
  }
  return `Program rates automatically increase by +${escalation.annualPercent}% each fiscal year across Years 2 to ${durationYears} (capped at 200%).`;
}

export function SupplyBillTerms({
  plan,
  outcome,
  statement,
  budgetProfile,
}: {
  plan: NonNullable<Bill["supplyPlan"]>;
  outcome?: Bill["supplyOutcome"];
  statement?: Bill["supplyStatement"];
  budgetProfile?: NationalBudgetProfile;
}) {
  const coverage = US_APPROPRIATIONS.find((item) => item.id === plan.packageId);
  const isOmnibus = plan.kind === "omnibus";
  const durationYears = plan.durationYears ?? budgetProfile?.durationYears ?? 4;
  const durationWord = numberToTitleWord(durationYears);
  const durationWordLower = durationWord.toLowerCase();
  const scopeAdjective = budgetProfile?.cosmetic.scopeAdjective ?? "federal";
  const shortMeasureNoun = budgetProfile?.cosmetic.shortMeasureNoun ?? "omnibus";
  const measureBadge = budgetProfile
    ? budgetProfile.cosmetic.measureLabel
    : `${durationYears}-year federal omnibus`;
  const originChamber = budgetProfile?.originChamberShortName ?? "House";
  const bicameral = budgetProfile ? budgetProfile.bicameralVoting : true;
  const amendAuthority =
    budgetProfile?.amendmentAuthorityLabel ?? "House and Senate Majority Leaders";
  const filibusterExempt = budgetProfile ? budgetProfile.filibusterExempt : true;
  const impacts = statement ? summarizeNationalBonusImpacts(statement.lines) : [];

  return (
    <div className="min-w-0 space-y-4">
      <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body-lg font-semibold text-foreground">Funding terms</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isOmnibus && (
              <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-body-sm font-semibold text-primary-ink">
                {measureBadge}
              </span>
            )}
            {outcome === "enacted" && (
              <span className="rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-body-sm font-semibold text-success">
                Enacted
              </span>
            )}
            {outcome === "ineligible" && (
              <span className="rounded-full border border-warning/35 bg-warning/10 px-2.5 py-0.5 text-body-sm font-semibold text-warning">
                Ineligible
              </span>
            )}
          </div>
        </div>

        <div className="space-y-3 px-5 py-4 text-body-sm text-foreground">
          {isOmnibus && (
            <p className="rounded-lg border border-card-border bg-card-elevated/40 px-3.5 py-2.5 text-body-sm">
              <strong className="font-semibold">
                {durationWord}-year {scopeAdjective} {shortMeasureNoun} appropriations bill.
              </strong>{" "}
              Starts in the {originChamber}. The {amendAuthority} may independently amend spending
              levels during the 24-hour vote in exchange for whipping party votes FOR passage
              {bicameral ? "; amended bills return to the other chamber for approval" : ""}. Passes
              by simple majority{" "}
              {bicameral
                ? filibusterExempt
                  ? "in both chambers (exempt from filibuster)."
                  : "in both chambers."
                : `in the ${originChamber}.`}{" "}
              {describeEscalation(plan, durationYears)}
            </p>
          )}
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
                This bill adjusts {plan.lines.length} program{" "}
                {plan.lines.length === 1 ? "rate" : "rates"} and renews the remaining appropriated
                programs{coverage ? " within its jurisdiction" : ""}.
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
              This bill renews the existing program rates{" "}
              {coverage ? "within its jurisdiction " : ""}
              for the {isOmnibus ? `${durationWordLower}-year period` : "fiscal period"}.
            </p>
          )}
          {isOmnibus &&
            (Boolean(plan.taxChanges?.length) ||
              Boolean(plan.cancelledPrograms?.length) ||
              Boolean(plan.startedPrograms?.length) ||
              Boolean(plan.subsidyChanges?.length)) && (
              <div className="flex flex-wrap gap-2 pt-1 text-body-sm">
                {Boolean(plan.taxChanges?.length) && (
                  <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 font-medium text-primary-ink">
                    {plan.taxChanges!.length} {scopeAdjective} tax{" "}
                    {plan.taxChanges!.length === 1 ? "rate" : "rates"} updated
                  </span>
                )}
                {Boolean(plan.cancelledPrograms?.length) && (
                  <span className="rounded-full border border-error/40 bg-error/10 px-2.5 py-0.5 font-medium text-error">
                    {plan.cancelledPrograms!.length}{" "}
                    {plan.cancelledPrograms!.length === 1 ? "program" : "programs"} cancelled
                  </span>
                )}
                {Boolean(plan.startedPrograms?.length) && (
                  <span className="rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 font-medium text-success">
                    {plan.startedPrograms!.length} new{" "}
                    {plan.startedPrograms!.length === 1 ? "program" : "programs"} started
                  </span>
                )}
                {Boolean(plan.subsidyChanges?.length) && (
                  <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 font-medium text-gold">
                    {plan.subsidyChanges!.length}{" "}
                    {plan.subsidyChanges!.length === 1 ? "subsidy" : "subsidies"} adjusted
                  </span>
                )}
              </div>
            )}
          {outcome === "ineligible" && (
            <p className="font-medium text-warning">
              The measure was ineligible when it reached enactment. It granted no funding.
            </p>
          )}
          {outcome === "enacted" && (
            <p className="text-success">These funding terms took effect.</p>
          )}
          {statement && (
            <p className="text-body-sm text-muted">
              {isOmnibus
                ? "The statement reflects the current spending terms on this bill."
                : "The statement uses the budget and rates on file when the bill was introduced."}
            </p>
          )}
        </div>
      </section>

      {impacts.length > 0 && (
        <NationalMetricImpactPanel
          impacts={impacts}
          title="Bill metric effects vs in-force funding"
        />
      )}

      {statement && (
        <SupplyStatementTable
          statement={statement}
          plan={plan}
          shortMeasureNoun={shortMeasureNoun}
          defaultCollapsedDomains={isOmnibus}
        />
      )}
    </div>
  );
}
