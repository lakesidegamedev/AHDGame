/** Government tenders invite corporate bids; a winning bid becomes an existing defence or extraction contract. */
import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";

export type ContractType = "defence" | "extraction";
export type TenderTab = "active" | "closed" | "awarded" | "contractors" | "canceled";
export type TenderTerms =
  | {
      type: "defence";
      component: UnitDomain;
      lots: number;
      grade: number;
      maximumPricePerLot: number;
    }
  | {
      type: "extraction";
      stateId: string;
      resource: ExtractableResource;
      share: number;
      termTurns: number;
      royaltyRatePerTurn: number;
      minimumSigningFeeAnchor: number;
    };
export interface ContractBid {
  corporationId: string;
  corporationName: string;
  userId: string;
  sectorId?: string;
  amount: number;
  submittedTurn: number;
  revision: number;
  withdrawn: boolean;
  system?: boolean;
}
export interface GovernmentTender {
  _id: string;
  countryId: CountryId;
  title: string;
  description: string;
  terms: TenderTerms;
  issuerLevel: "national" | "state";
  issuerPositionId?: string;
  publishedBy: string;
  publishedTurn: number;
  closesTurn: number;
  awardDeadlineTurn: number;
  status: "publishing" | "open" | "awarding" | "awarded" | "canceled";
  bids: Record<string, ContractBid>;
  bidHistory?: ContractBid[];
  revision: number;
  contractId: string;
  allocationWindowId?: string;
  reservedAmount: number;
  reservationReleased?: boolean;
  winningCorporationId?: string;
  winningCorporationName?: string;
  awardReason?: string;
  awardedBy?: string;
  awardedTurn?: number;
  cancellationReason?: string;
  notificationSent?: boolean;
  awardLeaseKey?: string;
  awardLeaseRevision?: number;
  awardAttemptId?: string;
  awardLeaseUntil?: Date;
  preparedDefence?: import("@/lib/db/types/defenceContract").DefenceContract;
  preparedDefenseLine?: number;
  preparedStateOwned?: boolean;
  awardSelfDealing?: import("@/lib/db/types/defenceContract").DefenceContract["selfDealing"] | null;
  updatedAt: Date;
}
export interface TenderView extends Omit<
  GovernmentTender,
  | "bids"
  | "bidHistory"
  | "updatedAt"
  | "publishedBy"
  | "preparedDefence"
  | "preparedDefenseLine"
  | "preparedStateOwned"
  | "awardSelfDealing"
  | "awardLeaseRevision"
  | "awardLeaseKey"
  | "awardLeaseUntil"
  | "awardAttemptId"
> {
  currencyQuote?: import("./rules/presentation").ContractCurrencyQuote | null;
  capacityQuote?: import("./rules/presentation").ExtractionCapacityQuote | null;
  tab: TenderTab;
  bidCount: number;
  bids: Omit<ContractBid, "userId">[];
  bidHistory: Omit<ContractBid, "userId">[];
  canManage: boolean;
  selfDealing?: { ministerName?: string; favorabilityPenalty: number };
  awardWarnings?: Record<
    string,
    { basis: "owner" | "shareholding"; stakeShare: number; favorabilityPenalty: number }
  >;
}

/** One corporation's standing on the awarded board, ranked by signed contract value. */
export interface ContractorStanding {
  corporationId: string;
  name: string;
  /** Signed value of its awarded contracts, in the country's local currency. */
  value: number;
  orders: number;
}
/** A public disclosure of an award the minister made to a corporation they hold. */
export interface MinisterAwardView {
  tenderId: string;
  title: string;
  corporationId: string;
  corporationName: string;
  ministerName?: string;
  favorabilityPenalty: number;
  value: number;
}
/** Country-wide awarded-board figures. Independent of the page being viewed. */
export interface AwardedBoardSummary {
  contractors: ContractorStanding[];
  ministerAwards: MinisterAwardView[];
  /** Signed value per award, oldest first, for the trend chart. */
  awards: { turn: number; value: number; name: string }[];
  awardedCount: number;
}
