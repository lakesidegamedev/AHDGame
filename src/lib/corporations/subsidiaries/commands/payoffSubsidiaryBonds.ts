import { ObjectId, type AnyBulkWriteOperation, type ClientSession, type Db } from "mongodb";
import * as Sentry from "@sentry/nextjs";
import { runWithDbSession } from "@/lib/db/sessionDb";
import { ApiError, badRequest, internalError } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import { BOND_UNIT_FACE_VALUE, type Bond } from "@/lib/db/types/bond";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { buildPersonalBalanceInc, getHomeCurrency } from "@/lib/currency/characterFunds";
import {
  corporateCashEncumbered,
  corporateDiscretionaryCashGuard,
} from "@/lib/corporations/rules/discretionaryCash";
import {
  planParentBondPayoff,
  type BondPayoffFundingSource,
} from "@/lib/corporations/subsidiaries/rules/bondPayoff";
import {
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { sumNonMaturedBondPrincipal } from "@/lib/bonds/corporateBondDefault";
import { bondPoolCurrency, creditBondPool } from "@/lib/bonds/marketPool";
import {
  addInstitutionalBondPayout,
  assertNoBankTreasuryHolders,
  emptyInstitutionalBondPayouts,
  payInstitutionalBondHolders,
  selfHeldBondUnits,
} from "@/lib/bonds/payInstitutionalBondHolders";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { withCorporationSettlementLock } from "@/lib/corporations/settlementLock";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";

interface SubsidiaryBondPayoffQuote {
  bondCount: number;
  grossFaceAnchor: number;
  selfHeldAnchor: number;
  netPayoffAnchor: number;
  blockedReason: string | null;
}

interface ParentBondPayoffResult {
  paid: number;
  paidByParent: number;
  paidBySubsidiary: number;
  bondsMatured: number;
  parentCorporationId: string;
  targetCorporationId: string;
}

function computeNetBondPayoffAnchor(
  outstandingBonds: readonly Bond[],
  fxByCurrency: ReadonlyMap<CurrencyCode, number>
): { grossFaceAnchor: number; selfHeldAnchor: number; netPayoffAnchor: number } {
  const grossFaceAnchor = sumNonMaturedBondPrincipal([...outstandingBonds], fxByCurrency);
  let selfHeldAnchor = 0;
  for (const bond of outstandingBonds) {
    const bondCcy = (bond.currencyCode ?? undefined) as CurrencyCode | undefined;
    const bondRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
    selfHeldAnchor += corpCapitalToAnchor(
      selfHeldBondUnits(bond) * BOND_UNIT_FACE_VALUE,
      bondCcy,
      bondRate
    );
  }
  return {
    grossFaceAnchor,
    selfHeldAnchor,
    netPayoffAnchor: Math.max(0, grossFaceAnchor - selfHeldAnchor),
  };
}

/**
 * Quotes the net external face value needed to retire every non-matured bond
 * issued by `target` before moving any cash.
 */
export async function quoteSubsidiaryBondPayoff(
  db: Db,
  target: Pick<Corporation, "_id" | "name" | "imfBailoutActive">
): Promise<SubsidiaryBondPayoffQuote> {
  const outstandingBonds = await bondsCollection(db)
    .find({ corporationId: target._id, matured: false })
    .toArray();
  if (outstandingBonds.length === 0) {
    return {
      bondCount: 0,
      grossFaceAnchor: 0,
      selfHeldAnchor: 0,
      netPayoffAnchor: 0,
      blockedReason: null,
    };
  }
  if (target.imfBailoutActive) {
    return {
      bondCount: outstandingBonds.length,
      grossFaceAnchor: 0,
      selfHeldAnchor: 0,
      netPayoffAnchor: 0,
      blockedReason: `${target.name} is under IMF restructuring; its bonds are managed by the IMF facility and cannot be paid off automatically.`,
    };
  }
  let blockedReason: string | null = null;
  try {
    assertNoBankTreasuryHolders(outstandingBonds);
  } catch (err) {
    blockedReason =
      err instanceof ApiError
        ? err.message
        : "Bonds held in a bank treasury book cannot be retired automatically.";
  }
  const fxByCurrency = await loadFxRatesByCurrency(db);
  const { grossFaceAnchor, selfHeldAnchor, netPayoffAnchor } = computeNetBondPayoffAnchor(
    outstandingBonds,
    fxByCurrency
  );
  return {
    bondCount: outstandingBonds.length,
    grossFaceAnchor,
    selfHeldAnchor,
    netPayoffAnchor,
    blockedReason,
  };
}

/**
 * Pays off all outstanding non-matured bonds of `target` under its settlement
 * lock, conserving cash across parent, subsidiary, bondholders, funds, NPPs,
 * and bond market pools. Shared by `POST /api/corporations/[id]/parent-bond-payoff`
 * and bundled bond retirement inside `startGroupMerge`.
 */
export async function executeParentBondPayoff(
  db: Db,
  input: {
    parent: Corporation;
    target: Corporation;
    fundingSource: BondPayoffFundingSource;
    turn: number;
    now: Date;
  }
): Promise<SubsidiaryCommandResult<ParentBondPayoffResult>> {
  const { parent, target, fundingSource, turn: cureTurn, now } = input;

  if (target.imfBailoutActive) {
    return fail("Target is under IMF restructuring; bonds are managed by the IMF facility", 400);
  }

  const result = await withCorporationSettlementLock(
    db,
    target._id,
    "bondSettlementInProgressAt",
    now,
    async (lockedDb): Promise<SubsidiaryCommandResult<ParentBondPayoffResult>> => {
      const outstandingBonds = await bondsCollection(lockedDb)
        .find({ corporationId: target._id, matured: false })
        .toArray();

      if (outstandingBonds.length === 0) {
        return fail("No outstanding bonds to pay off", 400);
      }

      try {
        assertNoBankTreasuryHolders(outstandingBonds);
      } catch (err) {
        if (err instanceof ApiError) return fail(err.message, err.status);
        throw err;
      }

      const fxByCurrency = await loadFxRatesByCurrency(lockedDb);
      const { netPayoffAnchor } = computeNetBondPayoffAnchor(outstandingBonds, fxByCurrency);

      const charIncs = new Map<string, number>();
      const imperialIncs = new Map<string, number>();
      const corpIncs = new Map<string, number>();
      const institutionalPayouts = emptyInstitutionalBondPayouts();
      const floatCreditsByPool = new Map<CurrencyCode, number>();
      const pendingMaturityTxs: Array<{
        holderType: "character" | "imperial" | "corp";
        holderId: string;
        bondId: string;
        bondCcy: CurrencyCode | undefined;
        faceAnchor: number;
        units: number;
        couponRate: number;
      }> = [];

      for (const bond of outstandingBonds) {
        const bondCcy = (bond.currencyCode ?? undefined) as CurrencyCode | undefined;
        const bondRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
        if ((bond.publicFloat ?? 0) > 0) {
          const poolCcy = bondPoolCurrency(bond);
          floatCreditsByPool.set(
            poolCcy,
            (floatCreditsByPool.get(poolCcy) ?? 0) + bond.publicFloat * BOND_UNIT_FACE_VALUE
          );
        }
        for (const h of bond.holders ?? []) {
          const faceLocal = h.units * BOND_UNIT_FACE_VALUE;
          const faceAnchor = corpCapitalToAnchor(faceLocal, bondCcy, bondRate);
          if (h.fundId || h.nppId) {
            addInstitutionalBondPayout(institutionalPayouts, h, faceAnchor);
            continue;
          }
          if (h.characterId) {
            const k = h.characterId.toString();
            charIncs.set(k, (charIncs.get(k) ?? 0) + faceAnchor);
            pendingMaturityTxs.push({
              holderType: "character",
              holderId: k,
              bondId: bond._id.toString(),
              bondCcy,
              faceAnchor,
              units: h.units,
              couponRate: bond.couponRate,
            });
          } else if (h.imperialCharacterId) {
            const k = h.imperialCharacterId.toString();
            imperialIncs.set(k, (imperialIncs.get(k) ?? 0) + faceAnchor);
            pendingMaturityTxs.push({
              holderType: "imperial",
              holderId: k,
              bondId: bond._id.toString(),
              bondCcy,
              faceAnchor,
              units: h.units,
              couponRate: bond.couponRate,
            });
          } else if (h.corporationId && h.corporationId.toString() !== target._id.toString()) {
            const k = h.corporationId.toString();
            corpIncs.set(k, (corpIncs.get(k) ?? 0) + faceAnchor);
            pendingMaturityTxs.push({
              holderType: "corp",
              holderId: k,
              bondId: bond._id.toString(),
              bondCcy,
              faceAnchor,
              units: h.units,
              couponRate: bond.couponRate,
            });
          }
        }
      }

      const refreshedParent = await corporationsCollection(lockedDb).findOne({
        _id: parent._id,
      });
      if (!refreshedParent) {
        return fail("Parent corporation not found", 404);
      }

      const refreshedTarget =
        fundingSource === "subsidiary_first"
          ? await corporationsCollection(lockedDb).findOne({ _id: target._id })
          : target;
      if (!refreshedTarget) {
        return fail("Target corporation not found", 404);
      }
      if (fundingSource === "subsidiary_first" && corporateCashEncumbered(refreshedTarget)) {
        return fail(
          "Target subsidiary has encumbered cash or unpaid arrears. Pay off its bonds from parent cash instead.",
          400
        );
      }

      const parentFxRate = fxRateForCorpFromMap(refreshedParent, fxByCurrency);
      const parentCapitalAnchor = corpLiquidCapitalToAnchor(
        refreshedParent.liquidCapital,
        refreshedParent,
        parentFxRate
      );
      const targetFxRate = fxRateForCorpFromMap(refreshedTarget, fxByCurrency);
      const targetCapitalAnchor = corpLiquidCapitalToAnchor(
        refreshedTarget.liquidCapital,
        refreshedTarget,
        targetFxRate
      );

      const plan = planParentBondPayoff({
        externalFaceAnchor: netPayoffAnchor,
        parentCashAnchor: parentCapitalAnchor,
        subsidiaryCashAnchor: targetCapitalAnchor,
        fundingSource,
      });

      if (!plan.canAfford) {
        return fail(
          `Insufficient liquid capital. Need $${Math.round(plan.totalPayoffAnchor).toLocaleString()} (short by $${Math.round(plan.shortfallAnchor).toLocaleString()}) to pay off ${outstandingBonds.length} outstanding bond(s).`,
          400
        );
      }

      const costInTargetCapital =
        plan.subsidiaryContributionAnchor > 0
          ? anchorToCorpLiquidCapital(
              plan.subsidiaryContributionAnchor,
              refreshedTarget,
              targetFxRate
            )
          : 0;
      const costInParentCapital =
        plan.parentContributionAnchor > 0
          ? anchorToCorpLiquidCapital(plan.parentContributionAnchor, refreshedParent, parentFxRate)
          : 0;

      const nameById = new Map<string, string>();
      const anchorToLocal = (amtAnchor: number, currency: string): number => {
        const rate = fxByCurrency.get(currency as never);
        return Number.isFinite(rate) && rate && rate > 0 ? amtAnchor * rate : amtAnchor;
      };

      const holderCorpFxByHolderId = new Map<
        string,
        { currency: CurrencyCode; fxRate: number; doc: Corporation }
      >();
      const bondIds = outstandingBonds.map((b) => b._id);

      const applyPayoff = async (
        session: ClientSession | undefined,
        compensate: boolean
      ): Promise<void> => {
        const sessionOpt: { session?: ClientSession } = session ? { session } : {};
        const forexEnabled = await isForexEnabled();

        // Phase R: reads + validation + op building before any debit.
        let charOps: AnyBulkWriteOperation<Character>[] = [];
        let charReverseOps: AnyBulkWriteOperation<Character>[] = [];
        if (charIncs.size > 0) {
          const charIds = [...charIncs.keys()].map((entryId) => new ObjectId(entryId));
          const charDocs = await charactersCollection(lockedDb)
            .find({ _id: { $in: charIds } }, sessionOpt)
            .project<Pick<Character, "_id" | "countryId" | "name">>({
              _id: 1,
              countryId: 1,
              name: 1,
            })
            .toArray();
          if (charDocs.length !== charIncs.size) {
            throw internalError("Bond holder data is inconsistent; contact an admin.");
          }
          const charCurrencyMap = new Map(
            charDocs.map((c) => [c._id.toString(), getHomeCurrency(c as Character)])
          );
          for (const c of charDocs) nameById.set(c._id.toString(), c.name as string);

          const buildCharOps = (sign: 1 | -1): AnyBulkWriteOperation<Character>[] =>
            [...charIncs.entries()].map(([charIdStr, amtAnchor]) => {
              const currency = charCurrencyMap.get(charIdStr) ?? "USD";
              const amt = forexEnabled ? anchorToLocal(amtAnchor, currency) : amtAnchor;
              return {
                updateOne: {
                  filter: { _id: new ObjectId(charIdStr) },
                  update: {
                    $inc: buildPersonalBalanceInc(sign * amt, currency, forexEnabled),
                    $set: { updatedAt: now },
                  },
                },
              };
            });
          charOps = buildCharOps(1);
          charReverseOps = buildCharOps(-1);
        }

        let imperialOps: AnyBulkWriteOperation<ImperialCharacter>[] = [];
        let imperialReverseOps: AnyBulkWriteOperation<ImperialCharacter>[] = [];
        if (imperialIncs.size > 0) {
          const imperialIds = [...imperialIncs.keys()].map((entryId) => new ObjectId(entryId));
          const imperialDocs = await imperialCharactersCollection(lockedDb)
            .find({ _id: { $in: imperialIds } }, sessionOpt)
            .project<Pick<ImperialCharacter, "_id" | "countryId" | "name">>({
              _id: 1,
              countryId: 1,
              name: 1,
            })
            .toArray();
          if (imperialDocs.length !== imperialIncs.size) {
            throw internalError("Bond holder data is inconsistent; contact an admin.");
          }
          const imperialCurrencyMap = new Map(
            imperialDocs.map((c) => [c._id.toString(), getHomeCurrency(c as ImperialCharacter)])
          );
          for (const c of imperialDocs) nameById.set(c._id.toString(), c.name as string);

          const buildImperialOps = (sign: 1 | -1): AnyBulkWriteOperation<ImperialCharacter>[] =>
            [...imperialIncs.entries()].map(([imperialIdStr, amtAnchor]) => {
              const currency = imperialCurrencyMap.get(imperialIdStr) ?? "USD";
              const amt = forexEnabled ? anchorToLocal(amtAnchor, currency) : amtAnchor;
              return {
                updateOne: {
                  filter: { _id: new ObjectId(imperialIdStr) },
                  update: {
                    $inc: buildPersonalBalanceInc(sign * amt, currency, forexEnabled),
                    $set: { updatedAt: now },
                  },
                },
              };
            });
          imperialOps = buildImperialOps(1);
          imperialReverseOps = buildImperialOps(-1);
        }

        let corpOps: AnyBulkWriteOperation<Corporation>[] = [];
        let corpReverseOps: AnyBulkWriteOperation<Corporation>[] = [];
        if (corpIncs.size > 0) {
          const creditorIds = [...corpIncs.keys()].map((entryId) => new ObjectId(entryId));
          const creditorDocs = await corporationsCollection(lockedDb)
            .find({ _id: { $in: creditorIds } }, sessionOpt)
            .toArray();
          if (creditorDocs.length !== corpIncs.size) {
            throw internalError("Bond holder data is inconsistent; contact an admin.");
          }
          const resolvedCreditors = creditorDocs.map((creditor) => {
            const fxRate = fxRateForCorpFromMap(creditor, fxByCurrency);
            const currency = (resolveCorpLiquidCurrencyCode(creditor) ?? "USD") as CurrencyCode;
            return { creditor, fxRate, currency };
          });
          for (const { creditor, fxRate, currency } of resolvedCreditors) {
            holderCorpFxByHolderId.set(creditor._id.toString(), {
              currency,
              fxRate,
              doc: creditor,
            });
            nameById.set(creditor._id.toString(), creditor.name);
          }
          const buildCorpOps = (sign: 1 | -1): AnyBulkWriteOperation<Corporation>[] =>
            [...corpIncs.entries()].map(([corpIdStr, amt]) => {
              const info = holderCorpFxByHolderId.get(corpIdStr);
              if (!info) {
                throw internalError("Bond holder data is inconsistent; contact an admin.");
              }
              const amtInCapital = anchorToCorpLiquidCapital(amt, info.doc, info.fxRate);
              return {
                updateOne: {
                  filter: { _id: new ObjectId(corpIdStr) },
                  update: {
                    $inc: { liquidCapital: sign * amtInCapital },
                    $set: { updatedAt: now },
                  },
                },
              };
            });
          corpOps = buildCorpOps(1);
          corpReverseOps = buildCorpOps(-1);
        }

        // Phase W: debit -> credits -> mature, with compensation stack for standalone fallback.
        const undo: Array<() => Promise<void>> = [];
        const compensateAndThrow = async (err: unknown): Promise<never> => {
          if (compensate) {
            for (const revert of undo.reverse()) {
              try {
                await revert();
              } catch (compErr) {
                Sentry.captureException(compErr, {
                  extra: {
                    context: "parent-bond-payoff fallback compensation failed",
                    parentCorporationId: refreshedParent._id.toString(),
                    targetCorporationId: target._id.toString(),
                  },
                });
              }
            }
          }
          throw err;
        };

        if (costInTargetCapital > 0) {
          const subDebit = await corporationsCollection(lockedDb).updateOne(
            {
              _id: refreshedTarget._id,
              liquidCapital: { $gte: costInTargetCapital },
              ...corporateDiscretionaryCashGuard(),
            },
            { $inc: { liquidCapital: -costInTargetCapital }, $set: { updatedAt: now } },
            sessionOpt
          );
          if (subDebit.modifiedCount === 0) {
            throw badRequest(
              "Insufficient subsidiary liquid capital (race with another transaction)."
            );
          }
          undo.push(async () => {
            await corporationsCollection(lockedDb).updateOne(
              { _id: refreshedTarget._id },
              { $inc: { liquidCapital: costInTargetCapital }, $set: { updatedAt: now } },
              sessionOpt
            );
          });
        }
        if (costInParentCapital > 0) {
          const debitResult = await corporationsCollection(lockedDb).updateOne(
            {
              _id: refreshedParent._id,
              liquidCapital: { $gte: costInParentCapital },
              ...corporateDiscretionaryCashGuard(),
            },
            { $inc: { liquidCapital: -costInParentCapital }, $set: { updatedAt: now } },
            sessionOpt
          );
          if (debitResult.modifiedCount === 0) {
            return compensateAndThrow(
              badRequest("Insufficient liquid capital (race with another transaction).")
            );
          }
          undo.push(async () => {
            await corporationsCollection(lockedDb).updateOne(
              { _id: refreshedParent._id },
              { $inc: { liquidCapital: costInParentCapital }, $set: { updatedAt: now } },
              sessionOpt
            );
          });
        }

        if (charOps.length > 0) {
          try {
            await charactersCollection(lockedDb).bulkWrite(charOps, sessionOpt);
          } catch (err) {
            return compensateAndThrow(err);
          }
          undo.push(async () => {
            await charactersCollection(lockedDb).bulkWrite(charReverseOps, sessionOpt);
          });
        }
        if (imperialOps.length > 0) {
          try {
            await imperialCharactersCollection(lockedDb).bulkWrite(imperialOps, sessionOpt);
          } catch (err) {
            return compensateAndThrow(err);
          }
          undo.push(async () => {
            await imperialCharactersCollection(lockedDb).bulkWrite(imperialReverseOps, sessionOpt);
          });
        }
        if (corpOps.length > 0) {
          try {
            await corporationsCollection(lockedDb).bulkWrite(corpOps, sessionOpt);
          } catch (err) {
            return compensateAndThrow(err);
          }
          undo.push(async () => {
            await corporationsCollection(lockedDb).bulkWrite(corpReverseOps, sessionOpt);
          });
        }
        for (const [poolCcy, local] of floatCreditsByPool) {
          try {
            await creditBondPool(
              lockedDb,
              poolCcy,
              local,
              "maturitiesIn",
              now,
              session ? { session } : undefined
            );
          } catch (err) {
            return compensateAndThrow(err);
          }
        }

        let matured: { modifiedCount: number };
        try {
          matured = await bondsCollection(lockedDb).updateMany(
            { _id: { $in: bondIds }, corporationId: target._id, matured: false },
            {
              $set: {
                matured: true,
                marketPrice: 1,
                defaulted: false,
                defaultCure: {
                  cureMethod: "parent_payoff" as const,
                  curedAtTurn: cureTurn,
                },
                updatedAt: now,
              },
            },
            sessionOpt
          );
        } catch (err) {
          return compensateAndThrow(err);
        }
        if (matured.modifiedCount !== bondIds.length) {
          return compensateAndThrow(
            badRequest("Bond state changed during payoff. Refresh and try again.")
          );
        }
      };

      try {
        await runWithDbSession(lockedDb, (session) => applyPayoff(session, false));
      } catch (err) {
        if (err instanceof Error && err.message === "RATE_UNAVAILABLE") {
          return fail("Exchange rate unavailable, try again shortly", 503);
        }
        if (err instanceof ApiError) {
          return fail(err.message, err.status);
        }
        throw err;
      }

      const hasInstitutional =
        institutionalPayouts.fundAnchor.size > 0 || institutionalPayouts.nppAnchor.size > 0;
      const fundTxEntries = hasInstitutional
        ? await payInstitutionalBondHolders(lockedDb, institutionalPayouts, {
            turn: cureTurn,
            now,
            source: "parent_bond_payoff",
            issuerId: target._id,
            issuerName: target.name,
            txType: "bond_maturity",
          })
        : [];

      if (pendingMaturityTxs.length > 0 || fundTxEntries.length > 0) {
        const currentTurn = cureTurn;
        const txEntries = pendingMaturityTxs.map((t) => {
          const bondRate = t.bondCcy ? (fxByCurrency.get(t.bondCcy) ?? 1) : 1;
          const bondLocalAmount = t.faceAnchor * (bondRate > 0 ? bondRate : 1);

          if (t.holderType === "corp") {
            const info = holderCorpFxByHolderId.get(t.holderId);
            const lcAmount = anchorToCorpLiquidCapital(t.faceAnchor, info?.doc, info?.fxRate ?? 1);
            const lcCurrency = info?.currency ?? "USD";
            return {
              type: "bond_maturity" as const,
              turn: currentTurn,
              createdAt: now,
              subjectType: "corporation" as const,
              subjectId: new ObjectId(t.holderId),
              subjectName: nameById.get(t.holderId) ?? "(holder)",
              amount: Math.round(lcAmount * 100) / 100,
              currencyCode: lcCurrency as CurrencyCode,
              counterpartyType: "corporation" as const,
              counterpartyId: target._id,
              counterpartyName: target.name,
              meta: {
                bondId: t.bondId,
                units: t.units,
                couponRate: t.couponRate,
                source: "parent_bond_payoff",
                parentCorporationId: refreshedParent._id.toString(),
                ...(t.bondCcy
                  ? {
                      bondCurrency: t.bondCcy,
                      bondAmount: Math.round(bondLocalAmount * 100) / 100,
                    }
                  : {}),
              },
            };
          }

          return {
            type: "bond_maturity" as const,
            turn: currentTurn,
            createdAt: now,
            subjectType: "character" as const,
            subjectId: new ObjectId(t.holderId),
            subjectName: nameById.get(t.holderId) ?? "(holder)",
            amount: Math.round(bondLocalAmount * 100) / 100,
            currencyCode: (t.bondCcy ?? "USD") as CurrencyCode,
            counterpartyType: "corporation" as const,
            counterpartyId: target._id,
            counterpartyName: target.name,
            meta: {
              bondId: t.bondId,
              units: t.units,
              couponRate: t.couponRate,
              source: "parent_bond_payoff",
              parentCorporationId: refreshedParent._id.toString(),
              ...(t.holderType === "imperial" ? { imperial: true } : {}),
            },
          };
        });
        const thresholds = await loadTxThresholds(lockedDb);
        await emitTxBulk(lockedDb, [...txEntries, ...fundTxEntries], thresholds);
      }

      return {
        ok: true,
        paid: netPayoffAnchor,
        paidByParent: plan.parentContributionAnchor,
        paidBySubsidiary: plan.subsidiaryContributionAnchor,
        bondsMatured: bondIds.length,
        parentCorporationId: refreshedParent._id.toString(),
        targetCorporationId: target._id.toString(),
      };
    }
  );

  if (!result) {
    return fail("Bond settlement is already in progress for this corporation", 409);
  }

  return result;
}
