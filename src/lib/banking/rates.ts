import type { Db, ObjectId } from "mongodb";
import type { BankCharter } from "@/lib/db/types/bank";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { getRateCorridors, isOffsetInCorridor } from "@/lib/banking/regulationQ";
import { charterMay } from "@/lib/banking/rules/capabilities";

export {
  MIN_DEPOSIT_RATE_PERCENT,
  MIN_LENDING_RATE_PERCENT,
  effectiveBankRatesFromPrime,
  playerDepositRatePercent,
} from "@/lib/banking/rules/rates";
import { effectiveBankRatesFromPrime } from "@/lib/banking/rules/rates";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export type SetBankRatesResult =
  { ok: true; depositOffset: number; lendingOffset: number } | { ok: false; error: string };

/**
 * CEO sets the bank's rate offsets against prime. Rejects out-of-corridor
 * values (does not silently clamp).
 *
 * Deposit-taking charters set both offsets. An investment charter takes no
 * deposits, so it sets only the lending offset, the one that prices its named
 * loans through `effectiveBankRatesFromPrime`; a deposit offset supplied for
 * it is refused rather than stored.
 */
export async function setBankRates(
  db: Db,
  corporationId: ObjectId,
  depositOffset: number | undefined,
  lendingOffset: number
): Promise<SetBankRatesResult> {
  if (!(await isPrivateBankingEnabled())) {
    return { ok: false, error: "Private banking is not enabled" };
  }

  if (!Number.isFinite(lendingOffset)) {
    return { ok: false, error: "Rate offsets must be finite numbers" };
  }

  const corporation = await corporationsCollection(db).findOne({
    _id: corporationId,
  });
  if (!corporation) {
    return { ok: false, error: "Corporation not found" };
  }

  const charter = corporation.bankCharter;
  if (!charter || charter.status !== "active") {
    return { ok: false, error: "Corporation has no active bank charter" };
  }

  const maySetDeposit = charterMay(charter, "setDepositRate");
  if (!charterMay(charter, "setLendingRate")) {
    return {
      ok: false,
      error: "Only retail, universal or investment charters can set bank rates",
    };
  }

  let nextDepositOffset = charter.depositOffset ?? 0;
  if (maySetDeposit) {
    if (typeof depositOffset !== "number" || !Number.isFinite(depositOffset)) {
      return { ok: false, error: "Rate offsets must be finite numbers" };
    }
    nextDepositOffset = depositOffset;
  } else if (depositOffset !== undefined) {
    return {
      ok: false,
      error: "Investment banks take no deposits and cannot set a deposit offset",
    };
  }

  const countryId = getCountryIdForCurrency(charter.currency);
  const corridors = await getRateCorridors(db, countryId);

  if (!isOffsetInCorridor(lendingOffset, corridors.lending)) {
    return {
      ok: false,
      error: `Lending offset ${lendingOffset} is outside corridor [${corridors.lending.minOffset}, ${corridors.lending.maxOffset}]`,
    };
  }
  if (maySetDeposit) {
    if (!isOffsetInCorridor(nextDepositOffset, corridors.deposit)) {
      return {
        ok: false,
        error: `Deposit offset ${nextDepositOffset} is outside corridor [${corridors.deposit.minOffset}, ${corridors.deposit.maxOffset}]`,
      };
    }
    const supMaxDeposit = charter.supervisoryOrder?.maxDepositOffset;
    if (
      typeof supMaxDeposit === "number" &&
      Number.isFinite(supMaxDeposit) &&
      nextDepositOffset > supMaxDeposit
    ) {
      return {
        ok: false,
        error: `Deposit offset ${nextDepositOffset} exceeds central bank supervisory cap (${supMaxDeposit} pp)`,
      };
    }
  }

  const setFields: Record<string, unknown> = {
    "bankCharter.lendingOffset": lendingOffset,
    updatedAt: new Date(),
  };
  if (maySetDeposit) {
    setFields["bankCharter.depositOffset"] = nextDepositOffset;
  }

  const result = await corporationsCollection(db).updateOne(
    {
      _id: corporationId,
      "bankCharter.status": "active",
      "bankCharter.type": charter.type,
    },
    { $set: setFields }
  );

  if (result.matchedCount !== 1) {
    return { ok: false, error: "Failed to update bank rates (charter no longer eligible)" };
  }

  return { ok: true, depositOffset: nextDepositOffset, lendingOffset };
}

/**
 * Effective deposit and lending rates = prime + offsets, floored at
 * {@link MIN_DEPOSIT_RATE_PERCENT} / {@link MIN_LENDING_RATE_PERCENT}.
 */
export async function getEffectiveBankRates(
  db: Db,
  charter: BankCharter
): Promise<{ depositRatePercent: number; lendingRatePercent: number }> {
  const countryId = getCountryIdForCurrency(charter.currency);
  const bankId = getBankId(countryId);
  const bank = await centralBanksCollection(db).findOne(
    { _id: bankId },
    { projection: { primeRate: 1 } }
  );
  return effectiveBankRatesFromPrime(charter, bank?.primeRate);
}
