import type { SupplyStatement } from "@/lib/appropriations/rules/statement";
import type {
  ChamberApprovedRevision,
  OmnibusAmendmentRecord,
} from "@/lib/appropriations/rules/amendments";
import type { BillEarmarkRider } from "@/lib/appropriations/rules/earmarkRiders";
import type { ObjectId } from "mongodb";
import type {
  StateRatificationVote,
  UsPresidentialAmendmentMethod,
} from "@/lib/countries/us/elections/presidentialAmendment";
import type { SupplyPlan, SupplyLine } from "@/lib/appropriations/rules";
import type { MetricCategoryId } from "./stateMetrics";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { WarGoal } from "@/lib/military/warGoals";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { CommodityType } from "@/lib/constants/commodities";
import type { NationalizationProvisionDetail } from "@/lib/nationalization/billTargetPreview";
import type { BillVoteSnapshot } from "./voteSnapshot";
import type { WarEntryPoliticalPressure, WarEntryStake } from "@/lib/military/warEntryTypes";
import type { ReviewedLawOption } from "@/lib/resetLegislation/rules/reviewedOption";
import type { LawChoice } from "@/lib/resetLegislation/rules/eligibility";
import type { UpperChamberReformConfig } from "@/lib/constitution/upperChamberAmendment";

/**
 * Pre-whip vote snapshot, keyed by bare characterId (never npp_*).
 * Written when a Player Whip overwrites a character's vote; cleared when
 * the character submits a new vote. Only set on docs that have been whipped.
 *
 * For bills/cabinet/government votes, values are "for"/"against"/"abstain"/"unvoted".
 * For leadership nominations, the value is the previous candidacy ObjectId (as a
 * string) or "unvoted". The apply functions enforce the right shape per target.
 */
export type WhippedFromVoteMap = Record<string, string>;

/** Economic and social ideology positions, -5..+5 on the 0.05 grid. */
export interface AxisPositions {
  economic: number;
  social: number;
}

/**
 * What one bill has done to one voter's positions. `baseline` is where they
 * stood before this bill first moved them; `applied` is the net movement this
 * bill currently accounts for. Re-votes are measured from `baseline`, so the
 * net from a single bill can never exceed one step.
 */
export interface PolicyShiftLedgerEntry {
  baseline: AxisPositions;
  applied: AxisPositions;
}

export type BillStatus =
  | "proposed"
  | "active"
  | "passed_origin"
  | "floor_denied"
  | "active_other"
  /**
   * Both chambers voting AT ONCE, each into its own tally; passes only if every chamber
   * clears the bar. Distinct from `active`/`active_other`, which are sequential.
   * `currentChamber` is a display default on these bills — never the authority for which
   * chamber a voter belongs to.
   */
  | "active_both"
  | "enrolled"
  | "signed"
  | "vetoed"
  | "veto_override"
  | "override_failed"
  | "failed"
  | "withdrawn"
  | "cabinet_review"
  | "override_shugiin"
  | "filibustered"
  | "ratifying"
  | "ratified";

/**
 * Chamber a bill originates in or is currently being considered by.
 * US values: "house" | "senate" | "joint"
 * UK values: "commons" | "lords" | "joint"
 * Widened to string so new countries can use their chamber keys from CountryConfig
 * without modifying this union.
 */
export type BillChamber = "house" | "senate" | "joint" | (string & {});

export interface PolicyProvision {
  type?: "policy"; // optional for backwards compat with existing docs
  legislationTypeId: string;
  policyOptionId?: string;
  /**
   * Frozen NAME of the proposed option so historical bill detail stays stable if
   * seed text changes. Documents written before the structured split may hold a
   * combined "Name: explanation" string; the read path splits those.
   */
  policyOptionNameSnapshot?: string;
  /** Frozen explanation for the proposed option. Paired with policyOptionNameSnapshot. */
  policyOptionExplanationSnapshot?: string;
  /** Frozen current-law option id at proposal time so history doesn't drift after enactment. */
  currentPolicyOptionIdSnapshot?: string;
  /** Frozen NAME of the current law shown beside the proposal on the bill detail page. */
  currentPolicyOptionNameSnapshot?: string;
  /** Frozen explanation for the current law. Paired with currentPolicyOptionNameSnapshot. */
  currentPolicyOptionExplanationSnapshot?: string;
  effectDirection: number;
  economic?: number;
  social?: number;
  /**
   * Tax-slider laws (ruling #16): the slider-chosen EFFECTIVE rate. Paired
   * with a synthetic policyOptionId "rate:<value>"; enactment passes it to
   * applyTaxRateChange. The provision's `economic` carries the §5.1b
   * delta-derived NPC force, stamped server-side at proposal time.
   */
  proposedRate?: number;
}

export interface TariffProvision {
  type: "tariff";
  scopeType: "economy_wide" | "sector" | "origin_country" | "corporation";
  targetSectorType?: OperatingSectorType;
  targetOriginCountryId?: CountryId;
  targetCorporationId?: ObjectId;
  rate: number;
}

export interface SubsidyProvision {
  type: "subsidy";
  scopeType: "sector" | "economy_wide";
  /** Required when scopeType = "sector" */
  targetSectorType?: OperatingSectorType;
  /** Optional — filters to sectors using this strategy. Only valid when scopeType = "sector". */
  targetStrategyId?: string;
  domesticOnly: boolean;
}

export interface EndSubsidyProvision {
  type: "end_subsidy";
  scopeType: "sector" | "economy_wide";
  targetSectorType?: OperatingSectorType;
  targetStrategyId?: string;
}

export type InternationalActionType = "leave_organization" | "leave_free_trade_agreement";

export interface BillInternationalAction {
  type: InternationalActionType;
  targetCountryId: CountryId;
  organizationId: string;
  organizationName: string;
  organizationLegislationId?: ObjectId;
  organizationLegislationTitle?: string;
  partiesSnapshot?: CountryId[];
}

