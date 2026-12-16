export const MAX_SELECTED_SITES = 220;

export interface BulkSiteActionRow {
  id: string;
  name: string;
  region: string;
  status: "ready" | "blocked" | "applied" | "failed";
  detail?: string;
  refundLocal?: number;
  hasBuiltCapacity?: boolean;
  retoolCostAnchor?: number;
  retoolCostLocal?: number;
}

export interface BulkSiteActionReview {
  rows: BulkSiteActionRow[];
  confirmation?: string;
  bankImpact?: {
    ceilingBefore: number;
    ceilingAfter: number;
    lastFinancialSector: boolean;
    deposits: number;
  } | null;
}
