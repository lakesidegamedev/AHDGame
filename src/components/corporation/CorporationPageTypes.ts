import type { SbaQuote } from "@/lib/banking/sbaLine";
import type { SectorCrisisEffects } from "@/lib/crises/rules/sectorCrisisEffects";
import type { LastTurnReconciliation } from "@/lib/corporations/rules/lastTurnReconciliation";
import type { SiteStatement } from "@/lib/corporations/rules/siteStatement";
import type { CountryStatement } from "@/lib/corporations/queries/corporationDetail/countryStatements";
import type { CorporationType, OperatingSectorType } from "@/lib/constants/corporations";
import type { ShareHoldingTerms } from "@/lib/corporations/rules/holdingTerms";
import type { ShareOwnershipBalance } from "@/lib/corporations/queries/corporationDetail/shareholders";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { LoyaltyLabel } from "@/lib/market/brandLoyalty";
import type { LicenceActionView } from "@/lib/corporations/corporateEthics";
import type { EthicsScore } from "@/lib/corporations/rules/ethicsRanking";
import type { FillRateBand } from "@/lib/corporations/financialFogOfWar";
import type { BuildQueueSummary } from "@/lib/corporations/sectorBuildQueue";
import type { CorpAutopilotAdvisoryKind, CorporateOfficerRole } from "@/lib/db/types/corporation";

export interface CorporateOfficerSummary {
  role: CorporateOfficerRole;
  name: string;
  characterId: string;
}

export interface ShareholderInfo {
  /** Owner-only purchase ages and cost basis. */
  holdingTerms?: ShareHoldingTerms;
  /** Set for individual character shareholders */
  characterId?: string;
  /** Set for corporate shareholders */
  corporationId?: string;
  shares: number;
  /** Corporate register shares before adding back sell reservations for control. */
  registeredShares?: number;
  /** Founder supershare count (dual-class corps). Votable amount is min(superShares, shares). */
  superShares?: number;
  name: string;
  sequentialId?: number;
  /** Corporate shareholder: issuer's logo (same Avatar `url` as character avatars) */
  logoUrl?: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  /** Character shareholder's home state — used to gate the Vote CEO button to HQ-state residents. */
  homeState?: string;
  /** Character shareholder's country — vote eligibility also requires same country as corp HQ. */
  countryId?: string;
  /** Imperial-character shareholders can't be CEO candidates (vote API only resolves `characters`). */
  isImperial?: boolean;
  /** NPP shareholders — display name only, no profile link or voting. */
  isNpp?: boolean;
  /** True when this shareholder is an index fund (fundId was set). */
  isFund?: boolean;
  /** Fund slug for linking to /stockmarket/.../fund/[slug]. Only present for index-fund shareholders. */
  fundSlug?: string;
  /** Fund scope — drives which stockmarket path segment to use. */
  fundScope?: "country" | "global";
  /** Country code for country-scoped funds. */
  fundCountryId?: string;
}

/**
 * Corp-wide physical rollup (plants tier). Null outside plants.
 * Units are output units on the DAILY clock, matching every per-sector figure.
 */
interface CorporationPhysicalRollup {
  capacityUnits: number;
  producedUnits: number;
  soldUnits: number;
  /** Σsold ÷ Σproduced, not the mean of per-sector ratios. Null if nothing ran. */
  fillRate: number | null;
  settledSalesShare?: number | null;
  /** Share of output sent to the company's own sites (0-1). Insider-only; null when none. */
  ownSiteShare?: number | null;
  /** Capacity paid for but not yet productive, ₳. */
  constructionInProgressAnchor: number;
  unitsOnOrder: number;
  buildingSectorCount: number;
  mothballedSectorCount: number;
  sectorCount: number;
}

/** One procurement contract as the supplying CEO sees it. */
export interface CorporationContractView {
  _id: string;
  countryId: string;
  component: string;
  lotsOrdered: number;
  lotsDelivered: number;
  pricePerLot: number;
  status: string;
  /** Turn the order was signed, which anchors the delivery schedule. */
  awardedTurn: number;
  /** Lots this plant would deliver next turn at its current output. */
  projectedLotsPerTurn: number;
  /** Revenue earned so far — cash actually received (falls back to lots delivered x the struck price). */
  earned: number;
  /** Whole lots built and banked but not yet shipped, and the fraction still accumulating. */
  lotsBuiltNotDelivered: number;
  partialLot: number;
  /** Cash received, and what building those lots cost - margin, not gross. */
  amountPaid: number;
  productionCostPaid: number;
  /** Break-even for one lot at current input prices; null when the plant no longer exists. */
  unitProductionCost: number | null;
  /** Local currency the buyer still has committed against this order. */
  encumberedAmount: number;
  /** Why the last delivery turn banked output instead of shipping it. */
  carryReason?: string;
  carryReasonText?: string;
  carryReasonTurn?: number;
  /** Turn this order must be fully delivered by. Absent on tenders with no deadline. */
  dueTurn?: number;
  /** Turns from signing to the deadline, as posted. */
  deliveryWindowTurns?: number;
  /** Turn the last outstanding lot actually arrived. */
  completedTurn?: number;
  /** Fee settled on a late completion, and whether it was collected. */
  lateFee?: number;
  lateFeePaid?: boolean;
  /** Finish turn at current output and what missing the deadline would cost. */
  deadlineForecast?: {
    projectedTurn: number | null;
    lateTurns: number;
    lateFee: number;
  };
  /** Production lines this order holds, and the plant's total (suggestion #281). */
  assignedFactories: number;
  totalFactories: number;
  /** Which plant this order is on (name or host state). */
  plantLabel: string;
  /** The grade this order is written for (0..3). */
  gradeCeiling?: number;
  /** Public disclosure that the awarding minister had an interest in this corporation. */
  selfDealing?: { basis: "owner" | "shareholding"; stakeShare: number; ministerName?: string };
  /** How a cancelled order ended, and what the buyer owed for ending it that way. */
  termination?: {
    basis: "withdrawal" | "cause" | "convenience";
    fee: number;
    lotsCancelled: number;
    ministerName?: string;
  };
}

/**
 * Defence procurement position — the orders a corporation holds from governments, what
 * they have earned, and the grade ceiling its R&D puts on what it can deliver.
 *
 * Served by `/api/corporations/[id]` as a SIBLING of `corporation`, not a field on it —
 * reading it off the corporation object yields undefined and a permanently empty panel.
 */
export interface CorporationBoardOfferView {
  _id: string;
  name: string;
  component: string;
  grade: number;
  lots: number;
  pricePerLot: number;
  value: number;
  windowTurns: number;
  minStanding: number;
  standing: number;
  basis: string;
  basisText: string;
  /** Rush orders pay more and are due sooner. */
  urgency?: string;
  note: string;
  postedTurn: number;
  expiresTurn: number;
  /** Turns left to answer, counting the current one. */
  turnsLeft: number;
  eligible: boolean;
  ineligibleReason?: string;
  /** Estimated production cost per lot at current input prices, for the CEO's decision. */
  estimatedCostPerLot?: number | null;
}

export interface CorporationBoardPlantView {
  _id: string;
  label: string;
  components: string[];
}

