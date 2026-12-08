import { corporateDiscretionaryCashGuard } from "@/lib/corporations/rules/discretionaryCash";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import { getGameState } from "@/lib/gameState";
import { isTurnProcessingNow } from "@/lib/turn/processingLock";
import {
  calculateUnionBustingSuccessChance,
  rollD100,
  rollUnionBustingOutcome,
  applyUnionBustingOutcome,
  unionBustingCashCost,
  BUSTING_COOLDOWN_TURNS,
} from "@/lib/labour/unionBusting";
import { STRIKE_COOLDOWN_TURNS } from "@/lib/labour/strikes";
import { isUnionsBanned } from "@/lib/labour/unionLaws";
import {
  fireUnionBustingSuccessPulse,
  fireUnionBustingBackfirePulse,
} from "@/lib/corporations/sentimentEvents";
import { sectorEconomicScale } from "@/lib/corporations/sectorProfitBasis";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { notifyUnionOfBustingAttempt } from "@/lib/unions/unionBustingNotice";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  fxRateForSectorHostFromMap,
  resolveSectorHostCurrencyCode,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export type AttemptUnionBustingResult =
  | {
      ok: true;
      status: 200;
      success: boolean;
      unionization: number;
      cashSpent: number;
      roll: number;
      finalChance: number;
    }
  | { ok: false; status: number; error: string };

/** In-cooldown filter shared by the read-check and the guarded write below. */
function notInCooldown(currentTurn: number) {
  return {
    $or: [
      { bustingCooldownUntilTurn: null },
      { bustingCooldownUntilTurn: { $exists: false } },
      { bustingCooldownUntilTurn: { $lte: currentTurn } },
    ],
  };
}

/**
 * Core logic for a CEO's union-busting attempt on one sector
 * Rolls a success/backfire outcome (see
 * `src/lib/labour/unionBusting.ts`), atomically debits the cash cost from
 * the corporation and applies the unionization change + cooldown to the
 * sector, using `runWithOptionalTransaction` since these are two different
 * collections — the non-transaction fallback path (standalone Mongo)
 * compensates with a manual revert if the second write fails, mirroring
 * `src/app/api/characters/[id]/transfer/route.ts`'s refund-on-partial-failure
 * pattern.
 *
 * Caller handles auth (CEO), the feature gate, and resolving the corporation.
 */
