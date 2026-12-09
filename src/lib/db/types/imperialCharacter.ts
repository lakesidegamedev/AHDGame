import type { IncomeTier } from "@/lib/budget/rules/incomeTaxTiers";
import type { IncomeTaxBatchReceipt } from "./incomeTax";
import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { ProfileBorderKey } from "./patreon";

export interface ImperialCharacter {
  pendingStockTaxReceipts?: import("@/lib/budget/rules/capitalGainsTax").PendingStockTaxReceipt[];
  initialIncomeTier?: IncomeTier;
  incomeTier?: IncomeTier;
  incomeTaxStartTurn?: number;
  incomeTaxBatchReceipt?: IncomeTaxBatchReceipt | null;
  _id: ObjectId;
  userId: ObjectId;
  countryId: CountryId;
  name: string;
  gender: "male" | "female" | "nonbinary";
  homeState: string;
  sequentialId: number;

  // Royal Identity
  royalHouse: string;
  coatOfArmsUrl?: string;

  // Profile & Cosmetics
  avatarUrl?: string;
  profileHeaderImageUrl?: string;
  borderKey?: ProfileBorderKey;
  tintColor?: string;
  bio?: string;
  campaignSongUrl?: string;
  /** @deprecated Campaign songs no longer autoplay; legacy documents may still carry it. */
  campaignSongAutoplay?: boolean;

  // Personal Wealth
  cashOnHand?: number;
  currencyBalances?: {
    personal: Partial<Record<CurrencyCode, number>>;
  };
  autoConvertEnabled?: boolean;
  displayCurrencyPreference?: "local" | "home" | "internal" | CurrencyCode;

  // Metadata
  createdAt: Date;
  updatedAt: Date;
}