export interface CorporationDefenceView {
  contracts: CorporationContractView[];
  /** Open requirements the ministry is posting for this corporation's country. */
  board: CorporationBoardOfferView[];
  /** Defence plants that can be nominated when signing. */
  boardPlants: CorporationBoardPlantView[];
  /** This corporation's standing on its own country's work, 0..100. */
  standing: number;
  /** Offers awaiting this CEO's answer. */
  pendingCount: number;
  /** The turn the payload was built for, so a schedule can place today on its track. */
  currentTurn?: number;
  /** Highest grade this corporation can currently deliver (0..3). */
  gradeCeiling: number;
  totalEarned: number;
  /** Earnings net of what building the materiel cost. */
  totalNetMargin: number;
  /** Local currency governments still have committed against this corporation's orders. */
  totalEncumbered: number;
  /** Board requirements this corporation is still building. */
  liveBoardOrders?: number;
  /** Board requirements it may hold at once. */
  boardOrderCap?: number;
}

export interface CorporationDetail {
  /** Set when the figures are visible only because the viewer is an admin. */
  adminView?: boolean;
  canManageAcquisitions?: boolean;
  canEditEditorialStance?: boolean;
  /** Public CEO-published position, exposed only while the world gate is on. */
  editorialStance?: { economic: number; social: number };
  mediaEditorialEnabled?: boolean;
  mediaOperatingModelsEnabled?: boolean;
  /**
   * True when this world runs `marketSystemMode >= "plants"` — sectors are
   * plants you BUILD, so every surface swaps its growth vocabulary for a
   * capacity one. Absent/false everywhere else.
   */
  plantsMode?: boolean;
  labourEnabled?: boolean;
  /** Corp-wide physical rollups; null/absent outside plants. */
  physical?: CorporationPhysicalRollup | null;
  _id: string;
  sequentialId?: number;
  name: string;
  /**
   * True when a published, non-private wiki page exists. The hero only links
   * to Wiki when this is true, since an unpublished slug renders Not Found.
   * Absent on stale payloads; treat as unknown.
   */
  wikiPagePublished?: boolean;
  /** Lightweight summaries folded into the detail payload so Overview avoids extra fetches. */
  openVotesCount?: number;
  hasNationalizationStatus?: boolean;
  bondSummary?: {
    activeCount: number;
    hasDefaulted: boolean;
    soonestMaturityTurn: number | null;
  };
  /**
   * CEO self-acquisition window status — present only for the corp's own CEO.
   * Drives the buy-modal live status + countdown for the 10%/120-turn cap.
   */
  ceoShareWindow?: {
    capShares: number;
    acquiredShares: number;
    reservedShares: number;
    remainingShares: number;
    freesUpInTurns: number;
    capPercent: number;
    windowTurns: number;
  } | null;
  /** Stock ticker symbol (1–5 uppercase letters). Absent on legacy corps. */
  tickerSymbol?: string;
  description?: string;
  type: CorporationType;
  /** Country where the corporation is headquartered */
  countryId: string;
  secondaryType?: OperatingSectorType | null;
  typeSwitchCooldownUntilTurn?: number | null;
  typeSwitchTurn?: number | null;
  currentTurn: number;
  /** Present only for the owning CEO when primary underwriting is enabled. */
  primaryUnderwritingEnabled?: boolean;
  primaryUnderwritingMandate?: {
    bankCorporationId: string;
    charteredTurn: number;
    currencyCode: string;
    feeRate: number;
  } | null;
  typeLabel: string;
  headquartersState: string;
  headquartersStateName: string;
  /** Ratified federation settlement awaiting the owner's playable HQ choice. */
  federationPendingHeadquartersId?: string;
  liquidCapital: number;
  /** Currency code for liquidCapital (defaults to "USD" for pre-forex corps) */
  liquidCurrencyCode: string;
  marketingBudget: number;
  ceoSalary: number;
  brandColor?: string;
  marketingStrength: number;
  /** Absent for outside viewers of a private corporation (redacted). */
  marketingStrengthGrowth?: number;
  /** Share of marketing strength lost per turn (0 before decay is on). Redacted like growth. */
  marketingDecayRate?: number;
  /**
   * Brand loyalty (Package A) player-facing 5-label scale. Present for everyone
   * when the feature is on for this corp; absent ⇒ hide the indicator. The RAW
   * number is NEVER sent to non-owners.
   */
  brandLoyaltyLabel?: LoyaltyLabel;
  /** RAW brand loyalty (0–100) — owner/CEO only. Absent for other viewers. */
  brandLoyalty?: number;
  /** Corp's established price-identity norm (0–1) — owner/CEO only, for pricing hints. */
  brandPostureNorm?: number;
  /** Average product quality (0–100) — shown as a number to everyone when present. */
  averageQuality?: number;
  /** The last visible move in average quality, from the turn snapshots. Absent when it has not moved. */
  averageQualityPillars?: import("@/lib/corporations/rules/qualityChange").QualityPillarsView;
  averageQualityChange?: import("@/lib/corporations/rules/qualityChange").QualityChange;
  logisticsBudget: number;
  logisticsStrength: number;
  /** Absent for outside viewers of a private corporation (redacted). */
  logisticsStrengthNetChange?: number;
  /** Management overhead applied last turn, margin points, measured on the whole control group. */
  managementOverheadPp?: number;
  /** Size-weighted site slots sprawl was charged on last turn. */
  sprawlSlots?: number;
  /** How far research money goes thanks to home-country science; 1 means no bonus. */
  researchClimateFactor?: number;
  /** Industries with at least one site that is not cold-stowed. */
  activeIndustryCount?: number;
  /** This world gives single-industry corporations a running cost credit. */
  singleIndustryCreditEnabled?: boolean;
  rdBudget: number;
  rdScore: number;
  /** Absent for outside viewers of a private corporation (redacted). */
  rdScoreNetChange?: number;
  /** What marketing, logistics and R&D moved last turn, from settled snapshots. */
  lastTurnStrengthChange?: {
    turn: number;
    marketing: number | null;
    logistics: number | null;
    rd: number | null;
  };
  /** Active product projects paid from part of the R&D budget. */
  rdDevelopmentProjects?: {
    id: string;
    stage: string;
    paidAnchor: number;
    thresholdAnchor: number;
    label: string;
  }[];
  marketCapitalization: number;
  logoUrl?: string;
  headerImageUrl?: string;
  /** Share price (single source of truth for all contexts). */
  sharePrice: number;
  /** True when at-market float trades settle against the finite currency pool. */
  equityMarketPoolActive?: boolean;
  /** Executable per-share bid and ask, in this corporation's local currency. */
  marketBidPrice?: number;
  marketAskPrice?: number;
  /** Shares the currency pool can buy immediately at marketBidPrice. */
  marketDepthShares?: number;
  totalShares: number;
  publicFloat: number;
  boardMode?: "none" | "simplified" | "full";
  /** IPO shares issued but awaiting cash-backed market placement. */
  pendingIpoShares?: number;
  /** Approved post-IPO share issuance waiting for the next turn tick to start placing. */
  pendingShareIssuanceShares?: number;
  shareholders: ShareholderInfo[];
  shareOwnership?: ShareOwnershipBalance;
  /** Dual-class supershare vote multiplier; absent = one share one vote. */
  superShareMultiplier?: number;
  /** Turn the dual-class structure was adopted. */
  superSharesAdoptedAtTurn?: number;
  dividendRate: number;
  lastDividendChange: string | null;
  /** Turn the next director term ends, or null when no seat has a director. */
  nextBoardElectionTurn?: number | null;
  lastShareIssuance: string | null;
  /** Share-buyback settlement mode: "instant" (treasury) or "escrow" (market-making desk). */
  shareBuybackMode?: "instant" | "escrow";
  /** Share-buyback escrow balance in the corp's local currency; may be negative (a buyback debt). */
  shareEscrowBalance?: number;
  /** Local-currency amount auto-funded from treasury into escrow each turn (escrow mode). */
  escrowFundingPerTurn?: number;
  operatingReserveBalance?: number;
  operatingReserveFundingPerTurn?: number;
  /**
   * Most recent per-turn net income in the corp's local currency. Drives the
   * escrow auto-funding warning in the CEO Budget panel. Undefined for legacy
   * corps with no income data.
   */
  recentNetIncome?: number;
  /** Turn of the CEO's last escrow withdrawal (enforces the 24-turn cooldown). */
  lastEscrowWithdrawalTurn?: number;
  /** Turn when CEO last ran a stock split / reverse split */
  lastShareStructureTurn?: number | null;
  /** Turns until CEO may change share structure again (0 = allowed) */
  shareStructureCooldownTurnsRemaining?: number;
  /** Era-scaled reverse-split floor (share counts deflate with the era). */
  shareConsolidationMinTotalShares?: number;
  /** Era-scaled founding share base, for the "founding size" shortcut. */
  foundingTotalShares?: number;
  ceoVacant: boolean;
  /** True while the board has appointed an interim CEO. */
  ceoInterim?: boolean;
  /** Character ID of the current CEO (absent for NPC/NPP/imperial CEOs). Used for concentration-penalty tooltip. */
  ceoCharacterId?: string | null;
  /** Underlying owner character while an NPP caretaker runs the corp (absent otherwise). Keeps the CEO tab reachable for reclaim. */
  caretakerUnderlyingCharacterId?: string | null;
  /** Owner-selected caretaker operating mandate. */
  caretakerMandate?: "active" | "passive";
  /** Autopilot state, sent to the owner only; null when off or not the owner. */
  autopilot?: {
    /** The levers it works itself, after the owner's limits on it. */
    runs?: { pricing: boolean; budgets: boolean; dividends: boolean };
    enabledTurn: number;
    proposals?: Partial<
      Record<"found" | "dividends", import("@/lib/db/types/corporation").CorpAutopilotProposal>
    >;
    assistant?: {
      name: string;
      trackRecord: import("@/lib/db/types/npp").NppCeoTrackRecord;
    } | null;
    budgetChanges?: import("@/lib/corporations/rules/autopilotBudgetRule").AutopilotBudgetChanges;
    advisories: Array<{ kind: CorpAutopilotAdvisoryKind; sinceTurn: number; subject?: string }>;
  } | null;
  /** Turns left on the post-reclaim cooldown before a new caretaker may be installed (0 = none). */
  caretakerReappointCooldownTurnsRemaining?: number;
  pendingCeoCharacterId: string | null;
  createdAt: string;
  /**
   * Credit rating snapshot from the last turn. Matches the
   * credit-rating-change notification. Display goes through
   * `resolveCreditStanding`, which prefers the live bond-info rating and falls
   * back to this. Absent for pre-snapshot (legacy) corps.
   */
  creditRatingSnapshot?: string;
  /**
   * Percent of shares held by index funds (0–100, one decimal). Suggestion #62.
   */
  indexOwnershipPercent?: number;
  /**
   * True when index ownership has reached the level that earns the one-notch
   * credit upgrade and the share-price premium.
   */
  indexInclusionActive?: boolean;
  /** One-notch credit downgrade: a public company whose CEO holds over 65% of the shares. */
  insiderConcentrationActive?: boolean;
  /** Conduct score built from public records, with every factor behind it. */
  conduct?: EthicsScore;
  licenceActions?: LicenceActionView[];
  /** Persisted smoothed composite score matching `creditRatingSnapshot`. */
  creditCompositeSnapshot?: number;
  /** Country owner ID for national corporations */
  countryOwnerId?: string;
  /** Owned by a country, through `countryOwnerId` or a state ownership state. */
  isStateOwned?: boolean;
  /** Whether this corporation is nationalized (margin penalty applies) */
  isNationalized?: boolean;
  /** Whether the corporation is private (financials hidden from non-CEO viewers) */
  isPrivate?: boolean;
  /** The viewer is CEO of the corporation that controls this subsidiary. */
  viewerIsControllingParentCeo?: boolean;
  viewerIsShareholder?: boolean;
  /** The viewer's account runs this corporation, through a character that may not be the active one. */
  viewerAccountRunsCorporation?: boolean;
  /** Global feature gate — when true, the decade-gated Tech tab is shown. */
  techTreesEnabled?: boolean;
  /** Global feature gate — when true, the private supply-agreements panel is shown to the CEO. */
  supplyAgreementsEnabled?: boolean;
  /** Global feature gate — when true, the Contracts tab (offers/active extraction contracts) is shown. */
  contractIssuanceEnabled?: boolean;
  /** Global plants-tier feature gate for the manufacturing Product Studio. */
  productLinesV2Enabled?: boolean;
  /** Global feature gate for Retail V2 (stock-holding retail & producer retail pool). */
  retailV2Enabled?: boolean;
  /** Global feature gate for the paid Media Product Studio. */
  mediaProductSlatesEnabled?: boolean;
  /** ID of an open privatization vote, if any. Used to mount the vote panel. */
  openPrivatizationVoteId?: string | null;
  /**
   * Public executive-nationalization risk surface (player corps only). Present
   * while the corp's financial-distress grace clock runs; drives the at-risk
   * badge. Null/absent when not at risk.
   */
  nationalizationRisk?: { sinceTurn: number; turnsUntilEligible: number } | null;
  /**
   * Public legislative-nationalization threat surface (non-state corps). Present
   * when a pending taking or a bill in voting targets the corp or its sectors;
   * drives the "facing nationalization" hero chip. Null/absent when none.
   */
  nationalizationThreat?: {
    whole: boolean;
    sectorCount: number;
    stage: "voting" | "pending" | "both";
    soonestTakingDeadlineTurn: number | null;
    turnsUntilTaking: number | null;
  } | null;
  /** Turn when corp last did an IPO (private→public). Used for cooldowns. */
  lastIpoTurn?: number;
  /** Turn when corp last went private via buyout. Used for IPO cooldown anchor. */
  lastPrivatizationTurn?: number;
  /** Turn when corporation was last renamed (48-turn cooldown). Null if never renamed. */
  lastRenameTurn?: number | null;
  /** ISO string of last shareholder address send (12-hour cooldown). Null if never sent. */
  lastShareholderAddressAt?: string | null;
  /** Active legal structure short name (e.g. "LLC", "C-Corp"). */
  legalStructureLabel?: string;
  /** Player-facing tax treatment of the legal form for this corporation. */
  legalStructureTaxLabel?: string;
  /** Pass-through tax reform progress 0 to 1 (0 before it starts). */
  passThroughTaxPhase?: number;
  /** Reform start turn, supplied only for affected legal structures. */
  passThroughTaxStartTurn?: number;
  /** Owner tax on pass-through profit collected at source (per day). */
  passThroughOwnerTax?: number;
  /** Active legal structure ID (defaults to country default when absent). */
  legalStructure?: string;
  /** Turn when CEO may next change legal structure (48-turn cooldown). */
  legalStructureChangeCooldownUntilTurn?: number | null;
  /** Another corporation holds >50% — subsidiary of this parent */
  parentCorporation?: {
    _id: string;
    sequentialId?: number;
    name: string;
    ownershipPct: number;
  } | null;
  /**
   * Parent-consent path for this private corporation's IPO. Present only when
   * the controlling parent is its sole non-CEO shareholder.
   */
  listingParentApproval?: {
    /** A valid approval from the parent's current CEO is recorded. */
    approved: boolean;
    /** Turn the current approval was recorded, when approved. */
    approvedAtTurn?: number;
    /** Viewer is the controlling parent's CEO and can approve or withdraw it. */
    canApprove: boolean;
  } | null;
  /** Corps this corporation controls (>50% corporate stake) */
  subsidiaries?: Array<{
    _id: string;
    sequentialId?: number;
    name: string;
    ownershipPct: number;
  }>;
  /** Logged-in CEO may merge if their corp holds >75% */
  hostileTakeoverEligibility?: {
    /** Banks able to fund the squeeze-out in the buyer's treasury currency. */
    lenders: { id: string; name: string }[];
    estimatedCostLocal: number;
    parentCashLocal: number;
    parentCorporationId: string;
    ownershipPct: number;
    outstandingBonds: number;
    outstandingBondDebt: number;
    parentLiquidCapital: number;
    parentLiquidCurrencyCode: string;
    /** A group merger or sector transfer is in flight for this company or its parent. */
    mergeBlockedByPendingGroupTransition?: boolean;
  } | null;
  /** Subsidiary corporations (feature-gated). This corp is a formalized subsidiary. */
  isFormalizedSubsidiary?: boolean;
  /** Viewer is CEO of the corp controlling >50% of this target and may formalize it. */
  canFormalizeAsSubsidiary?: boolean;
  /** Viewer is CEO of the corp controlling this formalized subsidiary (may appoint CEO, inject capital, set floor, release). */
  canManageAsParent?: boolean;
  /** Viewer is the controlling parent's CEO of this AI-run subsidiary: may retool and set the logo. */
  canDirectAsParent?: boolean;
  showBankTab?: boolean;
  showCorporateOfficers?: boolean;
  officers?: CorporateOfficerSummary[];
  /** Viewer is CEO of this (parent-eligible) corp and may spin off a sector into a new subsidiary. */
  canSpinOff?: boolean;
  /** Parent tech the new subsidiary may inherit on a spin-off, for the CEO only. */
  transferableTech?: {
    id: string;
    name: string;
    decadeId: string;
    decadeLabel: string;
    lane: "generic" | "sector";
    sectorType?: string;
    minimumAnchor: number;
  }[];
  /**
   * Group strength transfer: present only for the CEO of a group leader
   * when strength upkeep is group-paid by the leader. Each turn this corp
   * hands formalized subsidiaries part of its gained strength.
   * Not included in budget projections.
   */
  groupStrengthTransfer?: { subsidiaryCount: number } | null;
  /** Turns left before this corporation may spin off again; 0 when ready. */
  spinOffCooldownTurnsRemaining?: number;
  /** Active parent-set dividend floor (percent), honored while the setter still controls >50%. */
  parentDividendFloorPct?: number;
  /**
   * Parent-set automatic funding rule, applied once per turn while the
   * setter still controls >50%. Serialized for the client: ids and dates
   * arrive as strings.
   */
  parentAutoFund?: {
    setByCorpId?: string;
    enabled: boolean;
    mode: "fixed" | "profitShare";
    fixedAmount?: number;
    profitSharePct?: number;
    keepOutOfDebt?: boolean;
    lastApplied?: {
      turn: number;
      amountParent: number;
      amountSubsidiary: number;
      at: string;
    };
  };
}