export interface NationalizeProvision {
  type: "nationalize";
  /** Whole-corp target (XOR the sector fields). */
  targetCorporationId?: ObjectId;
  /** @deprecated Legacy single-`corporateSector` target; superseded by `targetSectorType`. */
  targetSectorId?: ObjectId;
  /**
   * Industry-wide sector target: nationalize this sector type across the country
   * (XOR `targetCorporationId`). Pairs with `sectorCarveFraction` + `sectorScope`.
   */
  targetSectorType?: OperatingSectorType;
  /** Fraction carved from each in-scope holder (0 < f ≤ 1); defaults to 1 (the whole industry). */
  sectorCarveFraction?: number;
  /** Which pools the sector taking sweeps; defaults to "all". */
  sectorScope?: "all" | "corporations" | "unowned" | "npp_unowned";
  /**
   * Affected-corp / treasury-cost breakdown frozen at enactment so the bill view
   * keeps showing the cost as it was when the bill passed, instead of recomputing
   * to zero once the assets are taken. Absent on proposed/pending bills (which
   * render a live preview). Written by `applyLegislationEffect`.
   */
  nationalizationSnapshot?: NationalizationProvisionDetail;
}

export interface PrivatizeProvision {
  type: "privatize";
  /** The National Corporation the asset is carved out of. */
  sourceNationalCorporationId: ObjectId;
  /** Sectors + carve fractions (≤30% each, anti-monopoly cap) to spin out. */
  selections: { sectorId: ObjectId; carveFraction: number }[];
  /** Name for the new spun-out corporation. */
  newCorpName: string;
  /** State-retained golden share (0–1). */
  goldenSharePercent: number;
  /** Distribution method; defaults to "ipo" when absent (back-compat). */
  method?: "ipo" | "auction";
  /** Auction reserve (country currency); optional. */
  reservePrice?: number;
}

export interface DesignateStrategicSectorProvision {
  type: "designate_strategic_sector";
  /** The sector type to designate strategic in the bill's country (arms the trigger). */
  sectorType: OperatingSectorType;
}

/**
 * Durable trade embargo enacted by law. On enactment (reconcile) it creates a
 * legislation-origin TradeEmbargo with no expiry; `end_embargo` removes it.
 */
export interface DeclareWarProvision {
  type: "declare_war";
  /** The defender. The conflict is hosted here, so the map pin lands on it. */
  targetCountry: CountryId;
  warGoal: WarGoal;
  /** Bloc that originated this declaration, when filed through an organization. */
  organizationId?: string;
  /** Organization resolution that spawned the national bill. */
  resolutionId?: string;
}

/**
 * Entry into an EXISTING conflict at a bloc's call.
 *
 * Written only by `buildJoinConflictBill`, from a passed bloc resolution — the
 * ordinary bill route refuses it, exactly as it refuses `declare_war`, because
 * this path has no foreign-minister gate and would carry war entry at simple
 * majority.
 */
export interface JoinConflictProvision {
  type: "join_conflict";
  /** ConflictDoc._id — the theater key, not the public conflictId. */
  theaterId: string;
  side: "A" | "B";
  /** The bloc that called for it, for the bill text and the record. */
  organizationId: string;
  /** The resolution that spawned this bill. */
  resolutionId: string;
  /** Political character of entry, derived from the conflict's host side. */
  entryStake?: WarEntryStake;
  /** Frozen national pressure snapshot used by autonomous legislative voting. */
  politicalPressure?: WarEntryPoliticalPressure;
}

export interface EmbargoProvision {
  type: "embargo";
  /** Country whose trade is restricted. */
  targetCountry: CountryId;
  /** Restricted commodity, or "all". */
  commodity: CommodityType | "all";
  /** Direction from the enacting country's perspective. */
  direction: "export" | "import" | "both";
  /** "block" stops the flow; "cap" limits it to `cap` units. */
  mode: "block" | "cap";
  /** Flow cap in commodity units when mode = "cap". */
  cap?: number;
}

export interface EndEmbargoProvision {
  type: "end_embargo";
  targetCountry: CountryId;
  commodity: CommodityType | "all";
  direction: "export" | "import" | "both";
}

export interface CorporateOperatingLimitProvision {
  type: "corporate_operating_limit";
  targetCorporationId: ObjectId;
  targetCorporationName: string;
  sectorType?: OperatingSectorType;
}

/**
 * International-organization membership action enacted by domestic law. Sub-typed:
 * - `join`: domestic ratification of an application (runs in parallel with the
 *   org's unanimous member vote; `membershipProposalId` links the two).
 * - `fund`: send `amountLocal` from the treasury to the org's pooled fund (FX to USD).
 * - `leave`: domestic ratification of withdrawal (consolidates the legacy
 *   `internationalAction` org-leave path).
 */
export interface InternationalOrganizationProvision {
  type: "international_organization";
  subType: "join" | "fund" | "leave";
  organizationId: string;
  organizationName: string;
  /** fund only: amount in the country's local currency to send to the org fund. */
  amountLocal?: number;
  /** join only: links to the org membership proposal that runs in parallel. */
  membershipProposalId?: ObjectId;
}

export interface EuropeanTreatyProvision {
  type: "european_treaty";
  treaty: import("@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions").LegislatedTreatyId;
  action: import("@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions").TreatyAction;
  /** Set by the server for `admit` and `refuse`: the country the law is about. */
  applicant?: string;
}

export interface EuroAdoptionProvision {
  type: "euro_adoption";
}

/**
 * v3 Phase 7b: union laws. A single signed axis
 * rather than the design doc's literal "right-to-work / collective-bargaining
 * sliders" — deliberate simplification, validated as architecturally safe
 * (every other non-policy provision is a raw typed field with its own
 * bespoke editor, no enum constraint to satisfy). Negative = pro-business
 * (right-to-work), positive = pro-worker (collective-bargaining strength),
 * 0 = neutral/no law. Biases `unionizationDriftTarget()` and the strike
 * trigger thresholds nationally — see `src/lib/labour/laborCost.ts`
 * (`buildUnionLawBiasByCountry`) and `src/lib/labour/unionization.ts`.
 */
