/** Add the enacted jobs law, as funded this turn, to each region's employment support. */
import type { loadMetricLawDelivery } from "@/lib/resetMetrics/loadLawDelivery";
import { deliveredLawFactor, metricLawApplies } from "@/lib/resetMetrics/rules/lawDelivery";
import type { EmploymentRegion } from "./employmentPolicies";
import { EMPTY_EMPLOYMENT_POLICY, type EmploymentPolicy } from "./rules/employment";
import { employmentProgramShare } from "./rules/employmentPolicy";
import { JOBS_LAW_FAMILY, jobsLawSupport } from "./rules/jobsLaw";

type LawDelivery = Awaited<ReturnType<typeof loadMetricLawDelivery>>;

export function withJobsLaw(
  policies: ReadonlyMap<string, EmploymentPolicy>,
  laws: LawDelivery,
  regions: readonly EmploymentRegion[],
  turn: number
): Map<string, EmploymentPolicy> {
  const out = new Map(policies);
  const inForce = laws.programs.filter((program) => program.familyId === JOBS_LAW_FAMILY);
  if (inForce.length === 0) return out;
  const opening = laws.opening.filter((program) => program.familyId === JOBS_LAW_FAMILY);
  const populationOf = new Map<string, number>();
  for (const region of regions)
    populationOf.set(
      region.countryId,
      (populationOf.get(region.countryId) ?? 0) + Math.max(0, region.population ?? 0)
    );
  for (const region of regions) {
    const target = {
      countryId: region.countryId,
      scope: "regional" as const,
      regionId: region._id,
    };
    const policy = { ...(out.get(region._id) ?? EMPTY_EMPLOYMENT_POLICY) };
    for (const program of inForce) {
      if (!metricLawApplies(program, target)) continue;
      const support = jobsLawSupport({
        choice: program.choice,
        openingChoice: opening.find(
          (law) => law.scope === program.scope && metricLawApplies(law, target)
        )?.choice,
        annualAllocation:
          (program.annualAgencyAllocation ?? 0) *
          (program.scope === "national"
            ? employmentProgramShare(region.population, populationOf.get(region.countryId) ?? 0)
            : 1),
        delivery: deliveredLawFactor(program, laws.settlements.get(program._id), turn),
        effectiveTurn: program.effectiveTurn,
        turn,
      });
      policy.matching = Math.max(policy.matching, support.matching);
      policy.publicEmploymentAnnual += support.publicEmploymentAnnual;
    }
    out.set(region._id, policy);
  }
  return out;
}