export interface MyShareOrder {
  holdingTerms?: ShareHoldingTerms;
  holdingTurn?: number;
  _id: string;
  type: "buy" | "sell";
  shares: number;
  sharesRemaining: number;
  pricePerShare: number;
  escrowAmount: number;
  status: "open" | "filled" | "cancelled";
  createdAt: string;
}

interface OrderbookLevel {
  price: number;
  shares: number;
  orderCount: number;
}

export interface Orderbook {
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
}

export interface MarketOrder {
  _id: string;
  type: "buy" | "sell";
  sharesRemaining: number;
  pricePerShare: number;
  characterName: string;
  characterSequentialId?: number;
  isMine: boolean;
  isFundOrder: boolean;
  createdAt: string;
}

export interface CorpHistoryPoint {
  turn: number;
  sharePrice: number;
  marketCap: number;
  /** Live market-cap quote currency; null means anchor, absent means snapshot basis. */
  marketCapCurrencyCode?: CurrencyCode | null;
  /**
   * Live share-price quote currency, same convention as
   * `marketCapCurrencyCode`. Only the newest point carries it, because that is
   * the one the history routes restate from the live quote.
   */
  sharePriceCurrencyCode?: CurrencyCode | null;
  liquidCapital: number;
  revenue: number;
  totalCosts: number;
  income: number;
  /** Pre-tax income minus overhead. Optional — older snapshots lack it. */
  incomePreDividends?: number;
  /** Dividends distributed this turn. Optional — older snapshots lack it. */
  dividendPaidPerTurn?: number;
  /** Shares outstanding at the snapshot, the divisor for a per-share figure. */
  totalShares?: number;
  /** Federal + state combined tax paid this turn (₳/turn). */
  corporateTaxPaid?: number;
  /** Federal corporate tax paid this turn, summed across countries (₳/turn). */
  federalTaxPaid?: number;
  /** State/regional corporate tax paid this turn, summed across states (₳/turn). */
  stateTaxPaid?: number;
  /** Coupon income earned from held bonds this turn. */
  dividendIncomeReceived?: number;
  perTurnBondCouponIncome?: number;
  bondCouponFxFees?: number;
  settledBondCouponIncome?: number;
  settledBondInterestPaid?: number;
  settledBankLoanInterestPaid?: number;
  /** Gross bond coupon expense on issued bonds this turn (before natcorp subsidy). */
  perTurnBondInterestExpense?: number;
  /** Interest drag from issued bonds this turn. */
  perTurnBondDragOnNetIncome?: number;
  /** Per-country federal tax breakdown. Only populated for multinationals. */
  taxPaidByCountry?: Record<string, number>;
  /** Per-state/region state tax breakdown. Only populated for multi-state corps. */
  taxPaidByState?: Record<string, number>;
  /** Domestic/foreign split of taxPaidByCountry — federal tax from corps HQ'd in the sector's country. */
  taxPaidByCountryDomestic?: Record<string, number>;
  /** Federal tax from corps HQ'd elsewhere (foreign-to-sector). */
  taxPaidByCountryForeign?: Record<string, number>;
  /** State tax from corps HQ'd in the same country as the sector. */
  taxPaidByStateDomestic?: Record<string, number>;
  /** State tax from corps HQ'd outside the sector's country. */
  taxPaidByStateForeign?: Record<string, number>;
  marketingStrength: number;
  logisticsStrength?: number;
  /** Brand loyalty (0–100). Optional — only present when the feature is enabled. */
  brandLoyalty?: number;
  /** Average product quality (0–100). Optional — only present when the feature is enabled. */
  averageQuality?: number;
  /** Physical output units per commodity this turn. Optional — post-0.4.1 snapshots. */
  commodityOutput?: Record<string, number>;
  dividendRate: number;
  creditComposite?: number;
  creditRating?: string;
  marginDiagnostic?: {
    effectiveMargin: number;
    commodityInputMod: number;
    commoditySurplusMod: number;
    exportPremiumMod?: number;
    macroMod: number;
    stateMetricsMod: number;
    legacyStateMetricsMod?: number;
    growthCostRatio: number;
    sectorCount: number;
  };
  /** Snapshot's money-field currency (Task 10, v0.2.6). Missing = legacy ₳. */
  currencyCode?: string;
  /**
   * The `currencyCode` FX rate (local per 1 ₳) in effect at write time. Charts
   * MUST use this, not the live rate, to convert this row's money fields back to
   * ₳, or every historical point drifts by however much FX has moved since that
   * turn. Missing = legacy row; readers fall back to the live rate.
   */
  fxRateAtWrite?: number;
}