export interface UnionLawProvision {
  type: "union_law";
  /** -50 (strong right-to-work) .. +50 (strong collective-bargaining protection). */
  bias: number;
  /**
   * Union ban. When present, this provision is a BAN
   * action rather than a bias law: `"ban"` outlaws unions nationally
   * (`FederalBudget.unionsBanned = true`, player unions suspended, NPC
   * unionization decays to 0), `"repeal_ban"` lifts it. A ban provision
   * deliberately does NOT touch `unionLawBias` — repealing the ban restores
   * whatever bias regime was legislated before it (see
   * `applyUnionLawProvision` in `src/lib/labour/unionLaws.ts`).
   */
  banAction?: "ban" | "repeal_ban";
}

/**
 * Electoral law provision (`votingAge` updates `gameState.votingAgeEligible`;
 * `registrationAccess` biases passive Reg drift symmetrically without favouring
 * any specific party beyond existing `sqrt(org)` weighting).
 */
export interface ElectoralLawProvision {
  type: "electoral_law";
  /** Voting-age threshold. Clamped to 16-25 by `resolveVotingAgeEligible`. */
  votingAge?: number;
  /** -50 (heavily restricted registration) .. +50 (automatic registration). */
  registrationAccess?: number;
  /** Japan 1991 only: propose the approved 1994 lower-house mixed-system transition. */
  japanShugiinReform?: true;
}

/**
 * Central bank independence, enacted by law. `grant` hands rate-setting to the
 * bank (and seats its committee, the way the 1997 Bank of England Act created
 * the MPC); `revoke` returns it to the head of government and the finance
 * seat. Writes `CentralBank.governmentControlled` — see
 * `src/lib/centralBank/governance.ts` for the historical defaults it
 * overrides. Refused for shared banks (ECB): one member's legislature cannot
 * rewrite a treaty institution.
 */
export interface CentralBankIndependenceProvision {
  type: "central_bank_independence";
  action: "grant" | "revoke";
}

/**
 * Structural act that splits a combined cabinet department in two. The historical
 * case is the Department of Education Organization Act (1979-80), which carved the
 * Department of Education out of Health, Education, and Welfare (HEW), leaving HHS.
 * Passage enables `positionId` regardless of its era `yearEnabled` (recorded in
 * `gameState.manuallyEnabledSeats`) and renames the parent seat to its post-split
 * name. See `applyCreateDepartmentProvision` and `rosterEra.isSeatActive`.
 */
export interface CreateDepartmentProvision {
  type: "create_department";
  /** Seat id to bring into existence early, e.g. "secretary_of_education". */
  positionId: string;
}

/**
 * Server-authored v2 law snapshot. Proposal clients submit only the family and
 * choice; prices, authority, text, and modeled outcomes are resolved against
 * the current world's reviewed catalog and frozen on the bill.
 */
export interface ResetLawProvision {
  type: "reset_law";
  familyId: string;
  scope: "national" | "regional";
  regionId?: string;
  choice: LawChoice;
  reviewedOption: ReviewedLawOption;
  titleSnapshot: string;
  descriptionSnapshot: string;
  currentLawSnapshot: string;
  currentLawDescriptionSnapshot: string;
  currentChoiceSnapshot: LawChoice;
  currentAnnualAllocationSnapshot: number;
  annualAllocationDeltaSnapshot: number;
  overseeingSeatIdSnapshot: string | null;
  overseeingAgencyIdSnapshot: string;
  primaryMetricEffectsSnapshot: readonly {
    metricId: string;
    favorableNormalizedPoints: number;
  }[];
  balanceBasis: "game-calibrated-provisional";
}

/**
 * Economic system reform, enacted by law: moves the country's marketization
 * dial toward a legislated target instead of leaving it to endogenous drift
 * alone. `dual_track` is a reform socialism (plan and market in parallel, private
 * enterprise legal); `market` is a full market economy; `command` is a return to
 * central planning. Only countries that start the era planned may legislate it
 * (see `canLegislateEconomicSystem`). Applied by
 * `applyEconomicSystemReformProvision`; the turn engine ramps the dial.
 */
export interface EconomicSystemReformProvision {
  type: "economic_system_reform";
  target: EconomicSystemTarget;
}

export type EconomicSystemTarget = "command" | "dual_track" | "market";

export type ConstitutionalReformTarget =
  | "parliamentaryRepublic"
  | "parliamentaryMonarchy"
  | "semiConstitutionalMonarchy"
  | "absoluteMonarchy"
  | "presidential"
  | "semiPresidential";

/**
 * Legislative constitutional reform targeting a country's system of
 * government (e.g. parliamentary republic, constitutional monarchy, or
 * presidential republic). Enacted via two-thirds supermajority by national
 * legislatures. Applied by `applyConstitutionalReformProvision`.
 */
export interface ConstitutionalReformProvision {
  type: "constitutional_reform";
  targetGovernmentType: ConstitutionalReformTarget;
  /** System the country had when the bill was filed. */
  fromGovernmentType?: import("@/lib/constants/countriesCoreTables").GovernmentType;
  /** Public share, 0 to 1, that wanted an earlier monarchy law undone when the bill was filed. */
  reversalSupport?: number;
}

/**
 * Constitutional amendment that activates and configures an elected upper
 * chamber (Senate). Requires a two-thirds vote in each chamber and then
 * ratification by the country's regions/provinces/states. Enactment stores the
 * settlement and seat apportionment; the chamber comes into force with the
 * next election cycle. Not available in World (RP) mode.
 */
export interface UpperChamberReformProvision {
  type: "upper_chamber_reform";
  config: UpperChamberReformConfig;
}

/**
 * Temporary direct fiscal stimulus checks to households. Capped at 2% of annual
 * GDP and disbursed over 1 to 12 turns from Treasury cash first, with sovereign
 * bonds issued automatically for any per-turn shortfall.
 */
export interface StimulusChecksProvision {
  type: "stimulus_checks";
  /** Total package size as a percentage of annual GDP (0.25 to 2.0). */
  gdpPercent: number;
  /** Number of turns over which disbursement is spread (1 to 12, default 12). */
  durationTurns: number;
}

export type PacContributionLawProvision =
  import("@/lib/pacs/rules/contributionLaws").PacContributionLawProvisionInput;

