import type { GroupLogoSponsor } from "./PoliticalGroupLogo";

interface PacContributionRow {
  kind: "character" | "corporation";
  id: string;
  name: string;
  avatarUrl?: string | null;
  borderKey?: string | null;
  tintColor?: string | null;
  amount: number;
  share: number;
  lastTurn: number;
}

export interface PacCorporationRow {
  corporationId: string;
  name: string;
  liquidCapital: number;
  countryId: string;
  targetForGroup: { mode: "fixed" | "percent"; amount: number; percent: number } | null;
  contributed: number;
  share: number;
}

export interface PacLedgerRow {
  id: string;
  turn: number;
  createdAt: string;
  type: string;
  direction: "credit" | "debit";
  amount: number;
  actorKind: string | null;
  actorId: string | null;
  actorName: string | null;
  targetKind: string | null;
  targetId: string | null;
  targetName: string | null;
  billId: string | null;
  citedBillId?: string | null;
  citedBillTitle?: string | null;
  electionId?: string | null;
  candidateId?: string | null;
  memo: string | null;
}

interface PacSwayOfferRow {
  offerId: string;
  billId: string;
  billTitle: string;
  billStatus: string | null;
  targetKind: "character" | "npp";
  targetId: string;
  targetName: string;
  direction: "for" | "against";
  mode: "conditional" | "upfront";
  amount: number;
  status: string;
  createdTurn: number;
  acceptedTurn: number | null;
  resolvedTurn: number | null;
  resolutionNote: string | null;
}

export interface PacGroupRules {
  enabled: boolean;
  localPerAnchor: number;
  actionBudgetCap: number;
  actionBudgetRegenPerTurn: number;
  minContribution: number;
  maxContribution: number;
  perCycleContributionCap?: number | null;
  allowPersonalPacContributions?: boolean;
  allowCampaignFundPacContributions?: boolean;
  allowCorporatePacContributions?: boolean;
  coolingOffTurns?: number | null;
  perRaceSpendCap: number;
  minSwayOffer: number;
  maxSwayOffer: number;
  swayActionCost: number;
  maxSwayOffersPerBill: number;
  scrutinyPerAdAction: number;
  scrutinyPerSwayOffer: number;
  scrutinyThreshold: number;
  scrutinyRestrictionTurns: number;
  scrutinyDecayPerTurn: number;
  corpTargetMax: number;
  corpTargetPercentCap: number;
  relationshipMinForOffer: number;
  headChangeThreshold: number;
  maxDisbursementPct: number;
}

export interface PacRecipientRow {
  key: string;
  kind: "character" | "npp" | "candidate";
  id: string | null;
  name: string;
  category: "ad_support" | "ad_oppose" | "lobbying" | "payout";
  amount: number;
  count: number;
  lastTurn: number;
  detail: string | null;
  billId: string | null;
}

export interface PacMoneySummary {
  totalRaised: number;
  totalSpent: number;
  adsSpent: number;
  lobbyingSpent: number;
  payoutsPaid: number;
  pendingOffersTotal: number;
}

