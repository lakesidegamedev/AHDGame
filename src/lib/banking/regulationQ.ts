import { clampWithUpperPriority as clamp } from "@/lib/numeric/rules";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { BankCharter } from "@/lib/db/types/bank";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import type { BankingLawDoc, RateCorridor } from "@/lib/banking/separationLaw";
import { applyLendingCapOffset } from "@/lib/banking/rules/standingFacilities";
import { getBankId } from "@/lib/centralBank/helpers";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { bankingLawsCollection } from "@/lib/db/repositories/bankingLaws";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

/**
 * Provisional Regulation Q corridor defaults - flagged for user review.
 * Offsets are percentage points relative to the central-bank prime rate.
 *
 * Historical worlds (era unit scale > 1) use a Reg-Q style deposit ceiling
 * strictly below prime; modern worlds allow a small deposit premium.
 */
export const HISTORICAL_DEPOSIT_CORRIDOR: RateCorridor = {
  minOffset: -4.0,
  maxOffset: -0.5,
};

/** Provisional - flagged for user review. */
export const HISTORICAL_LENDING_CORRIDOR: RateCorridor = {
  minOffset: 0.5,
  maxOffset: 6.0,
};

/** Provisional - flagged for user review. */
export const MODERN_DEPOSIT_CORRIDOR: RateCorridor = {
  minOffset: -4.0,
  maxOffset: 0.5,
};

/** Provisional - flagged for user review. */
export const MODERN_LENDING_CORRIDOR: RateCorridor = {
  minOffset: 0.25,
  maxOffset: 8.0,
};

export type RateCorridors = {
  deposit: RateCorridor;
  lending: RateCorridor;
};

function isHistoricalEra(eraUnitScale: number): boolean {
  return eraUnitScale > 1;
}

/**
 * Deposit-rate offset corridor for `countryId` (pp vs prime).
 * Per-country `bankingLaws.depositCorridor` override wins; else era default.
 */
export async function getDepositRateCorridor(db: Db, countryId: CountryId): Promise<RateCorridor> {
  const [cb, law] = await Promise.all([
    centralBanksCollection(db).findOne(
      { _id: getBankId(countryId) },
      { projection: { regQDepositCorridor: 1 } }
    ),
    bankingLawsCollection<BankingLawDoc>(db).findOne(
      { _id: countryId },
      { projection: { depositCorridor: 1 } }
    ),
  ]);
  if (cb?.regQDepositCorridor) {
    return cb.regQDepositCorridor;
  }
  if (law?.depositCorridor) {
    return law.depositCorridor;
  }
  const eraUnitScale = await loadWorldEraUnitScale(db);
  return isHistoricalEra(eraUnitScale) ? HISTORICAL_DEPOSIT_CORRIDOR : MODERN_DEPOSIT_CORRIDOR;
}

async function readCountryLawLevers(
  db: Db,
  countryId: CountryId
): Promise<Partial<LawLevers> | null> {
  const col = federalBudgetCollection(db);
  if (typeof col?.findOne !== "function") return null;
  const doc = await col.findOne(
    { _id: getNationalBudgetId(countryId) },
    { projection: { lawLevers: 1 } }
  );
  return doc?.lawLevers ?? null;
}

/**
 * Lending-rate offset corridor for `countryId` (pp vs prime).
 * Chair central-bank override wins, then `bankingLaws.lendingCorridor`, then era default,
 * with the upper bound shifted by `lawLevers.lendingCapOffsetPp`.
 */
export async function getLendingRateCorridor(
  db: Db,
  countryId: CountryId,
  levers?: Partial<LawLevers> | null
): Promise<RateCorridor> {
  const [cb, law, resolvedLevers] = await Promise.all([
    centralBanksCollection(db).findOne(
      { _id: getBankId(countryId) },
      { projection: { regQLendingCorridor: 1 } }
    ),
    bankingLawsCollection<BankingLawDoc>(db).findOne(
      { _id: countryId },
      { projection: { lendingCorridor: 1 } }
    ),
    levers !== undefined ? Promise.resolve(levers) : readCountryLawLevers(db, countryId),
  ]);
  const lendingCapOffsetPp = lawLever(resolvedLevers, "lendingCapOffsetPp");
  if (cb?.regQLendingCorridor) {
    return applyLendingCapOffset(cb.regQLendingCorridor, lendingCapOffsetPp);
  }
  if (law?.lendingCorridor) {
    return applyLendingCapOffset(law.lendingCorridor, lendingCapOffsetPp);
  }
  const eraUnitScale = await loadWorldEraUnitScale(db);
  const base = isHistoricalEra(eraUnitScale)
    ? HISTORICAL_LENDING_CORRIDOR
    : MODERN_LENDING_CORRIDOR;
  return applyLendingCapOffset(base, lendingCapOffsetPp);
}

/** Both corridors for a country (one era-scale read when both fall back). */
export async function getRateCorridors(
  db: Db,
  countryId: CountryId,
  levers?: Partial<LawLevers> | null
): Promise<RateCorridors> {
  const [cb, law, resolvedLevers] = await Promise.all([
    centralBanksCollection(db).findOne(
      { _id: getBankId(countryId) },
      { projection: { regQDepositCorridor: 1, regQLendingCorridor: 1 } }
    ),
    bankingLawsCollection<BankingLawDoc>(db).findOne(
      { _id: countryId },
      { projection: { depositCorridor: 1, lendingCorridor: 1 } }
    ),
    levers !== undefined ? Promise.resolve(levers) : readCountryLawLevers(db, countryId),
  ]);

  const lendingCapOffsetPp = lawLever(resolvedLevers, "lendingCapOffsetPp");
  const depositOverride = cb?.regQDepositCorridor ?? law?.depositCorridor;
  const lendingOverride = cb?.regQLendingCorridor ?? law?.lendingCorridor;

  if (depositOverride && lendingOverride) {
    return {
      deposit: depositOverride,
      lending: applyLendingCapOffset(lendingOverride, lendingCapOffsetPp),
    };
  }

  const eraUnitScale = await loadWorldEraUnitScale(db);
  const historical = isHistoricalEra(eraUnitScale);
  return {
    deposit:
      depositOverride ?? (historical ? HISTORICAL_DEPOSIT_CORRIDOR : MODERN_DEPOSIT_CORRIDOR),
    lending: applyLendingCapOffset(
      lendingOverride ?? (historical ? HISTORICAL_LENDING_CORRIDOR : MODERN_LENDING_CORRIDOR),
      lendingCapOffsetPp
    ),
  };
}

/**
 * Silently correct charter offsets into the given corridors.
 * Used for repair/display; {@link setBankRates} rejects out-of-band values instead.
 */
export function clampOffsets(
  charter: Pick<BankCharter, "depositOffset" | "lendingOffset">,
  corridors: RateCorridors
): { depositOffset: number; lendingOffset: number } {
  return {
    depositOffset: clamp(
      charter.depositOffset,
      corridors.deposit.minOffset,
      corridors.deposit.maxOffset
    ),
    lendingOffset: clamp(
      charter.lendingOffset,
      corridors.lending.minOffset,
      corridors.lending.maxOffset
    ),
  };
}

/** Whether an offset sits inside `[min, max]` (inclusive). */
export function isOffsetInCorridor(offset: number, corridor: RateCorridor): boolean {
  return Number.isFinite(offset) && offset >= corridor.minOffset && offset <= corridor.maxOffset;
}