export type BillProvision =
  | PolicyProvision
  | TariffProvision
  | SubsidyProvision
  | EndSubsidyProvision
  | NationalizeProvision
  | PrivatizeProvision
  | DesignateStrategicSectorProvision
  | EmbargoProvision
  | EndEmbargoProvision
  | CorporateOperatingLimitProvision
  | InternationalOrganizationProvision
  | EuropeanTreatyProvision
  | EuroAdoptionProvision
  | UnionLawProvision
  | ElectoralLawProvision
  | CentralBankIndependenceProvision
  | CreateDepartmentProvision
  | ResetLawProvision
  | EconomicSystemReformProvision
  | ConstitutionalReformProvision
  | UpperChamberReformProvision
  | StimulusChecksProvision
  | PacContributionLawProvision
  | DeclareWarProvision
  | JoinConflictProvision;

/** Type guard — true for policy provisions (the historical default). */
export function isPolicyProvision(p: BillProvision): p is PolicyProvision {
  return (
    p.type !== "tariff" &&
    p.type !== "subsidy" &&
    p.type !== "end_subsidy" &&
    p.type !== "nationalize" &&
    p.type !== "privatize" &&
    p.type !== "designate_strategic_sector" &&
    p.type !== "embargo" &&
    p.type !== "end_embargo" &&
    p.type !== "corporate_operating_limit" &&
    p.type !== "international_organization" &&
    // Without this a declaration would be read as a policy provision and written
    // into a policy record — the same trap the union_law branch documents.
    p.type !== "declare_war" &&
    // Same trap as declare_war: unlisted here it reads as a policy provision, and
    // the two consumers write it into a policy record with an undefined
    // legislationTypeId and shift every voting legislator's own positions by it.
    p.type !== "join_conflict" &&
    p.type !== "european_treaty" &&
    p.type !== "euro_adoption" &&
    p.type !== "union_law" &&
    p.type !== "electoral_law" &&
    p.type !== "central_bank_independence" &&
    p.type !== "create_department" &&
    p.type !== "reset_law" &&
    p.type !== "economic_system_reform" &&
    p.type !== "constitutional_reform" &&
    p.type !== "upper_chamber_reform" &&
    p.type !== "stimulus_checks" &&
    p.type !== "pac_contribution_law"
  );
}

export interface BillLifecycleReceipt {
  turn: number;
  fromStatus: string;
  toStatus: string;
  chamber?: string;
  category?: string;
  provisionFamily?: string;
  voteMargin: number;
  counters: {
    billsProcessed: number;
    billsPassed: number;
    billsFailed: number;
    billsVetoed: number;
  };
  enactedCategories: string[];
  transitionedTo: Record<string, number>;
}

export interface FiledSupplyPlan extends SupplyPlan {
  lines: (SupplyLine & { title?: string })[];
}

