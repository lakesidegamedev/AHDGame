/** Group identity, strategy and voluntary receiving preferences belong to the current world. */
export type GroupSupplyPolicy = "independent" | "members";
export type GroupObjective =
  "balanced" | "profit" | "capacity" | "expansion" | "regional" | "stability" | "supply";
export interface GroupManagement {
  name: string;
  logoUrl?: string;
  supplyPolicy: GroupSupplyPolicy;
  /** Rebate on consumed NPP group inputs; omitted means zero. */
  supplyDiscount?: number;
}
export interface GroupReceivingPreference {
  /** Changes when a recorded CEO tenure ends or a new one starts. */
  ceoTenureKey?: string;
  rootId: string;
  ceoId: string;
  userId: string;
  enabled: boolean;
  effectiveTurn: number;
  /** Previous preference remains effective until effectiveTurn. */
  previousEnabled: boolean;
}
export type MandateKpiKind = "margin" | "growth" | "dividends" | "stability";

export interface MandateKpiTarget {
  id: string;
  kind: MandateKpiKind;
  /** Target threshold: margin %, +plant levels for growth, dividend floor %, or max debt ratio %. */
  targetValue: number;
  /** Snapshot at goal creation (e.g. starting plant count for growth). */
  baselineValue: number;
  startTurn: number;
  endTurn: number;
  /** Optional one-time incentive bonus share of trailing profit (0 to 5%) when on Incentive tier. */
  bonusSharePct?: number;
}

export interface MandateKpiOutcome {
  id: string;
  kind: MandateKpiKind;
  status: "met" | "missed";
  targetValue: number;
  actualValue: number;
  evaluatedTurn: number;
  bonusPaidLocal?: number;
}

export interface GroupDirection {
  ceoTenureKey?: string;
  revision: string;
  rootId: string;
  objective: GroupObjective;
  regions: string[];
  allowInvestment: boolean;
  /** Optional opt-in mandate; absent preserves unrestricted industry selection. */
  primaryIndustryOnly?: boolean;
  /** Optional measurable KPI target evaluated automatically at endTurn. */
  kpi?: MandateKpiTarget;
  setTurn: number;
  response: "pending" | "acknowledged" | "declined";
  /** Binds player responses to the operator who received the suggestion. */
  ceoId: string;
}

/** Labelled per-turn input channels that always sum to totalInputUnits. */
export interface GroupFundedSupplyChannels {
  ownTransferUnits: number;
  groupPriorityUnits: number;
  groupOpenMarketUnits: number;
  externalMarketUnits: number;
  totalInputUnits: number;
  groupPriorityValueAnchor: number;
  /** Settled intra-group rebate on group_priority deliveries (0..groupPriorityValueAnchor). */
  groupPriorityRebateAnchor?: number;
  /** Reconciled net payment: groupPriorityValueAnchor - groupPriorityRebateAnchor (0 when free). */
  groupPriorityNetValueAnchor?: number;
}

export interface GroupFundedSupplyMemberSummary extends GroupFundedSupplyChannels {
  memberId: string;
  groupSuppliedUnits: number;
  groupSuppliedValueAnchor: number;
}

export interface GroupFundedSupplyFlow {
  supplierId: string;
  buyerId: string;
  commodity: string;
  units: number;
  valueAnchor: number;
  rebateAnchor?: number;
  netValueAnchor?: number;
  discountApplied?: number;
  channel: "group_priority" | "open_market";
}

export type GroupFundedSupplyBlockReason =
  | "policy_independent"
  | "buyer_opted_out"
  | "different_book_or_route"
  | "trade_blocked"
  | "seller_player_managed";

export interface GroupFundedSupplyBlockedLane {
  supplierId: string;
  buyerId: string;
  commodity: string;
  reason: GroupFundedSupplyBlockReason;
}

export interface GroupFundedSupplySummary {
  rootId: string;
  turn: number;
  unit: "per_turn";
  policy: GroupSupplyPolicy;
  /** Configured Group Chain discount rate applied on this turn (0..1, where 1 is free transfer). */
  discountRate?: number;
  totals: GroupFundedSupplyChannels;
  byMember: GroupFundedSupplyMemberSummary[];
  flows: GroupFundedSupplyFlow[];
  flowCount: number;
  blockedLanes: GroupFundedSupplyBlockedLane[];
}
