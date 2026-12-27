import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import {
  evaluateInvestmentSanctions,
  type InvestmentSanctionsVerdict,
} from "@/lib/trade/rules/investmentSanctions";

export interface CheckInvestmentSanctionsInput {
  originCountryId: CountryId | string;
  targetCountryId: CountryId | string;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
}

/**
 * Checks whether active bilateral sanctions or the 2027 Western->RU lockout
 * block foreign investment from `originCountryId` into `targetCountryId`.
 * Performs zero DB reads for domestic pairs and a single indexed read otherwise.
 */
export async function checkInvestmentSanctions(
  db: Db,
  input: CheckInvestmentSanctionsInput
): Promise<InvestmentSanctionsVerdict> {
  const origin = input.originCountryId.toUpperCase();
  const target = input.targetCountryId.toUpperCase();
  if (!origin || !target || origin === target) {
    return { blocked: false, reason: null, message: null };
  }

  const pairEmbargoes = await tradeEmbargoesCollection<TradeEmbargo>(db)
    .find(
      {
        commodity: "all",
        mode: "block",
        $or: [
          { sourceCountry: origin as CountryId, targetCountry: target as CountryId },
          { sourceCountry: target as CountryId, targetCountry: origin as CountryId },
        ],
      },
      {
        projection: {
          sourceCountry: 1,
          targetCountry: 1,
          commodity: 1,
          mode: 1,
          expiresTurn: 1,
        },
      }
    )
    .limit(4)
    .toArray();

  return evaluateInvestmentSanctions({
    originCountryId: origin,
    targetCountryId: target,
    currentTurn: input.currentTurn,
    currentYear: input.currentYear,
    preset: input.preset,
    pairEmbargoes,
  });
}