export interface Bill {
  upperChamberAmendment?: {
    config: UpperChamberReformConfig;
    /** Ratification state while status is "ratifying" (and the final tally after). */
    ratification?: {
      stateIds: string[];
      votingEndsOnTurn: number;
      votes: Record<string, StateRatificationVote>;
      decidedTurn?: number;
    };
  };
  usPresidentialAmendment?: {
    method: UsPresidentialAmendmentMethod;
    ratification?: {
      stateIds: string[];
      votingEndsOnTurn: number;
      votes: Record<string, StateRatificationVote>;
      decidedTurn?: number;
    };
  };
  supplyPlan?: FiledSupplyPlan;
  supplyStatement?: SupplyStatement;
  supplyOutcome?: "enacted" | "ineligible";
  /** Monotonic revision of omnibus spending terms; incremented on each floor amendment. */
  amendmentRevision?: number;
  /** Most recent amendment revision passed by each chamber for bicameral reconciliation. */
  chamberApprovedRevision?: ChamberApprovedRevision;
  /** Number of bicameral bounce-backs triggered by chamber amendments. */
  pingPongRound?: number;
  /** Timestamp of the most recent bounce-back so whip windows reset on a fresh chamber vote. */
  lastChamberBounceAt?: Date;
  /** History of Majority Leader floor spending amendments applied to this omnibus bill. */
  supplyAmendments?: OmnibusAmendmentRecord[];
  /** Regional earmark riders attached by chamber leadership or bill sponsor (capped at 3 / 5%). */
  earmarkRiders?: BillEarmarkRider[];
  confidenceDesignation?: {
    pmCharacterId: ObjectId;
    formedAt: Date;
    formedTurn: number | null;
    designatedAt: Date;
  };
  lifecycleReceipts?: BillLifecycleReceipt[];
  _id: ObjectId;
  title: string;
  summary: string;
  fullText?: string;
  originChamber: BillChamber;
  currentChamber: BillChamber;
  sponsorId: ObjectId | null;
  sponsorName: string;
  sponsorParty?: string;
  /** True when the bill was created via admin override rather than by a seated sponsor. */
  adminProposed?: boolean;
  /** True when an NPP introduces this bill, autonomously or at the national chair's request. */
  nppSponsored?: boolean;
  coSponsors?: { characterId: ObjectId; characterName: string }[];
  status: BillStatus;
  /** Ordinary US bill awaits its chamber majority leader before opening each vote. */
  floorLeadershipGate?: boolean;
  floorDenial?: { chamber: "house" | "senate"; leaderId: ObjectId; decidedAt: Date };
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  votes: Record<string, "for" | "against" | "abstain">;
  /**
   * Public stance pledges keyed by character id. Advisory only: a pledge never
   * writes or binds the vote, it just records what the member said they would do.
   */
  pledges?: Record<string, { stance: "for" | "against" | "undecided"; at: Date }>;
  whippedFromVote?: WhippedFromVoteMap;
  /**
   * Per-voter ideology movement this bill has caused, keyed by character id.
   * A re-vote is measured from `baseline` so the net per bill stays within one
   * step; entries are written by applyBillVotePolicyShift.
   */
  policyShiftLedger?: Record<string, PolicyShiftLedgerEntry>;
  otherChamberVotesFor?: number;
  otherChamberVotesAgainst?: number;
  otherChamberVotesAbstain?: number;
  otherChamberVotes?: Record<string, "for" | "against" | "abstain">;
  otherChamberWhippedFromVote?: WhippedFromVoteMap;
  category?: string;
  /** Server-authored referendum mandate, optional on pre-feature consent bills.
   * Runtime bills are wiped on reset. No backfill is required for other bills. */
  referendumConsent?: {
    regionId: string;
    yesShare: number;
    partyPositions: Array<{ partyId: string; side: "yes" | "no" }>;
    negotiatedTermsRevision?: number;
    termsSnapshot?: import("@/lib/referendum/rules/exitNegotiation").ExitTerms;
  };
  /** Country the bill was proposed in. Required for trade bills; set for all new bills. */
  countryId?: CountryId;
  /** Optional pseudo-state for country-scoped national bills (e.g. "uk_national"). */
  stateId?: string;
  /**
   * Set on the UK annual Budget's vote-vehicle bill: links this bill
   * to the UKBudget for that fiscal year. When such a bill resolves, the UK
   * notifier applies the outcome to the budget (defeat → budgetDefeat confidence
   * hit). The budget's tax/spend content lives in the UKBudget doc, not here.
   */
  budgetFiscalYear?: number;
  legislationTypeId?: string;
  /** @deprecated Legacy proposal-selected responsibility model. New bills derive this from policy options. */
  jurisdictionMode?: JurisdictionMode;
  effectDirection?: number;
  provisions?: BillProvision[];
  proposedAt: Date;
  /**
   * Turn the bill was proposed on. Set by surfaces that enforce a turn-based
   * cooldown (war declarations); absent on everything older, which is why every
   * reader must treat it as optional rather than deriving one from `proposedAt`.
   */
  proposedTurn?: number;
  votingStartedAt?: Date;
  votingEndsAt?: Date;
  /** Game-clock turn on which origin-chamber voting closes. Server resolution uses this. */
  votingEndsOnTurn?: number;
  passedOriginAt?: Date;
  sentToOtherChamberAt?: Date;
  otherChamberVotingStartedAt?: Date;
  otherChamberVotingEndsAt?: Date;
  /** Game-clock turn on which other-chamber voting closes. Server resolution uses this. */
  otherChamberVotingEndsOnTurn?: number;
  passedOtherChamberAt?: Date;
  sentToPresidentAt?: Date;
  presidentActionDeadline?: Date;
  /** Game-clock turn on which the president's action window closes. Server resolution uses this. */
  presidentActionDeadlineOnTurn?: number;
  presidentAction?: "signed" | "vetoed" | "unsigned_law" | "override";
  // Veto messaging — set when the President vetoes via the presidential-action flow.
  /** Public message attached to a presidential veto; 10-280 chars. */
  vetoMessage?: string;
  vetoedByCharacterId?: ObjectId;
  vetoedAtTurn?: number;
  enactedAt?: Date;
  /** First production turn covered by an enacted corporate operating limit. */
  corporateOperatingLimitStartsTurn?: number;
  failedAt?: Date;
  /**
   * Outcome of the national budget validation run at enactment time (audit S6).
   * The national gate is warn-only by design — sovereign deficit spending is a
   * deliberate lane — so this records/surfaces warnings rather than blocking.
   */
  budgetValidation?: {
    costAmount: number;
    newTotalSpending: number;
    newDebt?: number;
    warning?: "DEBT_CEILING_EXCEEDED" | "HIGH_DEBT";
    validatedAt: Date;
  };
  vetoOverrideVotes?: Record<string, "for" | "against">;
  vetoOverrideWhippedFromVote?: WhippedFromVoteMap;
  vetoOverrideVotesFor?: number;
  vetoOverrideVotesAgainst?: number;
  overrideVotingStartedAt?: Date;
  overrideVotingEndsAt?: Date;
  /** Game-clock turn on which the veto-override voting closes. Server resolution uses this. */
  overrideVotingEndsOnTurn?: number;
  overrideEnactedAt?: Date;
  overrideFailedAt?: Date;
  /** Frozen origin-chamber result, set when the bill leaves `active`. */
  voteSnapshot?: BillVoteSnapshot;
  /** Frozen second-chamber result, set when the bill leaves `active_other`. */
  otherChamberVoteSnapshot?: BillVoteSnapshot;
  /**
   * Frozen per-chamber veto-override display, set when the override resolves.
   * Structurally an `OverrideChamberDisplay` (inlined to avoid a db/types ↔ congress
   * import cycle).
   */
  overrideDisplaySnapshot?: {
    house: { for: number; against: number; seats: number };
    senate: { for: number; against: number; seats: number };
  };
  /** Tariff targeting scope — only for tariff bills (per-country, per-category, or universal) */
  tariffScope?: TariffScope;
  /**
   * Filibuster records: each senator who invoked the filibuster.
   * When non-empty, bill needs 3/5 of votes cast (for + against + abstain) to pass.
   * Each invocation costs the senator 25 APs + 5 NPI and extends the deadline 12 hours.
   */
  filibusterInvocations?: {
    characterId: string;
    characterName: string;
    invokedAt: Date;
  }[];
  /**
   * Bill status before the filibuster, so lifecycle can restore it after cloture.
   * "active" = bill is in its origin chamber; "active_other" = bill is in its second chamber.
   */
  preFilibusterStatus?: "active" | "active_other";
  /** National influence spent on provisions — refunded if bill passes */
  proposalNpiCost?: number;
  /** Action points spent to propose — refunded if bill passes */
  proposalActionCost?: number;
  /** National chair who paid for this NPP-sponsored bill; absent on legacy bills. */
  proposalPayerId?: ObjectId;
  internationalAction?: BillInternationalAction;
  /** Optional founding constituent authority, separately bound to its recorded draft. */
  bulgarianConstitutionalMandate?: {
    proposalId: string;
    revision: number;
    kind: "constitution1991" | "dissolution1991";
    /** Absent historical drafts retain immediate dissolution. */
    disposition?: import("../../countries/bg/rules/constitutionalDecision1991").Bg1991ConstituentDisposition;
  };
  /** Romanian electoral authority requires a separately recorded bicameral enactment. */
  romanianElectoralMandate?: {
    proposalId: string;
    revision: number;
    kind: "parliament1992";
  };
  /** HU electoral law remains bound to its separately journaled parliamentary proposal. */
  hungarianElectoralMandate?: {
    proposalId: string;
    revision: number;
    kind: "threshold1994" | "system2011";
  };
  /** Optional for older saves; bound to a separately recorded Russian decision. */
  russianConstitutionalMandate?: {
    proposalId: string;
    revision: number;
    kind: "presidency" | "federalAssembly";
  };
  /** A Duma electoral statute follows normal bicameral votes and presidential enactment. */
  russianDumaElectoralMandate?: {
    proposalId: string;
    revision: number;
    kind: "law1995";
  };
  /** A Council formation statute follows ordinary full-capacity chamber majorities. */
  russianCouncilFormationMandate?: {
    proposalId: string;
    revision: number;
    mode: "regionalHeads" | "regionalDelegates";
  };
  /** Enacted parent mandate for one negotiated federation settlement revision. */
  federationSettlementMandate?: {
    settlementId: string;
    revision: number;
    sourceEntityId: CountryId;
    termsHash: string;
  };
  /** Set on appropriation bills generated by a crisis aid pledge. Discriminates
   *  crisis-aid bills (category "foreign policy", no provisions) for the
   *  per-turn resolution sweep. */
  crisisAidId?: ObjectId;
  /** Set on fast-track bills a legislature lever raises against a Crisis v2
   *  crisis. The per-turn sweep records the lever use or the inaction once the
   *  bill resolves. */
  crisisEmergency?: {
    crisisId: ObjectId;
    leverId: string;
    holderId: ObjectId;
    /** Turn the sweep recorded the outcome; absent while unrecorded. */
    recordedTurn?: number;
  };
  createdAt: Date;
  updatedAt: Date;
}