export interface CEO {
  characterId?: string;
  name: string;
  avatarUrl?: string;
  sequentialId?: number;
  isImperial?: boolean;
  /** NPP (autonomous politician) CEO — profile lives at /politicians/npp/[id]. */
  isNpp?: boolean;
  /** Canonical profile route for this CEO (character / imperial / NPP). */
  profilePath?: string;
  borderKey?: string | null;
  tintColor?: string | null;
}

import type { SovereignCouponIssuerArrears } from "@/lib/banking/sovereignCouponIssuerArrears";

export interface Financials {
  /** Open sovereign coupon claims still unpaid to this corporation, per issuer country. */
  sovereignCouponArrears?: SovereignCouponIssuerArrears[];
  /** CEO-only cash balances, not daily income figures. */
  arrears?: { turn: number; paidLastTurn: number; remaining: number };
  /** Last recorded turn tied to the change in cash, per turn in local currency. Dropped for viewers who only see estimates. */
  lastTurnReconciliation?: LastTurnReconciliation | null;
  totalRevenue: number;
  /** Sector maintenance, shown NET of labour when the labour system is on. */
  maintenanceCosts: number;
  /** Labour/wage cost across sectors, carved out of maintenance (0 when wages are disabled). */
  laborCosts: number;
  /** Recorded inbound shipping bill, daily, in the corporation currency. */
  freightCosts?: number;
  /** Recorded haul revenue, already included in totalRevenue. */
  freightIncome?: number;
  /** Intra-group supply rebates returned to group buyers, already netted from totalRevenue (daily local). */
  groupSupplyRebatePaid?: number;
  /** Intra-group supply rebates refunded from group sellers, already netted from maintenanceCosts (daily local). */
  groupSupplyRebateReceived?: number;
  /** Stores: what they paid producers for the goods inside totalRevenue, daily, corporation currency. */
  storeGoodsCost?: number;
  growthCosts: number;
  marketingCosts: number;
  logisticsCosts: number;
  rdCosts: number;
  ceoSalaryCost: number;
  /** Bargained employer pension contribution under active collective agreements. */
  pensionContributionCost: number;
  /** Extra charged on top because a covered scheme is in deficit. */
  pensionTopUpCost: number;
  /** How many covered schemes are asking for that top-up. */
  pensionSchemesInDeficit: number;
  operatingCosts: number;
  operatingIncome: number;
  /** Federal corporate tax this turn (aggregated across sectors at each sector's country rate). */
  federalTax: number;
  /** State/regional corporate tax this turn (aggregated across sectors at each sector's state rate). */
  stateTax: number;
  /** Part of federal + state tax that is owner tax on pass-through profit. */
  /** Banked tax losses offsetting up to 80% of future taxable profit. */
  taxLossCarryforward?: number;
  passThroughOwnerTax?: number;
  /** Part of federal tax charged at the home rate on bond coupon income. */
  bondCouponFederalTax?: number;
  /** Federal tax broken down by sector country (for tooltip display). */
  federalTaxByCountry: Record<string, number>;
  /** Revenue and the costs of each country's own sectors, largest revenue first. */
  byCountry?: CountryStatement[];
  bondInterestCost: number;
  bankLoanInterestCost?: number;
  bankLoanPrincipalCost?: number;
  bondCouponIncome: number;
  /**
   * Dividend income (daily display units, local ccy) received last turn
   * from holding other corps' shares, net of FX spread and the 50%
   * dividend-received-deduction tax. Already included in `income`.
   */
  dividendIncomeReceived: number;
  /** Government contribution that offsets bond interest for natcorps (state-owned corps) */
  governmentBondSubsidy: number;
  /** Forecast IMF interest expense, excluding principal (daily display units) */
  imfFacilityInterestPaidDaily: number;
  /** Forecast IMF interest income, excluding principal (daily display units) */
  imfFacilityInterestReceivedDaily: number;
  /**
   * Last-turn supply-agreement CFD net cash, in daily display units (local).
   * Not inside `income` / `realizedIncome` (those are P&L): this is the cash
   * bridge when income is green and liquid capital is flat.
   */
  supplyAgreementSettlementDaily?: number;
  /** Last-turn unpaid solvency remainder on those contracts, in anchor. */
  supplyAgreementUnpaidAnchor?: number;
  totalCosts: number;
  /**
   * PROJECTED per-turn net income (daily display units, local currency),
   * re-derived from live sector state. An estimate — it can diverge from what
   * the turn engine actually booked (embargo/tariff/clearing haircuts it can't
   * fully replicate). Prefer `realizedIncome` for the headline when present.
   */
  income: number;
  /** Realized net income from the ring-fenced bank subsidiary, in daily display units. */
  bankingIncome?: number;
  /** Turn represented by bankingIncome. */
  bankingIncomeTurn?: number;
  /** Parent operating income plus the bank subsidiary's realized income. */
  economicIncomeIncludingBank?: number;
  /**
   * REALIZED per-turn net income the turn engine actually booked last turn
   * (daily display units, local currency = corporationHistory.income × turns/day).
   * Absent for brand-new corps with no history. Ground truth: a corp draining
   * cash shows negative here even if `income` looks positive.
   */
  realizedIncome?: number;
  realizedRevenueBase?: number;
  /** Settled bond coupon cash booked last turn (daily display units, local currency). */
  realizedBondCouponIncome?: number;
  /** Accrued bond coupon income owed last turn before issuer cash limits (daily display units). */
  realizedBondCouponExpected?: number;
  historicalIncomeUnavailable?: boolean;
  historicalBondFeesUnavailable?: boolean;
  /** Turn the realized figure was booked on (for the "actual, last turn" chip). */
  realizedIncomeTurn?: number;
  /**
   * Dividends the engine actually paid out of last turn's income (daily display
   * units, local currency). `realizedIncome` is ALREADY net of this. Present
   * only alongside `realizedIncome`. Use it to rebuild the pre-dividend
   * headline; never subtract `dividendDistribution` from `realizedIncome`.
   */
  realizedDividendPaid?: number;
  /** CEO-set dividend rate (raw). Use effectiveDividendRate for what's actually paid out. */
  dividendRate: number;
  /** max(corp.dividendRate clamped, legalStructure.minimumDividendRate × 100). 0 when income ≤ 0. */
  effectiveDividendRate: number;
  /** Payout rate that applies once income is positive. Differs from effectiveDividendRate when the forecast is a loss. */
  dividendPolicyRate?: number;
  /** Daily dividend payout in local currency, capped by income. */
  dividendDistribution: number;
  /** Per-share slice of the same pool, in local currency per day. */
  dividendPerShare?: {
    denominator: number;
    indicativePerDay: number;
    lastTurnPerDay: number;
  };
  /** Daily dominance regulatory burden in local currency. Already included in operatingCosts. */
  regulatoryBurden: number;
  /**
   * Annualized growth. Under plants this is MEASURED realized revenue
   * growth over a trailing window; below plants or with too little
   * history it is the legacy average of sectors' `currentGrowthRate`.
   * Check `growthRateIsRealized` before labelling it.
   */
  currentGrowthRate: number;
  /** True when `currentGrowthRate` is measured realized revenue, not the legacy field. */
  growthRateIsRealized?: boolean;
  subsidyBenefit: number;
  /** Government subsidy paid to the company on funded sectors. Not sales revenue. */
  subsidyReceived?: number;
  /** Share of the monopoly charge paid to the company as a smaller rival. Not sales revenue. */
  rivalPayout?: number;
  /** Named revenue effects that applied on funded sectors, already inside gross revenue. */
  revenueEffects?: { key: string; label: string; amount: number }[];
  /** State dominance cost on funded sectors, already inside sector maintenance. */
  dominanceCost?: number;
}

