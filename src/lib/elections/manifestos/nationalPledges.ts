import type { PledgeCatalogEntry } from "@/lib/db/types/manifesto";

type PolicyPledge = Omit<PledgeCatalogEntry, "countryId" | "id" | "targets" | "targetSemantics"> & {
  key: string;
  law: string;
  level: number;
};

const NATIONAL_PLEDGES: readonly PolicyPledge[] = [
  {
    key: "worker-protection",
    law: "economy.workerSecurity",
    level: 4,
    label: "Expand employment protections",
    blurb: "Strengthen the national standards for pay, leave, and job security.",
    policyDomain: "economy",
    position: { economic: -3, social: -1 },
    baseSalience: 0.7,
    salienceByGroup: { "wealth:low": 0.95, "education:no_college": 0.8, "wealth:high": 0.35 },
  },
  {
    key: "skills",
    law: "education.adultSkills",
    level: 3,
    label: "Expand vocational and adult training",
    blurb: "Increase access to retraining and skills programs for adults.",
    policyDomain: "education",
    position: { economic: -1, social: -0.5 },
    baseSalience: 0.55,
    salienceByGroup: { "education:no_college": 0.9, "age:young": 0.85 },
  },
  {
    key: "preventive-health",
    law: "health.prevention",
    level: 3,
    label: "Invest in preventive healthcare",
    blurb: "Build a broader network for screening, vaccination, and prevention.",
    policyDomain: "health",
    position: { economic: -1.5, social: -1 },
    baseSalience: 0.6,
    salienceByGroup: { "age:senior": 0.9, "wealth:low": 0.8 },
  },
  {
    key: "public-housing",
    law: "infrastructure.publicHousing",
    level: 4,
    label: "Expand public housing construction",
    blurb: "Build more affordable homes through the national housing program.",
    policyDomain: "infrastructure",
    position: { economic: -3, social: -0.5 },
    baseSalience: 0.65,
    salienceByGroup: { "wealth:low": 1, "age:young": 0.85, "wealth:high": 0.35 },
  },
  {
    key: "investment",
    law: "economy.productivity",
    level: 3,
    label: "Modernize domestic industry",
    blurb: "Use national investment programs to improve industrial productivity.",
    policyDomain: "economy",
    position: { economic: 0.5, social: 0 },
    baseSalience: 0.6,
    salienceByGroup: { "education:no_college": 0.85, "wealth:mid": 0.75 },
  },
  {
    key: "fiscal-discipline",
    law: "economy.fiscal",
    level: 3,
    label: "Strengthen fiscal discipline",
    blurb: "Set a stronger national framework for managing deficits and debt.",
    policyDomain: "economy",
    position: { economic: 3, social: 0.5 },
    baseSalience: 0.6,
    salienceByGroup: { "wealth:high": 0.9, "wealth:mid": 0.75, "wealth:low": 0.35 },
  },
];

export const NATIONAL_PLEDGE_CATALOG: readonly PledgeCatalogEntry[] = (
  ["US", "CA", "DE", "JP"] as const
).flatMap((countryId) => {
  const prefix = countryId.toLowerCase();
  return NATIONAL_PLEDGES.map(({ key, law, level, ...copy }) => ({
    ...copy,
    countryId,
    id: `${prefix}.manifesto.${key}`,
    targets: [{ legislationTypeId: `${prefix}.${law}.primary`, policyOptionLevel: level }],
    targetSemantics: "enact",
  }));
});