/** Tariff targeting scope — only applicable to tariff legislation */
interface TariffScope {
  type: "universal" | "per_country" | "per_category";
  /** Target country code when type is "per_country" */
  targetCountry?: string;
  /** Target product category when type is "per_category" (e.g. "agricultural", "electronics") */
  targetCategory?: string;
}

type EffectScope = "national" | "state";

interface LegislationEffectTarget {
  metricCategoryId: MetricCategoryId;
  metricId: string;
  scope: EffectScope;
}

export interface LegislationEffectTargetV2 {
  metricCategoryId: MetricCategoryId;
  metricId: string;
  strength: "weak" | "moderate" | "strong";
}

export interface DemographicTargeting {
  /**
   * A census bucket id, `"<dim>:<bucket>"` (e.g. "race:white", "age:senior").
   * Rows authored before the admin picker moved to the bucket vocabulary carry
   * a voter-archetype id here instead (e.g. "young_renters").
   */
  groupId: string;
  weight: "low" | "medium" | "high";
  stance: "support" | "oppose"; // Whether this group supports or opposes the policy
}

export type AllowedScope = "national" | "state" | "both";

export interface LegislationTypePosition {
  positionId: string;
  name: string;
  chamber:
    | "house"
    | "senate"
    | "commons"
    | "lords"
    | "shugiin"
    | "sangiin"
    | "bundestag"
    | "landtag" // DE Land-level legislatures (added 2026-05-26 with DE legislation overhaul)
    | "dail"
    | "seanad"
    | "npc"
    | "cppcc"
    | "peoplesCongress" // CN Provincial People's Congress (added 2026-05-27 with CN legislation overhaul)
    | "sovietOfTheUnion"
    | "sovietOfNationalities"
    | "republicSupremeSoviet" // SU Supreme Soviet chambers (added with the 1979 USSR)
    | "assembleeNationale"
    | "senat" // FR Parliament chambers (added with 1979 France)
    | "cameraDeputati"
    | "senato" // IT Parliament chambers (added with 1979 Italy)
    | "congresoDiputados"
    | "senado" // ES Cortes chambers (added with 1979 Spain)
    | "riksdag" // SE Riksdag (unicameral; added with 1979 Sweden)
    | "caCommons" // CA House of Commons
    | "caSenate" // CA Senate (appointed)
    | "qcAssembly" // QC National Assembly (successor country)
    | "abAssembly" // AB Legislative Assembly (successor country)
    | "rtxAssembly" // RTX House of Representatives (successor country)
    | "nenAssembly" // NEN Assembly (successor country)
    | "rcaAssembly" // RCA Assembly (successor country)
    | "milletMeclisi"
    | "senato" // TR parliament chambers (added with 1979 Turkey)
    | "volkskammer" // DD Volkskammer (one-party; added with 1979 GDR)
    | "vouli" // GR Vouli (unicameral; added with 1979 Greece)
    | "nationalrat" // AT Nationalrat (unicameral; added with 1979 Austria)
    | "eduskunta" // FI Eduskunta (unicameral; added with 1979 Finland)
    | "nationalAssembly"
    | "sejm"
    | "grandNationalAssembly"
    | "federalAssembly"
    | "supremeSoviet"
    | "chamberOfThePeople" // Batch-A Eastern-bloc one-party lower chambers
    | "chamber" // BR Chamber of Deputies (lower house; added with 1953 Brazil legislation)
    | "lokSabha"
    | "houseOfReps"
    | "legislativeYuan"
    | "majlisAlShura"
    | "majlis"
    | "chamberOfDeputies"
    | "arDeputy"
    | "verkhovnaRada"; // 2027-default expanded NPP lower chambers
}

/**
 * Direct per-turn metric effect from a policy option.
 * Each turn this policy is active, the metric changes by ratePerTurn (after scope multiplier).
 * Positive = increases metric, negative = decreases metric.
 */
export interface PolicyOptionMetricEffect {
  category: MetricCategoryId;
  metricId: string;
  /** Direct additive change to the metric per turn (e.g. -0.04 for -0.04%/turn uninsured rate) */
  ratePerTurn: number;
}

export type JurisdictionMode =
  | "national_direct"
  | "national_floor"
  | "concurrent"
  | "grant_supported_regional"
  | "regional_discretion";

