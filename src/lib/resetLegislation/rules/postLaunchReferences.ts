/**
 * Law families added after the 1991 launch. Worlds seeded before a family
 * existed have opening boards without its reference; readers fill it from
 * here so the family is proposable without rewriting stored boards.
 *
 * Kept free of the fitted 1991 crosswalk: a post-launch family has no 1991
 * statute and no booked cost, so its reference is fixed text.
 */
import { resetLawFamilyById } from "../catalog";
import type { ResetCountry } from "../fundingOwner";
import type { OpeningLawReference } from "../openingLaw";

const POST_LAUNCH_TEXT: Readonly<Record<string, { currentLaw: string; legalNote: string }>> = {
  L52: {
    currentLaw: "No dedicated labour migration law",
    legalNote:
      "Work visas are issued under the general immigration rules; no separate labour migration law.",
  },
  L53: {
    currentLaw: "No dedicated intelligence funding law",
    legalNote:
      "The intelligence service has no appropriation of its own until a funding law is enacted.",
  },
  L54: {
    currentLaw: "No dedicated foreign service funding law",
    legalNote:
      "The foreign ministry has no appropriation of its own until a funding law is enacted.",
  },
  L55: {
    currentLaw: "No dedicated public safety funding law",
    legalNote:
      "The national public-safety department has no appropriation of its own until a funding law is enacted.",
  },
  L56: {
    currentLaw: "No dedicated trade promotion law",
    legalNote:
      "The trade promotion department has no appropriation of its own until a funding law is enacted.",
  },
  L57: {
    currentLaw: "No dedicated veterans services law",
    legalNote:
      "The veterans department has no appropriation of its own until a funding law is enacted.",
  },
  L58: {
    currentLaw: "No dedicated labor relations law",
    legalNote:
      "Workplace bargaining and union rules follow general labor baselines until a dedicated statute is enacted.",
  },
  L59: {
    currentLaw: "No dedicated permitting streamlining law",
    legalNote:
      "Project permitting and environmental review follow baseline statutory procedures until reformed.",
  },
  L60: {
    currentLaw: "No dedicated civil liability law",
    legalNote:
      "Civil tort remedies and liability caps follow existing court standards until a dedicated statute is enacted.",
  },
  L61: {
    currentLaw: "No dedicated occupational licensing law",
    legalNote:
      "Small business registration and trade licensing follow baseline rules until reformed.",
  },
  L62: {
    currentLaw: "No dedicated technology governance law",
    legalNote:
      "Artificial intelligence, data privacy, and digital platform oversight follow general law until enacted.",
  },
  L63: {
    currentLaw: "No dedicated domestic energy permitting law",
    legalNote:
      "Domestic energy extraction and siting permits follow baseline agency rules until reformed.",
  },
  L64: {
    currentLaw: "No dedicated zoning and rent law",
    legalNote:
      "Land-use density standards and rent regulations follow baseline local rules until enacted.",
  },
  L65: {
    currentLaw: "No dedicated capital markets governance law",
    legalNote:
      "Corporate disclosure and capital market standards follow general regulatory baselines until enacted.",
  },
  L66: {
    currentLaw: "No dedicated domestic manufacturing law",
    legalNote:
      "Industrial supply-chain incentives and domestic manufacturing rules follow general law until enacted.",
  },
  L67: {
    currentLaw: "No dedicated public pension sustainability law",
    legalNote:
      "Public retirement benefit funding and solvency standards follow baseline statutory formulas until reformed.",
  },
};

export const POST_LAUNCH_FAMILY_IDS: ReadonlySet<string> = new Set(Object.keys(POST_LAUNCH_TEXT));

/** A stored board's references plus any post-launch family it predates. */
export function withPostLaunchReferences(board: {
  countryId: ResetCountry;
  scope: "national" | "regional";
  references: Record<string, OpeningLawReference>;
}): Record<string, OpeningLawReference> {
  let references = board.references;
  for (const [familyId, text] of Object.entries(POST_LAUNCH_TEXT)) {
    if (references[familyId]) continue;
    if (references === board.references) references = { ...board.references };
    const key = `${board.countryId}:${board.scope}:${familyId}`;
    const regionalAvailable =
      board.scope === "regional" &&
      Boolean(resetLawFamilyById(familyId)?.availability.regional.includes(board.countryId));
    references[familyId] =
      board.scope === "national" || regionalAvailable
        ? {
            key,
            country: board.countryId,
            scope: board.scope,
            familyId,
            status: "no-dedicated-law",
            ...text,
            sourceComponents: [],
          }
        : {
            key,
            country: board.countryId,
            scope: "regional",
            familyId,
            status: "not-offered",
            currentLaw: "Not a proposed law at this level",
            legalNote: "This is a national power.",
            sourceComponents: [],
          };
  }
  return references;
}
