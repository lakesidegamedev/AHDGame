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
  L68: {
    currentLaw: "No dedicated bank capital and supervision law",
    legalNote:
      "Bank capital ratios, stress tests, and prudential oversight follow baseline regulatory rules until enacted.",
  },
  L69: {
    currentLaw: "No dedicated deposit insurance and lending cap law",
    legalNote:
      "Insured deposit ceilings and consumer interest-rate rules follow baseline banking law until enacted.",
  },
  L70: {
    currentLaw: "No dedicated central bank mandate law",
    legalNote:
      "Central bank inflation targeting and treasury coordination follow baseline statutory charters until reformed.",
  },
  L71: {
    currentLaw: "No dedicated bankruptcy and debt restructuring law",
    legalNote:
      "Insolvency grace periods, discharge standards, and creditor recovery follow baseline court rules until enacted.",
  },
  L72: {
    currentLaw: "No dedicated takeover and buyback law",
    legalNote:
      "Corporate merger review, hostile buyout rules, and share buybacks follow general commercial law until enacted.",
  },
  L73: {
    currentLaw: "No dedicated foreign ownership and capital control law",
    legalNote:
      "Inbound foreign equity screening and cross-border capital flows follow baseline trade law until enacted.",
  },
  L74: {
    currentLaw: "No dedicated state enterprise and privatization law",
    legalNote:
      "Public utility ownership, commercial boards, and privatization follow existing charters until reformed.",
  },
  L75: {
    currentLaw: "No dedicated mining and resource royalty law",
    legalNote:
      "Mineral and fuel royalties and prospecting permits follow baseline resource statutes until enacted.",
  },
  L76: {
    currentLaw: "No dedicated strategic mineral and energy reserve law",
    legalNote:
      "Emergency fuel stockpiles and critical-mineral recycling follow baseline contingency rules until enacted.",
  },
  L77: {
    currentLaw: "No dedicated agriculture and farm price law",
    legalNote:
      "Farm price supports, crop insurance, and agricultural market rules follow baseline statutes until enacted.",
  },
  L78: {
    currentLaw: "No dedicated raw-material export and refining law",
    legalNote:
      "Unprocessed mineral exports and domestic refining incentives follow general trade rules until enacted.",
  },
  L79: {
    currentLaw: "No dedicated workweek and overtime law",
    legalNote:
      "Standard weekly hours, overtime rates, and shift-notice rules follow baseline labor law until enacted.",
  },
  L80: {
    currentLaw: "No dedicated paid family and medical leave law",
    legalNote:
      "Parental and medical leave benefits follow baseline employment standards until a dedicated law is enacted.",
  },
  L81: {
    currentLaw: "No dedicated workplace safety and gig-worker law",
    legalNote:
      "Occupational hazard enforcement and contractor classification follow baseline labor rules until enacted.",
  },
  L82: {
    currentLaw: "No dedicated automation and worker transition law",
    legalNote:
      "Robotics deployment, crew retention, and worker retraining follow general employment law until enacted.",
  },
  L83: {
    currentLaw: "No dedicated campaign finance and PAC limit law",
    legalNote:
      "Campaign contribution caps, PAC spending, and public matching follow baseline election law until enacted.",
  },
  L84: {
    currentLaw: "No dedicated lobbying and revolving-door law",
    legalNote:
      "Lobbyist disclosures, gift bans, and cooling-off periods follow baseline ethics rules until enacted.",
  },
  L85: {
    currentLaw: "No dedicated redistricting and voting rules law",
    legalNote:
      "District boundary drawing and voter registration rules follow baseline electoral statutes until reformed.",
  },
  L86: {
    currentLaw: "No dedicated public broadcasting and media ownership law",
    legalNote:
      "Public media funding and commercial ownership limits follow baseline communications law until enacted.",
  },
  L87: {
    currentLaw: "No dedicated military service and conscription law",
    legalNote:
      "Voluntary enlistment, reserve service, and conscription authority follow baseline defense statutes until reformed.",
  },
  L88: {
    currentLaw: "No dedicated arms export and defense procurement law",
    legalNote:
      "Weapons export licensing and defense acquisition rules follow baseline defense law until enacted.",
  },
  L89: {
    currentLaw: "No dedicated sanctions and export-control law",
    legalNote:
      "Trade embargoes and dual-use export controls follow baseline executive and treaty powers until enacted.",
  },
  L90: {
    currentLaw: "No dedicated prescription drug pricing and patent law",
    legalNote:
      "Medicine price controls, generic licensing, and pharma patents follow baseline health law until enacted.",
  },
  L91: {
    currentLaw: "No dedicated school choice and voucher law",
    legalNote:
      "Public district funding, charter schools, and private tuition vouchers follow baseline education law until enacted.",
  },
  L92: {
    currentLaw: "No dedicated controlled substances and vice licensing law",
    legalNote:
      "Substance scheduling, harm-reduction services, and vice excise licensing follow baseline law until enacted.",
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