export type LawKind =
  | "regime"
  | "service_program"
  | "capital_program"
  | "transfer_program"
  | "revenue"
  | "regulation"
  | "constitutional"
  | "structural"
  | "emergency";

export type LawImplementationMode =
  | "direct"
  | "regulation"
  | "formula_grant"
  | "discretionary_grant"
  | "matching_grant"
  | "mandate"
  | "automatic_transfer";

export type AppropriationClass = "operating" | "capital" | "transfer" | "demand_led";
export type FundingSemantics =
  "authorization_only" | "appropriation_included" | "standing_mandatory";

export interface LegislationAdministration {
  /** Stable responsibility used by laws across cabinet reshuffles and department renames. */
  primaryPortfolioId: string;
  supportingPortfolioIds?: string[];
  lawKind: LawKind;
  implementationMode: LawImplementationMode;
  /** Jurisdiction modes authored across this law's options. Not a player-selectable list. */
  allowedJurisdictionModes: JurisdictionMode[];
  /** Federal or regional default used when an option does not author an override. */
  defaultJurisdictionMode: JurisdictionMode;
  appropriationClass?: AppropriationClass;
  fundingSemantics?: FundingSemantics;
  capacityDemand?: Record<string, number>;
  rampProfileId?: string;
  maintenanceProfileId?: string;
  policyFamilyId: string;
  conflictSetIds?: string[];
  /**
   * Compatibility pointer for the vertical slice. New catalog entries resolve a
   * portfolio through the country/era department catalog instead of persisting
   * a department name on the law.
   */
  primaryDepartmentId?: string;
  /** Compatibility pointer for existing office read models. */
  responsiblePositionId?: string;
  /** Compatibility alias for documents written by the proof slice. */
  jurisdictionMode?: "national_direct";
}

export interface PolicyOptionImplementation {
  programId: string;
  fundingSemantics: FundingSemantics;
  appropriationClass: AppropriationClass;
  obligationPriority: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** Compatibility shorthand for a single capacity pool. */
  capacityType?: string;
  capacityDemand?: Record<string, number>;
  rampProfileId?: string;
  maintenanceProfileId?: string;
  outcome?: {
    category: MetricCategoryId;
    metricId: string;
  };
}

export interface LegislationPolicyOption {
  id: string;
  /** Authored delivery consequence, such as an explicit devolution or grant option. */
  jurisdictionMode?: JurisdictionMode;
  name: string;
  explanation?: string; // Real-world explanation of what this policy does
  stance: "left" | "center" | "right";
  effectDirection: -1 | 0 | 1;
  economic: number;
  social: number;
  rate?: number; // Tax rate percentage for tax legislation
  /**
   * Per-bucket approval impacts (-100 to +100), keyed "dim:bucket" in the
   * Layer-1 census vocabulary (`"education:no_college"`). Applied when voting
   * on bills with this policy.
   */
  bucketApprovals?: Record<string, number>;
  /** Direct per-turn metric effects when this option is the active policy */
  metricEffects?: PolicyOptionMetricEffect[];
  /** Department delivery metadata. Absent options remain on the legacy effect path. */
  implementation?: PolicyOptionImplementation;
  /**
   * Annual cost as a multiplier of GDP per capita.
   * E.g. 0.07 means 7% of GDP per capita per person → total annual cost = multiplier × GDP.
   * Scales naturally with the economy. Takes priority over annualCostPerCapita if both set.
   */
  gdpPerCapitaMultiplier?: number;
  /**
   * Annual cost per person per year in USD (or local currency unit).
   * Use gdpPerCapitaMultiplier instead when cost should scale with the economy.
   */
  annualCostPerCapita?: number;
  /**
   * Era cost model (Spec B, flag-on only). Fraction of GDP for gdpFraction-class
   * types: cost = gdpCostFraction × GDP. Never read when eraSystemEnabled is off.
   */
  gdpCostFraction?: number;
  /**
   * Era cost model (Spec B, flag-on only). Fraction of per-capita income for
   * perCapita-class types: cost = incomeCostFraction × incomeAnchor(country,year)
   * × population. Never read when eraSystemEnabled is off.
   */
  incomeCostFraction?: number;
  /** Minimum wage rate in dollars per hour (for minimum wage legislation) */
  minimumWageRate?: number;
  /**
   * Political-legislation v2 cost model (spec §5.1). Its PRESENCE is the
   * new-generation discriminator: routing checks costModelV2 FIRST and
   * delegates to the new cost engine; the legacy flat fraction fields above
   * are NEVER written on new-generation options (collision impossible by
   * construction). Level 0 carries an empty object (repealed: zero terms).
   */
  costModelV2?: {
    gdpCostFraction?: number;
    incomeCostFraction?: number;
    gdpRevenueFraction?: number;
  };
}

export interface EffectTargetWeighted {
  metricCategoryId: MetricCategoryId;
  metricId: string;
  weight: number; // -1.0 to 1.0, where magnitude is effect strength, sign can invert relationship
  adjustmentHalfLife?: number; // If set, effect decays over this many turns (economy adapts)
}

/**
 * Which stateDemographics group field a DemographicEffect moves.
 * - "population": group population share (legacy channel, always active).
 * - "economicLean" / "socialLean": group lean on the shared −5..+5 axis.
 * - "turnout": group turnout percentage (0-100).
 */
export type DemographicEffectTarget = "population" | "economicLean" | "socialLean" | "turnout";

/**
 * Layer-1 demographic target: prefer `{ dim, bucket }` (`groupId` kept only for
 * unmigrated DB documents). Bucket targets support lean/turnout axes; population
 * movements belong in `src/lib/demographics/cohortFlows.ts`.
 */
