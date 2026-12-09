import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CentralBank } from "@/lib/db/types/centralBank";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { computeOvernightRepoStep } from "@/lib/centralBank/rules/overnightFacility";
import { computeReserveRequirementMacroEffect } from "@/lib/moneySupply/rules/reserveMultiplier";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";

export interface PolicyFacilityTurnSummary {
  onRrpProcessed: number;
  totalNetSterilized: number;
  totalOnRrpInterestPaid: number;
  reserveMacroAdjusted: number;
}

/**
 * Batched per-turn settlement for central bank liquidity facilities:
 * 1. Overnight Reverse Repo (ON RRP) drains/releases cash between `externalBroadMoney`
 *    and sterilized `overnightRepoBalance`, plus pays ON RRP interest.
 * 2. Macro commercial-bank reserve requirement shifts (`bankReserveRequirement` vs era default)
 *    dampen or boost broad-money creation in `externalBroadMoney`.
 */
export async function processCentralBankPolicyFacilities(
  db: Db,
  turn: number
): Promise<PolicyFacilityTurnSummary> {
  const [eraUnitScale, banks] = await Promise.all([
    loadWorldEraUnitScale(db),
    centralBanksCollection(db)
      .find(
        {
          $or: [
            { overnightRepoRate: { $gt: 0 } },
            { overnightRepoBalance: { $gt: 0 } },
            { overnightRepoTargetDrain: { $gt: 0 } },
            { bankReserveRequirement: { $exists: true, $ne: undefined } },
          ],
        },
        {
          projection: {
            _id: 1,
            primeRate: 1,
            inflationHistory: 1,
            externalBroadMoney: 1,
            overnightRepoRate: 1,
            overnightRepoTargetDrain: 1,
            overnightRepoBalance: 1,
            lastOvernightRepoTurn: 1,
            bankReserveRequirement: 1,
            lastReserveMacroTurn: 1,
          },
        }
      )
      .toArray(),
  ]);

  if (banks.length === 0) {
    return {
      onRrpProcessed: 0,
      totalNetSterilized: 0,
      totalOnRrpInterestPaid: 0,
      reserveMacroAdjusted: 0,
    };
  }

  const baselineReserve = defaultReserveRequirement(eraUnitScale);
  const ops: AnyBulkWriteOperation<CentralBank>[] = [];
  let onRrpProcessed = 0;
  let totalNetSterilized = 0;
  let totalOnRrpInterestPaid = 0;
  let reserveMacroAdjusted = 0;

  for (const bank of banks) {
    const ext = Math.max(0, bank.externalBroadMoney ?? 0);
    const currentRepo = Math.max(0, bank.overnightRepoBalance ?? 0);
    const latestInflation = bank.inflationHistory?.at(-1)?.rate ?? 2;

    const $set: Record<string, unknown> = {};
    const $inc: Record<string, number> = {};
    let extWorking = ext;

    const needsRepo =
      bank.lastOvernightRepoTurn !== turn &&
      ((typeof bank.overnightRepoRate === "number" && bank.overnightRepoRate > 0) ||
        currentRepo > 0 ||
        (bank.overnightRepoTargetDrain ?? 0) > 0);

    if (needsRepo && ext + currentRepo > 0) {
      const step = computeOvernightRepoStep({
        overnightRepoRate: bank.overnightRepoRate,
        overnightRepoTargetDrain: bank.overnightRepoTargetDrain,
        primeRate: bank.primeRate ?? 0,
        inflationRate: latestInflation,
        currentBalance: currentRepo,
        externalBroadMoney: ext,
      });
      $set.overnightRepoBalance = step.nextBalance;
      $set.lastOvernightRepoTurn = turn;
      if (step.externalBroadMoneyDelta !== 0) {
        $inc.externalBroadMoney = ($inc.externalBroadMoney ?? 0) + step.externalBroadMoneyDelta;
        extWorking = Math.max(0, extWorking + step.externalBroadMoneyDelta);
      }
      if (step.interestPaid > 0) {
        $inc.overnightRepoInterestPaidLifetime = step.interestPaid;
        $inc.netMoneyCreatedLifetime = ($inc.netMoneyCreatedLifetime ?? 0) + step.interestPaid;
      }
      onRrpProcessed += 1;
      totalNetSterilized += step.sterilizationDelta;
      totalOnRrpInterestPaid += step.interestPaid;
    }

    const needsReserveMacro =
      bank.lastReserveMacroTurn !== turn &&
      typeof bank.bankReserveRequirement === "number" &&
      Number.isFinite(bank.bankReserveRequirement) &&
      extWorking > 0;

    if (needsReserveMacro) {
      const effect = computeReserveRequirementMacroEffect(
        bank.bankReserveRequirement!,
        baselineReserve
      );
      $set.lastReserveMacroTurn = turn;
      if (effect.perTurnExternalBroadMoneyRate !== 0) {
        const rawDelta = Math.round(extWorking * effect.perTurnExternalBroadMoneyRate * 100) / 100;
        const safeDelta = rawDelta < 0 ? -Math.min(Math.abs(rawDelta), extWorking) : rawDelta;
        if (safeDelta !== 0) {
          $inc.externalBroadMoney = ($inc.externalBroadMoney ?? 0) + safeDelta;
          reserveMacroAdjusted += 1;
        }
      }
    }

    if (Object.keys($set).length > 0 || Object.keys($inc).length > 0) {
      ops.push({
        updateOne: {
          filter: { _id: bank._id },
          update: {
            ...(Object.keys($set).length > 0 ? { $set } : {}),
            ...(Object.keys($inc).length > 0 ? { $inc } : {}),
          },
        },
      });
    }
  }

  if (ops.length > 0) {
    await centralBanksCollection(db).bulkWrite(ops, { ordered: false });
  }

  return {
    onRrpProcessed,
    totalNetSterilized: Math.round(totalNetSterilized * 100) / 100,
    totalOnRrpInterestPaid: Math.round(totalOnRrpInterestPaid * 100) / 100,
    reserveMacroAdjusted,
  };
}
