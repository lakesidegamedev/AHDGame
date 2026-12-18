import type { EstablishedGroupTemplate } from "@/lib/pacs/rules/defaults";

export const US_ESTABLISHED_GROUPS: readonly EstablishedGroupTemplate[] = [
  {
    slug: "liberty-firearms-association",
    name: "National Rifle Association",
    policyArea: "gun_rights",
    description: "National firearms rights and Second Amendment advocacy organization.",
    alignedSectorTypes: ["defense", "manufacturing"],
    logoUrl:
      "https://upload.wikimedia.org/wikipedia/commons/c/c7/National_Rifle_Association_official_logo.svg",
  },
  {
    slug: "national-business-council",
    name: "U.S. Chamber of Commerce",
    policyArea: "business",
    description: "National business federation backed by aligned American corporations.",
    alignedSectorTypes: [
      "financial",
      "manufacturing",
      "retail",
      "energy",
      "extraction",
      "technology",
    ],
    logoUrl:
      "https://upload.wikimedia.org/wikipedia/commons/c/c2/United_States_Chamber_of_Commerce_logo.svg",
  },
  {
    slug: "environmental-action-league",
    name: "Sierra Club",
    policyArea: "environment",
    description: "National environmental conservation and climate advocacy organization.",
    alignedSectorTypes: ["energy", "chemical_industries", "agriculture"],
    logoUrl: "https://upload.wikimedia.org/wikipedia/en/c/c6/Sierra_Club_logo.png",
  },
  {
    slug: "american-labor-federation",
    name: "AFL-CIO",
    policyArea: "labour",
    description: "National federation of American labor unions.",
    alignedSectorTypes: ["manufacturing", "logistics", "construction"],
    logoUrl: "https://upload.wikimedia.org/wikipedia/en/c/cf/AFL-CIO-seal.svg",
  },
  {
    slug: "farmers-alliance",
    name: "American Farm Bureau Federation",
    policyArea: "agriculture",
    description: "National agricultural and farm policy organization.",
    alignedSectorTypes: ["agriculture"],
    logoUrl:
      "https://upload.wikimedia.org/wikipedia/commons/b/b7/American_Farm_Bureau_Federation_logo.svg",
  },
];
