import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import {
  corporateCashEncumbered,
  corporateDiscretionaryCashGuard,
} from "@/lib/corporations/rules/discretionaryCash";
import { NextResponse } from "next/server";
import { ObjectId, type ClientSession, type AnyBulkWriteOperation } from "mongodb";
import * as Sentry from "@sentry/nextjs";
import { getDb } from "@/lib/mongodb";
import { runWithDbSession } from "@/lib/db/sessionDb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { parseJsonBody } from "@/lib/api/validate";
import { parentBondPayoffSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, badRequest, internalError, errorResponse } from "@/lib/api/errors";
import {
  corporationQueryFromParamId,
  resolveCorporation,
  requireCeo,
} from "@/lib/api/corporations/resolveQuery";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { buildPersonalBalanceInc, getHomeCurrency } from "@/lib/currency/characterFunds";
import {
  acquirerOwnershipPercent,
  HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT,
} from "@/lib/corporations/corporateOwnership";
import {
  corporationWithReservedHoldings,
  loadReservedCorporatePositions,
} from "@/lib/corporations/reservedCorporateHoldings";
import { planParentBondPayoff } from "@/lib/corporations/subsidiaries/rules/bondPayoff";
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
import { getGameState } from "@/lib/gameState";
import { withCorporationSettlementLock } from "@/lib/corporations/settlementLock";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/parent-bond-payoff
 * Parent corporation pays off all outstanding bonds of a target subsidiary
 * from the parent's liquid capital, clearing the path for a hostile takeover.
 * Auth: requireBasicAuth (CEO of parent corp only)
 * Errors: 400, 401, 403, 404, 429, 503
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`parent-bond-payoff:${auth.user.userId}`, 5, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, parentBondPayoffSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      // Paying off a subsidiary's bonds from a parent corp's funds is a
      // corporation action: blocked while an admin has paused corporation actions.
      const pausedGuard = await requireCorporationActionsEnabled(db);
      if (pausedGuard) return pausedGuard;

      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;

      const resolvedTarget = await resolveCorporation(db, id);
      if (!resolvedTarget.ok) return resolvedTarget.response;
      const target = resolvedTarget.corporation;

      const parentQuery = corporationQueryFromParamId(parsed.data.parentCorporationId);
      if (!parentQuery) {
        return errorResponse(400, "Invalid parent corporation ID");
      }
      const parent = await corporationsCollection(db).findOne(parentQuery);
      if (!parent) {
        return errorResponse(404, "Parent corporation not found");
      }

      const ceoCheck = requireCeo(parent, auth.user);
      if (ceoCheck) return ceoCheck;

      if (parent._id.equals(target._id)) {
        return errorResponse(400, "A corporation cannot pay off its own bonds via this route");
      }

      if (target.countryOwnerId) {
        return errorResponse(
          400,
          "National corporations cannot have bonds paid off by a parent corporation"
        );
      }

      if (target.imfBailoutActive) {
        return errorResponse(
          400,
          "Target is under IMF restructuring; bonds are managed by the IMF facility"
        );
      }

      const targetReserved = await loadReservedCorporatePositions(db, target._id);
      const pct = acquirerOwnershipPercent(
        parent._id,
        corporationWithReservedHoldings(target, targetReserved)
      );
      if (pct <= HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT) {
        return errorResponse(
          400,
          `Your corporation must hold more than ${HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT}% of outstanding shares to pay off bonds (${pct.toFixed(2)}% currently).`
        );
      }

      // Game state is required: cure stamp + ledger emit both derive `turn`
      // from `currentTurn`. Fail explicitly rather than leaking turn=0
      // sentinels into the audit trail.
      const gameStateForCure = await getGameState(db);
      const cureTurn = gameStateForCure?.currentTurn ?? 0;
      if (cureTurn <= 0) {
        return errorResponse(
          503,
          "Game state unavailable; parent-bond-payoff cannot be processed."
        );
      }

      const now = new Date();
      const result = await withCorporationSettlementLock(
        db,
        target._id,
        "bondSettlementInProgressAt",
        now,
        async (db) => {
          const outstandingBonds = await bondsCollection(db)
            .find({ corporationId: target._id, matured: false })
            .toArray();

          if (outstandingBonds.length === 0) {
            return errorResponse(400, "No outstanding bonds to pay off");
          }

          assertNoBankTreasuryHolders(outstandingBonds);

          const fxByCurrency = await loadFxRatesByCurrency(db);
          const grossFaceAnchor = sumNonMaturedBondPrincipal(outstandingBonds, fxByCurrency);

          const charIncs = new Map<string, number>();
          const imperialIncs = new Map<string, number>();
          const corpIncs = new Map<string, number>();
          const institutionalPayouts = emptyInstitutionalBondPayouts();
          const floatCreditsByPool = new Map<CurrencyCode, number>();
          let selfHeldAnchor = 0;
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
            selfHeldAnchor += corpCapitalToAnchor(
              selfHeldBondUnits(bond) * BOND_UNIT_FACE_VALUE,
              bondCcy,
              bondRate
            );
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

          const netPayoffAnchor = Math.max(0, grossFaceAnchor - selfHeldAnchor);
          const fundingSource = parsed.data.fundingSource ?? "parent";

          const refreshedParent = await corporationsCollection(db).findOne({
            _id: parent._id,
          });
          if (!refreshedParent) {
            return errorResponse(404, "Parent corporation not found");
          }

          const refreshedTarget =
            fundingSource === "subsidiary_first"
              ? await corporationsCollection(db).findOne({ _id: target._id })
              : target;
          if (!refreshedTarget) {
            return errorResponse(404, "Target corporation not found");
          }
          if (fundingSource === "subsidiary_first" && corporateCashEncumbered(refreshedTarget)) {
            return NextResponse.json(
              badRequest(
                "Target subsidiary has encumbered cash or unpaid arrears. Pay off its bonds from parent cash instead."
              ).toJson(),
              { status: 400 }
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
            return NextResponse.json(
              badRequest(
                `Insufficient liquid capital. Need $${Math.round(plan.totalPayoffAnchor).toLocaleString()} (short by $${Math.round(plan.shortfallAnchor).toLocaleString()}) to pay off ${outstandingBonds.length} outstanding bond(s).`
              ).toJson(),
              { status: 400 }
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
              ? anchorToCorpLiquidCapital(
                  plan.parentContributionAnchor,
                  refreshedParent,
                  parentFxRate
                )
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

          // Move the money atomically when the deployment supports transactions
          // (Atlas / replica set). The live server is a Railway standalone mongod
          // where transactions throw code 20; `runWithOptionalTransaction` then
          // falls back to sequential writes, which we keep money-safe with an
          // explicit compensation stack. Invariant: the payoff either fully
          // completes or has no net financial effect — never a partial state.
          const applyPayoff = async (
            session: ClientSession | undefined,
            compensate: boolean
          ): Promise<void> => {
            const sessionOpt: { session?: ClientSession } = session ? { session } : {};
            const forexEnabled = await isForexEnabled();

            // ── Phase R: reads + validation + op building (no writes yet) ──
            // All holder reads happen before any debit, so missing/invalid holder
            // data costs nothing on the standalone fallback path. Each credit is
            // built alongside its exact reversal for compensation.
            let charOps: AnyBulkWriteOperation<Character>[] = [];
            let charReverseOps: AnyBulkWriteOperation<Character>[] = [];
            if (charIncs.size > 0) {
              const charIds = [...charIncs.keys()].map((entryId) => new ObjectId(entryId));
              const charDocs = await charactersCollection(db)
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
              const imperialDocs = await imperialCharactersCollection(db)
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
              const creditorDocs = await corporationsCollection(db)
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

            // ── Phase W: writes (debit → credits → mature) ──
            // In transaction mode (compensate=false) any throw aborts and Mongo
            // rolls back — no manual undo. On the standalone fallback
            // (compensate=true) each completed write registers its reversal, and a
            // later failure replays them in reverse so no money is created or lost.
            const undo: Array<() => Promise<void>> = [];
            const compensateAndThrow = async (err: unknown): Promise<never> => {
              if (compensate) {
                for (const revert of undo.reverse()) {
                  try {
                    await revert();
                  } catch (compErr) {
                    // Compensation-of-last-resort failed: the standalone deployment
                    // is genuinely mid-failure. Surface loudly for manual
                    // reconciliation rather than swallow a money inconsistency.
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

            // 1. Debit subsidiary (if fundingSource is subsidiary_first) and parent.
            if (costInTargetCapital > 0) {
              const subDebit = await corporationsCollection(db).updateOne(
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
                await corporationsCollection(db).updateOne(
                  { _id: refreshedTarget._id },
                  { $inc: { liquidCapital: costInTargetCapital }, $set: { updatedAt: now } },
                  sessionOpt
                );
              });
            }
            if (costInParentCapital > 0) {
              const debitResult = await corporationsCollection(db).updateOne(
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
                await corporationsCollection(db).updateOne(
                  { _id: refreshedParent._id },
                  { $inc: { liquidCapital: costInParentCapital }, $set: { updatedAt: now } },
                  sessionOpt
                );
              });
            }

            // 2–4. Credit holders. Register each reversal only after the write lands.
            if (charOps.length > 0) {
              try {
                await charactersCollection(db).bulkWrite(charOps, sessionOpt);
              } catch (err) {
                return compensateAndThrow(err);
              }
              undo.push(async () => {
                await charactersCollection(db).bulkWrite(charReverseOps, sessionOpt);
              });
            }
            if (imperialOps.length > 0) {
              try {
                await imperialCharactersCollection(db).bulkWrite(imperialOps, sessionOpt);
              } catch (err) {
                return compensateAndThrow(err);
              }
              undo.push(async () => {
                await imperialCharactersCollection(db).bulkWrite(imperialReverseOps, sessionOpt);
              });
            }
            if (corpOps.length > 0) {
              try {
                await corporationsCollection(db).bulkWrite(corpOps, sessionOpt);
              } catch (err) {
                return compensateAndThrow(err);
              }
              undo.push(async () => {
                await corporationsCollection(db).bulkWrite(corpReverseOps, sessionOpt);
              });
            }
            for (const [poolCcy, local] of floatCreditsByPool) {
              try {
                await creditBondPool(
                  db,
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

            // 5. Mature the bonds last: on failure there is nothing to un-mature
            //    (the only write whose reversal would need prior-state capture).
            let matured: { modifiedCount: number };
            try {
              matured = await bondsCollection(db).updateMany(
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
            await runWithDbSession(db, (session) => applyPayoff(session, false));
          } catch (err) {
            if (err instanceof Error && err.message === "RATE_UNAVAILABLE") {
              return errorResponse(503, "Exchange rate unavailable, try again shortly");
            }
            throw err;
          }

          const hasInstitutional =
            institutionalPayouts.fundAnchor.size > 0 || institutionalPayouts.nppAnchor.size > 0;
          const fundTxEntries = hasInstitutional
            ? await payInstitutionalBondHolders(db, institutionalPayouts, {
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
                const lcAmount = anchorToCorpLiquidCapital(
                  t.faceAnchor,
                  info?.doc,
                  info?.fxRate ?? 1
                );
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
            const thresholds = await loadTxThresholds(db);
            await emitTxBulk(db, [...txEntries, ...fundTxEntries], thresholds);
          }

          return NextResponse.json({
            success: true,
            paid: netPayoffAnchor,
            paidByParent: plan.parentContributionAnchor,
            paidBySubsidiary: plan.subsidiaryContributionAnchor,
            bondsMatured: bondIds.length,
            parentCorporationId: refreshedParent._id.toString(),
            targetCorporationId: target._id.toString(),
          });
        }
      );

      if (!result) {
        return errorResponse(409, "Bond settlement is already in progress for this corporation");
      }

      return result;
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
