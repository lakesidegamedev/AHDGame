import type { Db } from "mongodb";
import type { Bond, Corporation } from "@/lib/db/types";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { BankStageBatchGuardMiss } from "@/lib/banking/npcBulkLoanService";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import {
  anchorToCorpCapital,
  resolveCorpLiquidCurrencyCode,
  fxRateForCorpFromMap,
} from "@/lib/currency/corporationCapital";

export type CorporatePlacement = {
  bond: Bond;
  issuer: Pick<Corporation, "_id" | "name" | "countryId" | "liquidCurrencyCode">;
  units: number;
  paid: number;
  openingCash: number;
};

export async function publishCorporatePlacementWave(
  db: Db,
  rows: readonly CorporatePlacement[],
  currency: CurrencyCode,
  rates: Map<CurrencyCode, number>,
  turn: number,
  now: Date
) {
  if (rows.length < 2 || boundSession(db) || typeof db.client?.startSession !== "function")
    return false;
  const [state, thresholds, turnLengthMinutes] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { resetWorldId: 1, worldEpochId: 1 } }
    ),
    loadTxThresholds(db),
    loadTurnLengthMinutes(db),
  ]);
  const world = String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
  const sourceRate = fxRateForCorpFromMap({ liquidCurrencyCode: currency }, rates);
  const items = rows.map(({ bond, issuer, units, paid, openingCash }) => {
    const recipientCurrency = resolveCorpLiquidCurrencyCode(issuer);
    const recipientRate = fxRateForCorpFromMap(issuer, rates);
    const local = anchorToCorpCapital(paid / sourceRate, recipientCurrency, recipientRate);
    const witness: TxInput = {
      type: "bond_issuance",
      turn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: issuer._id,
      subjectName: issuer.name,
      amount: local,
      currencyCode: recipientCurrency ?? "USD",
      meta: {
        bondId: bond._id.toHexString(),
        units,
        counterparty: "bond_market_pool",
        deferredPlacement: true,
      },
    };
    return { bond, issuer, units, paid, openingCash, local, witness };
  });
  try {
    await withSessionDb(db, async (tx) => {
      const claim = async ({ bond, paid, units }: (typeof items)[number]) => {
        let fresh = false;
        await withTurnValueSettlement(
          tx,
          "corporate-bond-placement",
          turn,
          async () => {
            fresh = true;
            return { ok: true, paidLocal: paid, unitsPlaced: units };
          },
          { sourceKey: `${bond._id.toHexString()}:${turn}`, expectedWorldId: world }
        );
        if (!fresh) throw new BankStageBatchGuardMiss();
      };
      for (const item of items) await claim(item);

      const pool = await bondMarketPoolsCollection(tx).bulkWrite(
        items.map(({ openingCash, paid }) => ({
          updateOne: {
            filter: { _id: currency, cashLocal: openingCash },
            update: {
              $inc: { cashLocal: -paid, "lifetime.issuanceOut": paid },
              $set: { updatedAt: now },
            },
          },
        })),
        { ordered: true }
      );
      if (pool.matchedCount !== items.length) throw new BankStageBatchGuardMiss();
      const offered = await bondsCollection(tx).bulkWrite(
        items.map(({ bond, issuer, units }) => ({
          updateOne: {
            filter: {
              _id: bond._id,
              corporationId: issuer._id,
              unsoldUnits: bond.unsoldUnits,
              sovereignMaturityClaim: { $exists: false },
              matured: false,
              defaulted: false,
            },
            update: {
              $inc: {
                unsoldUnits: -units,
                publicFloat: units,
                totalIssued: units * BOND_UNIT_FACE_VALUE,
              },
              $set: { updatedAt: now },
            },
          },
        })),
        { ordered: true }
      );
      if (offered.matchedCount !== items.length) throw new BankStageBatchGuardMiss();
      const credited = await corporationsCollection(tx).bulkWrite(
        items.map(({ issuer, local }) => ({
          updateOne: {
            filter: {
              _id: issuer._id,
              acquisitionSettlementId: { $exists: false },
              liquidCurrencyCode: issuer.liquidCurrencyCode,
              countryId: issuer.countryId,
            },
            update: { $inc: { liquidCapital: local }, $set: { updatedAt: now } },
          },
        })),
        { ordered: true }
      );
      if (credited.matchedCount !== items.length) throw new BankStageBatchGuardMiss();
      await emitTxBulk(
        tx,
        items.map(({ witness }) => witness),
        thresholds,
        { turnLengthMinutes }
      );
    });
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return false;
    throw error;
  }
  return true;
}
