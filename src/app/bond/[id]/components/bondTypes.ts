import type { SovereignRiskDisclosure } from "@/lib/bonds/sovereignRiskDisclosure";
import type { CurrencyCode } from "@/lib/constants/currencies";

export interface BondOwnershipBalance {
  unidentifiedUnits: number;
  unitDiscrepancy: number;
  unidentifiedValue: number;
  publicFloatValue: number;
}

export interface BondDetail {
  _id: string;
  issuerType?: "corporation" | "sovereign";
  sovereignRisk?: SovereignRiskDisclosure | null;
  countryId?: string | null;
  /** Bond's currency (Task 18B, v0.2.6). Missing = legacy/pre-stamp bond. */
  currencyCode?: string | null;
  corporationId: string;
  corporationName: string;
  corporationSequentialId?: number;
  corporationLogoUrl?: string;
  corporationBrandColor?: string;
  faceValue: number;
  pricePerUnit: number;
  couponRate: number;
  maturityTurns: number;
  maturityLabel: string;
  issuedAtTurn: number;
  maturityTurn: number;
  turnsRemaining: number;
  turnsElapsed: number;
  marketPrice: number;
  totalIssued: number;
  totalUnits: number;
  publicFloat: number;
  heldUnits: number;
  publicFloatPercentage: number;
  ownership?: BondOwnershipBalance;
  /** Pool bid / ask per unit (LOCAL); absent on older responses. */
  bidPricePerUnit?: number;
  askPricePerUnit?: number;
  /** Units the market pool can buy right now at its bid. */
  marketDepthUnits?: number;
  /** Primary market: units the issuer asked for, and how many are still placing. */
  requestedUnits?: number | null;
  unsoldUnits?: number;
  primaryFillRatio?: number | null;
  defaulted: boolean;
  defaultedAtTurn: number | null;
  defaultCure?: {
    cureMethod: "cash" | "refinance" | "parent_payoff";
    curedAtTurn: number;
  } | null;
  matured: boolean;
  annualCouponPerUnit: number;
  perTurnCoupon: number;
  totalInterestPaid: number;
  currentTurn: number;
  yieldToMaturity: number;
}

export interface BondUserContext {
  isCeo: boolean;
  myCharacterId: string | null;
  myCashOnHand: number;
  myBondUnits: number;
  myCorporation: {
    id: string;
    name: string;
    liquidCapital: number;
    liquidCapitalLocal: number;
    liquidCurrencyCode?: CurrencyCode | null;
    bondUnits: number;
  } | null;
  /** Active investment or universal charter eligible to trade its prop book. */
  investmentBank: {
    id: string;
    name: string;
    liquidCapital: number;
    liquidCapitalLocal: number;
    liquidCurrencyCode?: CurrencyCode | null;
    bondUnits: number;
  } | null;
  currencyBalances?: { personal: Partial<Record<CurrencyCode, number>> } | null;
  homeCurrency?: CurrencyCode | null;
  autoConvertEnabled?: boolean;
}

export interface PricePoint {
  turn: number;
  marketPrice: number;
  totalInterestPaid: number;
}

export interface Holder {
  type: "character" | "corporation" | "fund" | "npp" | "central_bank";
  id: string;
  name: string;
  avatarUrl?: string;
  logoUrl?: string;
  sequentialId?: number;
  slug?: string;
  fundCountryId?: string | null;
  units: number;
  percentage: number;
  value: number;
}
