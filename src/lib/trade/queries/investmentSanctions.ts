import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import {
  evaluateInvestmentSanctions,
  investmentSanctionsMessage,
  type InvestmentSanctionLane,
  type InvestmentSanctionVerdict,
  type InvestmentSanctionsReason,
  type LegacyInvestmentSanctionsVerdict,
} from "@/lib/trade/rules/investmentSanctions";

type SanctionLaneDoc = Pick<
  TradeEmbargo,
  "sourceCountry" | "targetCountry" | "commodity" | "direction" | "mode" | "expiresTurn"
>;

export interface ForeignInvestmentRestrictionInput {
  ownerCountryId: CountryId;
  hostCountryId: CountryId;
  currentTurn: number;
  preset?: string | null;
  year?: number | null;
}

/**
 * One indexed read of comprehensive block lanes for the country pair. Domestic
 * investment and pair-less queries short-circuit without touching the database.
 */
export async function checkForeignInvestmentSanctions(
  db: Db,
  input: ForeignInvestmentRestrictionInput
): Promise<InvestmentSanctionVerdict> {
  if (input.ownerCountryId === input.hostCountryId) return { allowed: true };

  const lanes = await tradeEmbargoesCollection<SanctionLaneDoc>(db)
    .find(
      {
        $and: [
          { commodity: "all", mode: "block" },
          {
            $or: [
              { sourceCountry: input.ownerCountryId, targetCountry: input.hostCountryId },
              { sourceCountry: input.hostCountryId, targetCountry: input.ownerCountryId },
            ],
          },
        ],
      },
      {
        projection: {
          sourceCountry: 1,
          targetCountry: 1,
          commodity: 1,
          direction: 1,
          mode: 1,
          expiresTurn: 1,
        },
      }
    )
    .toArray();

  const lanesTyped: InvestmentSanctionLane[] = lanes.map((lane) => ({
    sourceCountry: lane.sourceCountry,
    targetCountry: lane.targetCountry,
    commodity: lane.commodity,
    direction: lane.direction,
    mode: lane.mode,
    ...(lane.expiresTurn === undefined ? {} : { expiresTurn: lane.expiresTurn }),
  }));
  const sanctionsLifted = lanesTyped.some(
    (lane) =>
      typeof lane.expiresTurn === "number" &&
      lane.expiresTurn < input.currentTurn &&
      lane.commodity === "all"
  );

  return evaluateInvestmentSanctions({
    ownerCountryId: input.ownerCountryId,
    hostCountryId: input.hostCountryId,
    currentTurn: input.currentTurn,
    preset: input.preset,
    year: input.year,
    lanes: lanesTyped,
    sanctionsLifted,
  });
}

export interface CheckInvestmentSanctionsInput {
  originCountryId: CountryId | string;
  targetCountryId: CountryId | string;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
}

/** Backwards-compatible verdict wrapper for the legacy blocked/reason shape. */
export async function checkInvestmentSanctions(
  db: Db,
  input: CheckInvestmentSanctionsInput
): Promise<LegacyInvestmentSanctionsVerdict> {
  const origin = input.originCountryId.toUpperCase();
  const target = input.targetCountryId.toUpperCase();
  if (!origin || !target || origin === target) {
    return { blocked: false, reason: null, message: null };
  }
  const verdict = await checkForeignInvestmentSanctions(db, {
    ownerCountryId: origin as CountryId,
    hostCountryId: target as CountryId,
    currentTurn: input.currentTurn,
    preset: input.preset,
    year: input.currentYear,
  });
  if (verdict.allowed) return { blocked: false, reason: null, message: null };
  const reason: InvestmentSanctionsReason =
    verdict.reason === "russia_2027_lockout" ? "ru_2027_sanctions_lockout" : "bilateral_embargo";
  return {
    blocked: true,
    reason,
    message: investmentSanctionsMessage(origin, target, reason),
  };
}
