import type { Db } from "mongodb";
import { campaignLocalRate } from "@/lib/campaigns/rules/currency";
import {
  loadCampaignCurrencyRates,
  loadCampaignPriceLevel,
  type CampaignCurrencyRates,
} from "@/lib/campaigns/campaignCurrency";
import { getGameStateCore } from "@/lib/gameState";

export interface PacPriceContext {
  rates: CampaignCurrencyRates;
  preset?: string;
  priceLevel: number;
}

export async function loadPacPriceContext(db: Db): Promise<PacPriceContext> {
  const [rates, priceLevel, state] = await Promise.all([
    loadCampaignCurrencyRates(db),
    loadCampaignPriceLevel(db),
    getGameStateCore(db),
  ]);
  return {
    rates,
    preset: state?.preset,
    priceLevel: Number.isFinite(priceLevel) && priceLevel > 0 ? priceLevel : 1,
  };
}

export function pacLocalPerAnchor(context: PacPriceContext, countryId: string): number {
  const rate = campaignLocalRate(countryId, context.rates, context.preset);
  const local = rate * context.priceLevel;
  return Number.isFinite(local) && local > 0 ? local : 1;
}