export interface DemographicEffect {
  /** @deprecated Author `{ dim, bucket }` instead — see the doc comment above. */
  groupId?: string;
  /** Layer-1 dimension ("education", "race", "ethnicity", "income", …). */
  dim?: string;
  /** Bucket key within `dim` ("no_college", "white", "degree_plus", …). */
  bucket?: string;
  direction: number; // -1 to +1, rate of change per cycle
  /**
   * Which enacted option score scales this effect. Absent = "economic" (the
   * legacy behavior for every seeded effect). "social" is for laws whose options
   * vary only on the social axis (their economic score is 0, so the default
   * strength would be 0 and the effect could never move).
   */
  strengthAxis?: "economic" | "social";
  /** Target field. Absent = "population" — legacy seed data behaves exactly as before. */
  target?: DemographicEffectTarget;
  /**
   * Strength multiplier on the per-turn shift. Absent = 1. Clamped at read time
   * to [0.25, 3] (see clampDemographicEffectMagnitude in demographicEffects.ts)
   * so seed typos cannot create runaway per-turn shifts.
   */
  magnitude?: number;
  /**
   * When `true` (for `economicLean` | `socialLean` | `turnout`), durably shifts the
   * Layer-1 baseline via `src/lib/demographics/durableRealignment.ts` without
   * deviation caps or decay (opposing effects still net against it). Default false
   * keeps the bounded, decaying per-turn overlay.
   */
  permanent?: boolean;
}

export interface LegislationType {
  _id: string;
  name: string;
  description: string;
  explanation?: string; // Detailed real-world explanation shown in propose modal
  policyDomain: string;
  subCategory: string;
  effectTarget?: LegislationEffectTarget;
  positions: LegislationTypePosition[];
  policyOptions?: LegislationPolicyOption[];
  nationalOnly?: boolean;

  // NEW: Scope control (replaces nationalOnly)
  allowedScope?: AllowedScope;

  /** Durable portfolio ownership. Display names remain country- and era-resolved. */
  administration?: LegislationAdministration;

  // NEW: Multiple effect targets
  effectTargets?: LegislationEffectTargetV2[];

  // NEW: Weighted effect targets (multiple metrics with weights)
  effectTargetsWeighted?: EffectTargetWeighted[];

  // NEW: Demographic effects (population shifts over time)
  demographicEffects?: DemographicEffect[];

  // NEW: Demographic targeting
  demographicTargeting?: DemographicTargeting[];

  // NEW: Budget impact (not yet implemented)
  budgetCost?: number; // Percentage of budget (0-100)
  budgetCategory?: string; // Maps to spending category (e.g., "education", "healthcare")

  /**
   * Marks this legislation type as a central-to-regional grant program.
   * When true, enacted-law cost is routed into `federalBudget.spending.stateGrants`
   * (the "Westminster Funding"/"Local Allocation Tax"/etc. line on the national
   * budget) instead of `byCategory[budgetCategory]`. Keeps the federal-budget
   * grants total in sync with the per-region grant the country pipeline
   * (regionalBudget.ts) is actually paying out — single source of truth.
   */
  isGrant?: boolean;

  // Tax rate legislation support
  taxRateChange?: {
    scope: "federal" | "state";
    taxType:
      | "incomeTax"
      | "incomeTaxLow"
      | "incomeTaxMiddle"
      | "incomeTaxHigh"
      | "capitalGainsTaxLow"
      | "capitalGainsTaxMiddle"
      | "capitalGainsTaxHigh"
      | "domesticCorporateTax"
      | "foreignCorporateTax"
      | "payrollTax"
      | "tariffs"
      | "salesTax"
      | "propertyTax"
      | "residentTax"
      | "fixedAssetTax"
      // DE-specific tax types (usable by other countries once seeded)
      | "tradeTax" // DE Gewerbesteuer (Hebesatz, regional / Land-level)
      | "solidaritySurcharge" // DE Soli — surcharge on income tax owed
      // CN-specific tax types
      | "landValueAddedTax" // CN 土地增值税 — capital gains on real-estate transactions
      | "urbanMaintenanceTax" // CN 城市维护建设税 — surcharge on VAT receipts
      | "stampDuty" // CN 印花税 — documented-transaction levy
      // IE-specific tax types
      | "universalSocialCharge" // IE USC — separate levy on gross wages above thresholds
      | "capitalGainsTax" // IE CGT — 33% statutory on realized gains; first peer to add this dial
      | "exciseDuty"; // IE Excise — alcohol/tobacco/fuel multiplier; 100 = baseline calibration
  };

  // Country scope: which country this legislation type applies to.
  // br/ng are reserved for future seeding (referenced by api/country and budgets.ts presets).
  // sco/wls are reserved for the latent secession countries (no legislation seeded until activation).
  countryScope?:
    | "us"
    | "uk"
    | "jp"
    | "de"
    | "ie"
    | "br"
    | "cn"
    | "ng"
    | "hu"
    | "pl"
    | "ro"
    | "yu"
    | "bg"
    | "ukr"
    | "blr"
    | "cs"
    | "bal"
    | "ru"
    | "fr"
    | "it"
    | "es"
    | "se"
    | "tr"
    | "gr"
    | "at"
    | "fi"
    | "dd"
    | "sco"
    | "wls"
    | "ca"
    | "qc"
    | "ab"
    | "rtx"
    | "rca"
    | "nen"
    | "in"
    | "au"
    | "kr"
    | "tw"
    | "sa"
    | "ir"
    | "mx"
    | "za"
    | "ar";

  /**
   * Political-legislation v2 (spec §6): the typed law's metric targets,
   * consumed by the future dynamics engine. Written only on new-generation docs.
   */
  politicalMetricTargets?: Array<{ metricId: string; weight: number }>;

  /**
   * Tax-slider metadata (ruling #16): continuous-rate tax laws. Presence marks
   * a new-generation TAX law (they carry no policyOptions ladder). Proposals
   * carry a slider-chosen rate; enactment routes through applyTaxRateChange.
   */
  taxSlider?: {
    scope: "federal" | "state";
    taxType: string;
    minRate: number;
    maxRate: number;
    step: number;
    baselineRate: number;
    waypoints: Array<{ rate: number; label: string }>;
  };

  // NEW: Admin metadata
  source?: "seed" | "admin";
  isPermanent?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface StatePolicyRecord {
  _id: ObjectId;
  scope: "national" | "state";
  stateId?: string;
  legislationTypeId: string;
  economic: number;
  social: number;
  updatedAt: Date;
}