export interface PacGroupDetail {
  group: {
    id: string;
    sourceKey?: string;
    logoUrl?: string | null;
    name: string;
    kind: string;
    policyArea: string;
    description: string | null;
    countryId: string;
    headCharacterId: string | null;
    headName: string | null;
    headAvatarUrl?: string | null;
    headBorderKey?: string | null;
    headTintColor?: string | null;
    headHref: string | null;
    sponsor: GroupLogoSponsor | null;
    treasury: number;
    actionBudget: number;
    disbursementPct: number;
    scrutiny: number;
    restricted: boolean;
    restrictedUntilTurn: number | null;
    unallocatedReceipts: number;
    raceSpend: Record<string, number>;
    alignedSectorTypes: string[];
    sponsored: boolean;
  };
  rules: PacGroupRules;
  currentTurn: number;
  viewer: {
    characterId: string;
    isMember: boolean;
    isHead: boolean;
    memberOfOtherGroup: { id: string; name: string } | null;
    headVotes: Record<string, string>;
    campaignBalance?: number;
    personalBalance?: number;
    remainingCycleCap?: number | null;
    /** Turn a recent officeholder may give again under the cooling-off law. */
    coolingOffEndsTurn?: number | null;
    contribution: { amount: number; share: number };
    corporations: PacCorporationRow[];
    /** The sponsoring party or union's cash, when this viewer may give it to the PAC. */
    sponsorTreasury?: number | null;
  } | null;
  swayOffers: PacSwayOfferRow[];
  moneySummary?: PacMoneySummary;
  recipients?: PacRecipientRow[];
  contributions: PacContributionRow[];
  members: Array<{
    characterId: string;
    name: string;
    avatarUrl?: string | null;
    borderKey?: string | null;
    tintColor?: string | null;
    joinedTurn: number;
  }>;
  ledger: PacLedgerRow[];
  headVotes: {
    currentHeadCharacterId: string | null;
    winnerCharacterId: string | null;
    totalVotingPower: number;
    candidates: Array<{
      candidateCharacterId: string;
      name: string;
      avatarUrl?: string | null;
      borderKey?: string | null;
      tintColor?: string | null;
      weight: number;
      share: number;
    }>;
  };
}

export interface PacBillOption {
  billId: string;
  title: string;
  status: string;
  category: string | null;
  currentChamber: string | null;
  votingEndsOnTurn: number | null;
}

export interface PacSwayTarget {
  kind: "character" | "npp";
  id: string;
  name: string;
  party: string | null;
  officeType: string;
  seatsHeld: number;
  hasVoted: boolean;
}

export interface PacAdCandidateOption {
  candidateId: string;
  candidateName: string;
  electionId: string;
  electionName: string;
  stateId: string;
  isPresidential: boolean;
  isNPP: boolean;
  spentInRace: number;
}

export interface PacAdStateOption {
  id: string;
  name: string;
}

export interface PacAdQuoteTarget {
  dimension: string;
  bucket: string;
  label: string;
  dimLabel: string;
  cost: number;
  maxCount: number;
  available: boolean;
}

export interface PacGroupCard {
  id: string;
  sourceKey?: string;
  logoUrl?: string | null;
  name: string;
  kind: string;
  policyArea: string;
  description: string | null;
  countryId: string;
  treasury: number;
  actionBudget: number;
  disbursementPct: number;
  scrutiny: number;
  restricted: boolean;
  restrictedUntilTurn: number | null;
  headCharacterId: string | null;
  headName: string | null;
  headAvatarUrl?: string | null;
  headBorderKey?: string | null;
  headTintColor?: string | null;
  headHref: string | null;
  sponsor: GroupLogoSponsor | null;
  memberCount: number;
  donorCount: number;
  votingPower: number;
  totalRaised?: number;
  totalSpent?: number;
  topDonor?: {
    kind: "character" | "corporation";
    id: string;
    name: string;
    amount: number;
  } | null;
  topRecipient?: {
    kind: "character" | "npp" | "candidate";
    id: string | null;
    name: string;
    category: "ad_support" | "ad_oppose" | "lobbying" | "payout";
    amount: number;
  } | null;
  isMember: boolean;
  isHead: boolean;
  sponsored: boolean;
  rulesEnabled: boolean;
}

export interface PacListResponse {
  countryId: string;
  viewerCharacterId: string | null;
  viewerGroupId: string | null;
  groups: PacGroupCard[];
  rules: {
    enabled: boolean;
    charterCost: number;
    charterActions: number;
    defaultActionBudget: number;
    actionBudgetCap: number;
    actionBudgetRegenPerTurn: number;
    scrutinyThreshold: number;
    minContribution: number;
    maxContribution: number;
    perRaceSpendCap: number;
    minSwayOffer: number;
    maxSwayOffer: number;
    maxSwayOffersPerBill: number;
  };
}