/** Global / national / regional S&D weighting for commodity margin (percent of blend, sums to ~100). */
export interface CommoditySupplyDemandBlendPct {
  global: number;
  national: number;
  local: number;
}

export interface SectorDetail {
  methodLocks?: Record<
    string,
    { reason: "era" | "sunset" | "tech" } | { reason: "diffusion"; opensYear: number }
  >;
  crisisEffects?: SectorCrisisEffects;
  _id: string;
  /** Funded-market transition package while its window is open for this sector. */
  cutoverTransition?: {
    /** Why the sector gets relief: over-built at the switch, or losing / selling nothing since. */
    reason: "overBuilt" | "losing" | "zeroSales";
    mothballed: boolean;
    turnsLeft: number;
    freeConversion: boolean;
    converted: boolean;
  } | null;
  /** Capacity retired for selling nothing, and the grant paid for it (anchor units). */
  lastDecommission?: { turn: number; retiredBookAnchor: number; grantAnchor: number } | null;
  stateId: string;
  /** Country where this sector operates */
  countryId?: string;
  stateName: string;
  sectorType: string;
  sectorLabel: string;
  displayName?: string | null;
  targetGrowthRate: number;
  currentGrowthRate: number;
  currentGrowthCost: number;
  revenue: number;
  /** Realized revenue: exact persisted figure when available, otherwise a blended-ratio estimate. Use this, not `revenue` (nameplate), for any player-facing "how much this sector makes" figure so it matches the corp-level total's basis. */
  financialRevenue: number;
  /** Exact realized revenue when persisted; null pre-reprocessing. */
  realizedRevenue: number | null;
  /** Suspended by a total embargo the operating country has against this corp's
   *  nation: earns no revenue until the embargo is lifted. Surfaced in the UI. */
  embargoSuspended?: boolean;
  profitMargin: number;
  effectiveProfitMargin: number;
  /** True when `effectiveProfitMargin` is the modifier-stack estimate, not a margin from realized revenue. */
  effectiveMarginModelled?: boolean;
  /** How `effectiveProfitMargin` was produced. "physical": the engine's
   *  physically-derived margin, explained by `physicalCosts`; "additive":
   *  the legacy modifier-stack recompute (below plants / legacy sectors). */
  marginBasis?: "physical" | "additive";
  /** Physical cost legs as percentage points of realized revenue, present only
   *  when marginBasis is "physical". `otherPp` is the exact remainder (upkeep,
   *  other opex, financial legs, residual), so
   *  100 − inputsPp − laborPp − otherPp === effectiveProfitMargin. */
  physicalCosts?: {
    inputsPp: number;
    laborPp: number | null;
    otherPp: number;
    /**
     * The policy/tech modifier stack as percentage points of realized revenue,
     * SIGNED (positive = credit). Its own line rather than part of `otherPp`
     * so this drilldown names the same stack the sector money chain does.
     * 0 or absent on the fallback path, where the credit cannot be separated
     * from the residual.
     */
    policyPp?: number;
  } | null;
  /** Plants tier: realized profit over the full cost bill, percent. The honest
   *  counterpart to `effectiveProfitMargin`, which divides by sold revenue only
   *  and overstates a low-fill sector. Null below plants and when redacted. */
  fillAdjustedMarginPct?: number | null;
  /** This sector's market share (%) inside its (state, sectorType) bucket. Used
   *  to surface the dominance margin penalty / regulatory burden in the UI. */
  marketSharePercent: number;
  commoditySupplyDemandBlendPct?: CommoditySupplyDemandBlendPct;
  unemploymentModifier: number;
  gridReliabilityModifier: number;
  corruptionModifier: number;
  workforceSkillModifier: number | null;
  crimeRateModifier: number | null;
  broadbandModifier: number | null;
  roadConditionModifier: number | null;
  carbonEmissionsModifier: number | null;
  costOfLivingModifier: number | null;
  commodityModifier: number;
  homeLocationModifier: number;
  stateSectorSpecializationModifier: number;
  inflationModifier: number;
  debtToGdpModifier: number;
  deficitToGdpModifier: number;
  foreignTariffModifier: number;
  domesticTariffMalus: number;
  /** Margin bonus from unlocked tech-tree nodes (pp). Null when zero or tech trees disabled. */
  /** State enterprise efficiency (pp, <= 0). 0 for private corps. */
  soeEfficiencyModifier?: number;
  /** Expropriation-risk drag from low investor confidence (pp). 0 for state enterprises. */
  expropriationRiskModifier?: number;
  /** Fit with the host country's economic model (pp, signed). */
  economicModelAlignmentModifier?: number;
  stateMetricsModifier?: number;
  legacyStateMetricsModifier?: number;
  /** Named regional conditions (Economic Boom, Recession, …) stacked margin swing. */
  regionalConditionsModifier?: number;
  /** Itemized regional condition margin contributions for drill-down display. */
  regionalConditionModifiers?: { label: string; marginEffect: number }[];
  profit: number;
  workers: number;
  /** Federal corporate tax this sector owes this turn (computed live from current rates). */
  federalTaxPaid?: number;
  /** State/regional corporate tax this sector owes this turn (computed live from current rates). */
  stateTaxPaid?: number;
  /** Federal rate applied to this sector's country (%). */
  federalTaxRate?: number;
  /** State/regional rate applied to this sector's state (%). */
  stateTaxRate?: number;
  /** Active operating strategy ID */
  strategyId?: string;
  /** Extraction resource capacities for this sector's state. Undefined = no capacity doc. */
  stateResources?: Partial<Record<string, number>> | null;
  /** Strategy being transitioned from (null when not transitioning) */
  transitionFromStrategyId?: string | null;
  /** Turn when transition started */
  transitionStartTurn?: number | null;
  /** Turn when cooldown expires */
  transitionCooldownUntilTurn?: number | null;
  /** True when transition is reversing back to original strategy */
  isReversing?: boolean;
  /** CEO-set production policy target (-25 to +25) */
  productionPolicy?: number;
  /** Currently active production level (-25 to +25) */
  productionPolicyLevel?: number;
  /**
   * CEO-only: price target against the market (-0.5 to 1, 0 = market price).
   * Absent for every other viewer.
   */
  pricingPosture?: number;
  /** CEO-only: wage-level multiplier (1 = baseline). Absent for other viewers. */
  wageLevel?: number;
  /** CEO-only: whether this consumer-good producer auto-sells into the retail wholesale pool. */
  sellToRetailPool?: boolean;
  /** Active for-sale listing — null when not on the secondary market */
  forSale?: {
    foreclosed?: boolean;
    pledged?: boolean;
    listedAt: string;
    /** Asking price in ₳ */
    priceAnchor: number;
    /** NPV in ₳ at the time of listing */
    npvAnchor: number;
  } | null;