export async function attemptUnionBusting(
  db: Db,
  corporation: Corporation,
  sectorId: string,
  currentTurn: number
): Promise<AttemptUnionBustingResult> {
  if (!ObjectId.isValid(sectorId)) {
    return { ok: false, status: 400, error: "Invalid sector ID" };
  }
  // The corp turn's own sectorOps bulk write recomputes unionization/strike
  // fields from a pre-mutation snapshot with no optimistic-concurrency
  // filter — a busting attempt landing mid-turn would be silently clobbered
  // (cash spent, no effect). Reject during the window instead.
  const gameState = await getGameState(db);
  if (gameState && isTurnProcessingNow(gameState)) {
    return {
      ok: false,
      status: 409,
      error: "The game is processing this turn — try again shortly.",
    };
  }
  const sectorObjectId = new ObjectId(sectorId);
  const sector = await corporateSectorsCollection(db).findOne({
    _id: sectorObjectId,
    corporationId: corporation._id,
  });
  if (!sector) {
    return { ok: false, status: 404, error: "Sector not found" };
  }
  // ONE COUNTRY, RESOLVED ONCE, used by the ban gate below and by the backlash
  // at the end. It is the country the WORKFORCE is in, which is the state's, not
  // wherever the corporation is domiciled. Resolving it in two places could get
  // two answers: on a plant whose stored country went stale when its region
  // changed hands, the gate would clear a bust under the old country's law and
  // then fire the backlash at the new one.
  const bustingState = await statesCollection(db).findOne(
    { _id: sector.stateId },
    { projection: { countryId: 1 } }
  );
  const countryId = bustingState?.countryId ?? sector.countryId ?? corporation.countryId;

  // Union ban: busting is moot while unions are
  // outlawed — unionization is already decaying to 0 by law and strikes
  // can't trigger, so don't let a CEO pay for nothing.
  if (await isUnionsBanned(db, countryId)) {
    return {
      ok: false,
      status: 403,
      error: "Unions are banned under current law — union-busting is unnecessary.",
    };
  }
  if (sector.bustingCooldownUntilTurn != null && currentTurn < sector.bustingCooldownUntilTurn) {
    return { ok: false, status: 409, error: "This sector is still in a union-busting cooldown." };
  }

  // Cost base is `sectorEconomicScale`, not raw `revenue`. Under plants a
  // MOTHBALLED sector reports revenue 0, which made union-busting FREE: mothball
  // the plant, bust the union at no cost, unmothball. The scale falls back to the
  // capacity nameplate in exactly that case and is unchanged for a running
  // sector. Below plants it IS `revenue`, so the price does not move.
  const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  const fx = await loadValuationFxRates(db);
  const site = { ...sector, countryId };
  const hostRate = fxRateForSectorHostFromMap(site, corporation, fx);
  const hostScale = sectorEconomicScale(
    sector,
    plantsEnabled,
    await loadWorldEraUnitScale(db),
    hostRate
  );
  const cashCost = unionBustingCashCost(
    anchorToCorpCapital(
      corpCapitalToAnchor(hostScale, resolveSectorHostCurrencyCode(site, corporation), hostRate),
      resolveCorpLiquidCurrencyCode(corporation),
      fxRateForCorpFromMap(corporation, fx)
    )
  );
  if ((corporation.liquidCapital ?? 0) < cashCost) {
    return { ok: false, status: 402, error: "Not enough cash to attempt union-busting." };
  }

  const priorUnionization = sector.unionization ?? 0;
  const priorCooldown = sector.bustingCooldownUntilTurn ?? null;
  const priorStrikeStartedAtTurn = sector.strikeStartedAtTurn ?? null;
  const priorStrikeCooldownUntilTurn = sector.strikeCooldownUntilTurn ?? null;
  const calculation = calculateUnionBustingSuccessChance(priorUnionization);
  const roll = rollD100();
  const success = rollUnionBustingOutcome(calculation.finalChance, roll);
  const newUnionization = applyUnionBustingOutcome(priorUnionization, success);
  const cooldownUntilTurn = currentTurn + BUSTING_COOLDOWN_TURNS;
  const now = new Date();
  const sectorFilter = { _id: sectorObjectId, ...notInCooldown(currentTurn) };
  // A successful bust also ends an active strike outright — busting a
  // sector's unionization down while a strike is still throttling revenue
  // would otherwise achieve nothing for the strike itself (the strike's own
  // resolution logic never checks unionization, only the wage gap/duration).
  // Backfire leaves any active strike untouched.
  const endsActiveStrike = success && priorStrikeStartedAtTurn != null;
  const sectorSet = {
    $set: {
      unionization: newUnionization,
      bustingCooldownUntilTurn: cooldownUntilTurn,
      updatedAt: now,
      ...(endsActiveStrike && {
        strikeStartedAtTurn: null,
        strikeCooldownUntilTurn: currentTurn + STRIKE_COOLDOWN_TURNS,
      }),
    },
  };
  const revertSector = {
    $set: {
      unionization: priorUnionization,
      bustingCooldownUntilTurn: priorCooldown,
      ...(endsActiveStrike && {
        strikeStartedAtTurn: priorStrikeStartedAtTurn,
        strikeCooldownUntilTurn: priorStrikeCooldownUntilTurn,
      }),
    },
  };

  try {
    await runWithOptionalTransaction(
      async (session) => {
        const sectorUpdate = await corporateSectorsCollection(db).updateOne(
          sectorFilter,
          sectorSet,
          { session }
        );
        if (sectorUpdate.modifiedCount === 0) throw new Error("COOLDOWN_ACTIVE");

        const corpUpdate = await corporationsCollection(db).updateOne(
          {
            _id: corporation._id,
            liquidCapital: { $gte: cashCost },
            ...corporateDiscretionaryCashGuard(),
          },
          { $inc: { liquidCapital: -cashCost }, $set: { updatedAt: now } },
          { session }
        );
        if (corpUpdate.modifiedCount === 0) throw new Error("INSUFFICIENT_FUNDS");
      },
      async () => {
        const sectorUpdate = await corporateSectorsCollection(db).updateOne(
          sectorFilter,
          sectorSet
        );
        if (sectorUpdate.modifiedCount === 0) throw new Error("COOLDOWN_ACTIVE");

        try {
          const corpUpdate = await corporationsCollection(db).updateOne(
            {
              _id: corporation._id,
              liquidCapital: { $gte: cashCost },
              ...corporateDiscretionaryCashGuard(),
            },
            { $inc: { liquidCapital: -cashCost }, $set: { updatedAt: now } }
          );
          if (corpUpdate.modifiedCount === 0) {
            await corporateSectorsCollection(db).updateOne({ _id: sectorObjectId }, revertSector);
            throw new Error("INSUFFICIENT_FUNDS");
          }
        } catch (error) {
          if ((error as Error).message !== "INSUFFICIENT_FUNDS") {
            await corporateSectorsCollection(db).updateOne({ _id: sectorObjectId }, revertSector);
          }
          throw error;
        }
      }
    );
  } catch (error) {
    if (error instanceof Error && error.message === "COOLDOWN_ACTIVE") {
      return { ok: false, status: 409, error: "This sector is still in a union-busting cooldown." };
    }
    if (error instanceof Error && error.message === "INSUFFICIENT_FUNDS") {
      return { ok: false, status: 402, error: "Not enough cash to attempt union-busting." };
    }
    throw error;
  }

  // The cash debit above committed: record it in the corporation's finance
  // history so the spend is visible (ticket #1689: a ~$4M bust read as missing
  // money because no row existed). emitTx never throws.
  await emitTx(db, {
    type: "corp_union_busting_cost",
    turn: currentTurn,
    createdAt: now,
    subjectType: "corporation",
    subjectId: corporation._id,
    subjectName: corporation.name ?? "Corporation",
    ...(corporation.sequentialId !== undefined
      ? { subjectSequentialId: corporation.sequentialId }
      : {}),
    amount: -cashCost,
    currencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
    meta: {
      sectorId,
      sectorType: sector.sectorType,
      countryId,
      success,
      unionizationBefore: priorUnionization,
      unionizationAfter: newUnionization,
    },
  });

  // `countryId` is the one resolved above the ban gate: the same answer the
  // legality check used, so a bust can never be permitted under one country's
  // law and land on another's labour movement.
  if (success) {
    await fireUnionBustingSuccessPulse(db, sector.sectorType, countryId);
  } else {
    await fireUnionBustingBackfirePulse(db, sector.sectorType, countryId);
  }

  // The union side of the same event: without this an organizer sees a 20pp
  // collapse with nothing tying it to an employer. Never throws, and runs
  // after the writes have committed, so it cannot cost the CEO the action.
  await notifyUnionOfBustingAttempt(db, {
    countryId,
    sectorType: sector.sectorType,
    employerName: corporation.name,
    employerId: corporation._id,
    success,
    unionizationBefore: priorUnionization,
    unionizationAfter: newUnionization,
  });

  return {
    ok: true,
    status: 200,
    success,
    unionization: newUnionization,
    cashSpent: cashCost,
    roll,
    finalChance: calculation.finalChance,
  };
}
