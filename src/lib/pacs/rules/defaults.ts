export interface EstablishedGroupTemplate {
  slug: string;
  name: string;
  policyArea: string;
  description: string;
  alignedSectorTypes: string[];
}

const US_ESTABLISHED_GROUPS: readonly EstablishedGroupTemplate[] = [
  {
    slug: "liberty-firearms-association",
    name: "Liberty Firearms Association",
    policyArea: "gun_rights",
    description: "A long-standing US firearms rights organization.",
    alignedSectorTypes: ["defense", "manufacturing"],
  },
  {
    slug: "national-business-council",
    name: "National Business Council",
    policyArea: "business",
    description: "A US business lobby funded by aligned industry groups.",
    alignedSectorTypes: [
      "financial",
      "manufacturing",
      "retail",
      "energy",
      "extraction",
      "technology",
    ],
  },
  {
    slug: "environmental-action-league",
    name: "Environmental Action League",
    policyArea: "environment",
    description: "A US environmental policy organization.",
    alignedSectorTypes: ["energy", "chemical_industries", "agriculture"],
  },
  {
    slug: "american-labor-federation",
    name: "American Labor Federation",
    policyArea: "labour",
    description: "A US labor policy organization backed by aligned unions.",
    alignedSectorTypes: ["manufacturing", "logistics", "construction"],
  },
  {
    slug: "farmers-alliance",
    name: "Farmers Alliance",
    policyArea: "agriculture",
    description: "A US agricultural policy organization.",
    alignedSectorTypes: ["agriculture"],
  },
];

export function establishedGroupTemplates(countryId: string): readonly EstablishedGroupTemplate[] {
  return countryId.toUpperCase() === "US" ? US_ESTABLISHED_GROUPS : [];
}