  /* ── Plants tier (marketSystemMode >= "plants") ──────────────────────────
   * All null outside plants. Units are OUTPUT UNITS on the DAILY clock — the
   * same basis `revenue` uses, so capacity and revenue never need rescaling
   * against each other. */

  /** Nameplate productive capacity, units/day. */
  capacityUnits?: number | null;
  /** Persisted whole facilities owned by this sector. */
  plantCount?: number | null;
  /** Units produced last turn. */
  producedUnits?: number | null;
  /** Exact news-media advertising ledger supply, after the full commodity factor chain. */
  mediaAdvertisingCampaignUnits?: number | null;
  /** Authoritative factor applied to news-media advertising output. */
  mediaAdvertisingCampaignFactor?: number | null;
  /** Units sold last turn. */
  soldUnits?: number | null;
  /**
   * Exact fill rate (sold ÷ produced) in [0,1]. Null when the sector produced
   * nothing, AND null for a viewer without insider access — rivals get
   * `fillRateBand` only, because a precise fill rate is attack-targeting intel.
   */
  fillRate?: number | null;
  /** Coarse fill band. Present for everyone who can see the sector at all. */
  fillRateBand?: FillRateBand | null;
  /**
   * Share of output (0-1) handed to the company's own other sites last turn.
   * No sale and no revenue, so Sold reads low while the plant is fully used.
   * Insider-only; null when none.
   */
  ownSiteShare?: number | null;
  /** TEU the company's own trucks hauled out of this state last turn (logistics rows). Insider-only. */
  ownTruckHaulTeu?: number | null;
  /**
   * Profit with income and charges between the company's own sites counted
   * (priced internal transfers). Display only; null when there are none.
   */
  managementProfit?: number | null;
  /** Site accounts in the corporation currency per financial day. */
  siteStatement?: SiteStatement | null;
  /**
   * Free internal transfers: what this site sent to the company's own sites,
   * at its own asking price, per day. A memo, never booked. Insider-only.
   */
  ownSiteMemoValue?: number | null;
  /**
   * Profit plus goods handed free to the company's other sites, less goods taken
   * from them, per day. CEO only; null when nothing moved between sites.
   */
  companyWorth?: number | null;
  /**
   * Share of offered output (0-1) no freight network could place. The part of
   * the fill shortfall that is a DELIVERY failure rather than a demand
   * failure, which is the opposite instruction to the player. Insider-only,
   * like `fillRate`: null when redacted, fogged, or below plants.
   */
  deliveryLimitedFraction?: number | null;
  /** Cargo class of the output leg behind the delivery limit. */
  deliveryLimitedFreightClass?: "bulk" | "special" | "grid" | null;
  /** Cold-stowed: produces nothing, pays reduced upkeep. */
  mothballed?: boolean;
  /** Outstanding capacity builds; null when nothing is on order. */
  buildQueueSummary?: BuildQueueSummary | null;
  /** Capacity paid for but not yet productive, ₳. */
  constructionInProgressAnchor?: number | null;
  /** Paid for builds ordered on the latest recorded turn, ₳. */
  constructionOrderedAnchor?: number | null;
}

export interface HeldBondSummary {
  bondId: string;
  issuerName: string;
  units: number;
  couponRate: number;
  marketPrice: number;
  turnsRemaining: number;
  currentValue: number;
  dailyIncome: number;
}

export interface BalanceSheet {
  assets: {
    cashOnHand: number;
    operatingReserveBalance?: number;
    sectorNPVs: Array<{
      sectorId: string;
      stateId: string;
      stateName: string;
      sectorType: string;
      dailyProfit: number;
      effectiveProfitMargin: number;
      /** Net margin over the full cost bill (plants); null below plants. */
      fillAdjustedMarginPct: number | null;
      npv: number;
    }>;
    totalSectorNPV: number;
    /** Current book equity of the active ring-fenced bank subsidiary. */
    bankEquity?: number;
    /** 75%-recognized bank valuation used by the market valuation model. */
    bankValuation?: number;
    /** Going-concern NPV from realized bank income. */
    bankNPV?: number;
    /** Sector NPV plus bank NPV. */
    totalOperatingNPV?: number;
    /** Aggregated assets whose individual values are withheld from the public estimate. */
    otherAssetValue?: number;
    bondHoldingsValue: number;
    stockHoldingsValue: number;
    fundHoldingsValue?: number;
    heldFunds?: {
      fundId: string;
      slug?: string;
      name: string;
      units: number;
      valueAnchor: number;
    }[];
    /** Principal outstanding on IMF bailout loans this corporation is owed as lender (₳). */
    imfFacilityReceivablesValue: number;
    imfFacilityReceivables: Array<{
      borrowerCorporationId: string;
      borrowerName: string;
      sequentialId?: number;
      principalOutstanding: number;
    }>;
    totalPortfolioValue: number;
    heldBonds: HeldBondSummary[];
    /** Paid into plants that are not finished yet. */
    constructionInProgressValue?: number;
    techAssetValue: number;
    totalAssets: number;
  };
  liabilities: {
    dailyCosts: number;
    totalDebt: number;
    debtBreakdown?: Record<string, number>;
    dailyInterestCost: number;
    dailyBankLoanInterestCost?: number;
    dailyBankLoanPrincipalCost?: number;
    bondCount: number;
    bankLoanCount?: number;
  };
  equity: {
    totalEquity: number;
    bookValue: number;
    marketCapitalization: number;
  };
}

export interface CreditRatingData {
  rating: string;
  compositeScore?: number;
  components?: {
    debtToEquity: number;
    interestCoverage: number;
    profitability: number;
    liquidity: number;
  };
  effectiveCouponRate?: number;
  couponRatesByDuration?: Partial<Record<96 | 240 | 336, number>>;
  primeRate?: number;
  expectedInflation?: number;
  deflationCreditSpreadPct?: number;
}

export interface BondData {
  _id: string;
  faceValue: number;
  couponRate: number;
  maturityTurns: number;
  issuedAtTurn: number;
  maturityTurn: number;
  marketPrice: number;
  /**
   * Face value outstanding in the BOND's own currency, which is not necessarily
   * the issuer's current one (a relocation re-denominates the corp but leaves
   * its outstanding bonds alone). Prefer `totalIssuedAnchor` for anything that
   * sums across bonds or compares against a corp-level figure.
   */
  totalIssued: number;
  /** Currency `totalIssued` is denominated in; absent on pre-forex bonds. */
  currencyCode?: string;
  /** `totalIssued` normalized to ₳. Absent only on a response from an older deploy. */
  totalIssuedAnchor?: number;
  publicFloat: number;
  defaulted: boolean;
  matured: boolean;
  turnsRemaining: number;
  holders: number;
  /** Original default turn — preserved on cured bonds for the BondsTab badge. */
  defaultedAtTurn?: number | null;
  /** Set when a default was resolved via cash / refinance / parent-payoff. */
  defaultCure?: {
    cureMethod: "cash" | "refinance" | "parent_payoff";
    curedAtTurn: number;
  };
}

/** Inputs surfaced for the credit rating tab (same math as server-side score). */
interface CreditDiagnostics {
  totalEquity: number;
  annualIncome: number;
  annualCouponObligations: number;
  debtToEquityRatio: number | null;
  interestCoverageRatio: number | null;
}

/** Active IMF restructuring — tradable bonds are removed; debt lives in the facility. */
interface ImfFacilitySummary {
  principalOutstanding: number;
  annualRatePercent: number;
  amortizationTurnsRemaining: number;
  /** Share of per-turn operating income that can go to facility payments (display %). */
  incomeCapturePercent: number;
}

export interface CorporateBankLoan {
  id: string;
  bankCorporationId: string;
  bankName: string;
  bankSequentialId: number | null;
  currency: string;
  principal: number;
  outstanding: number;
  outstandingAnchor: number;
  unpaidInterest: number;
  ratePercent: number;
  originatedTurn: number;
  requestedTurn: number | null;
  termTurns: number;
  turnsRemaining: number;
  maturityTurn: number;
  perTurnInterest: number;
  perTurnPrincipal: number;
  perTurnPayment: number;
  status: "pending" | "current" | "arrears" | "defaulted" | "repaid" | "rejected";
  arrearsTurns: number;
  isConstruction: boolean;
}

export interface BondInfo {
  bonds: BondData[];
  /** Private-bank loans owed by this corporation (active, arrears, pending, defaulted). */
  sbaSize?: import("@/lib/mechanicalLaws/rules").SmallBusinessRank;
  sbaBlock?: string | null;
  sbaLine?: SbaQuote | null;
  bankLoans?: CorporateBankLoan[];
  /** Anchor breakdown of `totalDebt` across bonds, bank loans, payables, and IMF. */
  debtBreakdown?: {
    bonds: number;
    loans: number;
    arrears: number;
    imf: number;
  };
  /** Anchor breakdown of `exitEquity` (realizable asset liquidation cap). */
  exitEquityBreakdown?: {
    cashNetOfArrears: number;
    sectorAssets: number;
    heldBonds: number;
    total: number;
  };
  /** Present while an IMF bailout program is active for this corporation. */
  imfFacility: ImfFacilitySummary | null;
  creditRating: CreditRatingData;
  totalDebt: number;
  /** Per-issuance cap in ₳: 25% of annual revenue, floored at $100M */
  maxPerIssuance?: number;
  /**
   * Effective issuance ceiling in ₳: the smallest of the per-issuance cap,
   * the 2x going-concern equity headroom, and the 1x exit-equity headroom.
   * Authoritative, the POST enforces exactly this; render it rather than
   * re-deriving the rules here.
   */
  maxAllowedIssuance?: number;
  /** Effective minimum issuance in ₳: the flat minimum clamped to the corp's ceiling. */
  minIssuance?: number;
  /** False when the corp's headroom is below the dust floor and bonds are unavailable. */
  bondsAvailable?: boolean;
  /** What the corp could realize by selling up, in ₳ (#1198). */
  exitEquity?: number;
  /** Remaining debt-ceiling room in ₳, before the per-issuance cap (#1198). */
  debtHeadroom?: number;
  /** Anchor value of one bond unit (1,000 face in the corporation's own currency). */
  bondUnitFaceAnchor?: number;
  /** Which rule is currently binding on `maxAllowedIssuance` (#1198). */
  issuanceLimitedBy?: "perIssuance" | "leverage" | "exitEquity";
  /**
   * What the currency's bond market pool underwrites at issuance. The slider
   * ceiling is a legal borrowing limit, so an issue larger than
   * `fundableNowAnchor` funds only the difference now and places the rest over
   * later turns. Absent on older deploys, which funded every issue in full.
   */
  primaryMarket?: {
    hasPool: boolean;
    poolCurrency: string;
    /** Total cash currently held in the currency's bond market pool, in ₳ (`null` when no pool exists). */
    poolCashAnchor?: number | null;
    /** `null` when there is no pool for the currency: the whole issue funds at par. */
    fundableNowAnchor: number | null;
    /** Maximum share of pool liquidity cash a single corporate issue can take at issuance. */
    singleIssueShare?: number;
    /** Share of the requested face value the pool may place per turn once open. */
    unsoldPlacementSharePerTurn: number;
  };
  isCeo: boolean;
  /** True for the sitting CEO or the controlling parent's CEO on a managed AI subsidiary. */
  canManageDebt?: boolean;
  cooldownTurnsRemaining: number;
  currentTurn: number;
  creditDiagnostics?: CreditDiagnostics;
  bondDefaultCreditPenalty?: {
    active: boolean;
    untilTurn: number | null;
  };
}

export type CeoSubTabId = "ceo" | "ceo-policies" | "ceo-actions";

const CEO_TAB_IDS: ReadonlySet<string> = new Set<CeoSubTabId>([
  "ceo",
  "ceo-policies",
  "ceo-actions",
]);

export function isCeoTabId(tab: string | null | undefined): tab is CeoSubTabId {
  return typeof tab === "string" && CEO_TAB_IDS.has(tab);
}

export type CorpTabId =
  | "overview"
  | "financials"
  | "sectors"
  | "commodities"
  | "supply-chain"
  | "shares"
  | "credit"
  | "charts"
  | "snapshot"
  | "tech"
  | "contracts"
  | "defence"
  | "deals"
  | "structure"
  | CeoSubTabId
  | "board";

export interface PortfolioStockHolding {
  corporationId: string;
  corporationName: string;
  sequentialId?: number;
  logoUrl?: string;
  brandColor?: string;
  shares: number;
  avgCostPerShare: number | null;
  sharePrice: number;
  isPrivate?: boolean;
  totalValue: number;
  unrealizedPnl: number | null;
  unrealizedPnlPct: number | null;
  currencyCode?: CurrencyCode;
}

export interface PortfolioBondHolding {
  bondId: string;
  issuerName: string;
  issuerSequentialId?: number;
  issuerBrandColor?: string;
  corporationId: string | null; // bond issuer corp ID (for linking)
  holderCorpId: string; // the portfolio corp that holds this bond (for sell endpoint)
  units: number;
  couponRate: number;
  marketPrice: number;
  maturityLabel: string;
  turnsRemaining: number;
  avgCostPerUnit: number | null;
  totalValue: number;
  dailyIncomePerTurn: number;
  defaulted: boolean;
  currencyCode?: CurrencyCode;
  /** Synthetic row for IMF bailout loan receivable (not a tradable bond). */
  imfFacilityLoan?: boolean;
}

export interface VoteTally {
  characterId: string;
  name: string;
  sequentialId?: number;
  avatarUrl?: string;
  votes: number;
}

/** Metadata attached to a public-corp response when financial fog of war is active. */
export interface FinancialFogMeta {
  isFinancialFogOfWar: true;
  /** Turn of the last quarterly snapshot used as the basis (null if no history yet). */
  fogSourceTurn: number | null;
  /**
   * Widest deviation the estimates can carry, as a fraction (0.1 = ±10%).
   * C3: the per-corp multiplier is never sent — publishing it made every
   * fogged figure exactly invertible.
   */
  maxDeviation: number;
  /** Key figures from the last quarterly snapshot — shown as "Last Reported" in the UI. */
  lastQuarterly: {
    revenue: number | null;
    income: number | null;
    totalCosts: number | null;
    liquidCapital: number | null;
    marketingStrength: number | null;
    logisticsStrength: number | null;
    turn: number | null;
    currencyCode: string | null;
  };
}
