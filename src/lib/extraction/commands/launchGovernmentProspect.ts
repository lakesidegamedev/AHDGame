import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { getEraContext } from "@/lib/era/context";
import { depositProspectCostMultiplier } from "@/lib/energyTransition/prospecting";
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Filter } from "mongodb";

import type { ProspectingSurvey } from "@/lib/db/types/prospectingSurvey";
import type { ExtractableResource } from "@/lib/constants/commodities";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { getProspectingSurveysCollection } from "@/lib/db/collections/prospectingSurveys";
import { getStateResourceCapacityCollection } from "@/lib/db/collections/stateResourceCapacity";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { spendFromTreasury } from "@/lib/budget/treasurySpend";
import { emitTx } from "@/lib/financialTxLog/emit";
import { loadTreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import {
  cashDebitLegTarget,
  loadResetTreasuryCashTargets,
} from "@/lib/resetFinance/treasuryTarget";
import { settleTransition, resumeSettlement } from "@/lib/banking/settlementJournal";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { isNationalIssuer, isStateIssuer } from "@/lib/extraction/contractIssuerAuth";
import {
  prospectDurationTurns,
  PROSPECT_MAX_ACTIVE_PER_INITIATOR,
  prospectCostAnchor,
} from "@/lib/constants/prospecting";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { resolveProspectCostMult } from "@/lib/turn/corporation/lawLeverLookups";

export interface GovernmentProspectCosts {
  costAnchor: number;
  costLocal: number;
  currencyCode: CurrencyCode | string;
  priorSuccessCount: number;
}

export type LaunchGovernmentProspectResult =
  | { ok: true; status: 200; survey: ProspectingSurvey; costs: GovernmentProspectCosts }
  | { ok: false; status: number; error: string };

interface Actor {
  characterId: ObjectId;
  userId: string;
  isAdmin: boolean;
}

/**
 * Launch a government-funded geological survey.
 *
 * National level: pay from the federal treasury (rejects if the balance cannot
 * cover the cost). State level: spend 1 gubernatorial action point (atomic
 * guard) and book the cost to the persistent state-budget prospecting spend
 * line (states have no cash SSOT; the AP is the true gating resource).
 *
 * Caller handles auth (requireAuth) and the prospecting feature gate; this
 * command owns issuer authorization, eligibility, charging, tx emit, and insert.
 */
export async function launchGovernmentProspect(
  db: Db,
  args: {
    countryId: CountryId;
    stateId: string;
    resource: ExtractableResource;
    level: "national" | "state";
  },
  actor: Actor,
  turn: number,
  now: Date,
  treasuryCashLedgerEnabled = false
): Promise<LaunchGovernmentProspectResult> {
  return withAtomicResult(db, async (db) => {
    const refusal = await fenceEconomicTurn(db);
    if (refusal) return refusal;
    if (turn !== (await getCurrentTurn(db)))
      return { ok: false, status: 409, error: "The game advanced. Refresh and try again." };
    const { countryId, stateId, resource, level } = args;

    // Resource must be an enabled deposit in a state that belongs to the country.
    const capCol = await getStateResourceCapacityCollection(db);
    const cap = await capCol.findOne({ stateId, countryId });
    if (!cap) {
      return { ok: false, status: 400, error: "That state is not part of this country." };
    }
    if ((cap.resources?.[resource] ?? 0) <= 0) {
      return { ok: false, status: 400, error: "That resource is not extractable in this state." };
    }

    // Issuer authorization.
    const authorized = actor.isAdmin
      ? true
      : level === "national"
        ? await isNationalIssuer(db, countryId, actor.characterId)
        : await isStateIssuer(db, countryId, stateId, actor.characterId);
    if (!authorized) {
      return {
        ok: false,
        status: 403,
        error:
          level === "national"
            ? "Only the head of government or finance minister can fund a national survey."
            : "Only the state's governor can commission a survey.",
      };
    }

    const surveysCol = await getProspectingSurveysCollection(db);
    const initiatorType = level === "national" ? "national_government" : "state_government";
    const fundedNationalCash = treasuryCashLedgerEnabled && level === "national";
    let fundedClaim = fundedNationalCash
      ? await surveysCol.findOne({
          initiatorType,
          countryId,
          stateId,
          resource,
          status: "funding",
        })
      : null;
    let fundedPaymentKey = fundedClaim?.fundingKey;
    let fundedSurveyId = fundedClaim?._id;
    if (fundedClaim && fundedPaymentKey) {
      const prior = await bankMoneyMovesCollection<{ _id: string }>(db).findOne(
        { _id: fundedPaymentKey },
        { projection: { _id: 1 } }
      );
      if (prior) {
        const resumed = await resumeSettlement(db, fundedPaymentKey);
        if (resumed.status === "rejected") {
          await surveysCol.updateOne(
            { _id: fundedSurveyId, status: "funding", fundingKey: fundedPaymentKey },
            { $set: { status: "failed", updatedAt: now, resolvedTurn: fundedClaim.startedTurn } }
          );
          return {
            ok: false,
            status: 402,
            error: resumed.error ?? "Insufficient funded Treasury cash.",
          };
        }
        if ((resumed.status !== "applied" && resumed.status !== "replayed") || resumed.error)
          throw new Error(resumed.error ?? "Funded government prospect receipt is incomplete");
        fundedClaim = (await surveysCol.findOne({ _id: fundedSurveyId })) ?? fundedClaim;
        return {
          ok: true,
          status: 200,
          survey: fundedClaim,
          costs: {
            costAnchor: fundedClaim.costAnchor,
            costLocal: fundedClaim.costLocal ?? 0,
            currencyCode: fundedClaim.currencyCode ?? COUNTRY_CURRENCY_MAP[countryId] ?? "USD",
            priorSuccessCount: fundedClaim.priorSuccessCount ?? 0,
          },
        };
      }
    }

    // Max active surveys per government (national scope = country; state scope = state).
    const activeScope: Filter<ProspectingSurvey> =
      level === "national"
        ? { initiatorType, countryId, status: "active" }
        : { initiatorType, countryId, stateId, status: "active" };
    const activeCount = fundedClaim ? 0 : await surveysCol.countDocuments(activeScope);
    if (!fundedClaim && activeCount >= PROSPECT_MAX_ACTIVE_PER_INITIATOR) {
      return {
        ok: false,
        status: 409,
        error: `A government can run at most ${PROSPECT_MAX_ACTIVE_PER_INITIATOR} surveys at a time.`,
      };
    }

    // One active survey per (initiator, state, resource).
    const dup = fundedClaim
      ? null
      : await surveysCol.findOne({
          initiatorType,
          countryId,
          stateId,
          resource,
          status: "active",
        });
    if (dup) {
      return {
        ok: false,
        status: 409,
        error: "A survey for that resource is already underway here.",
      };
    }

    let priorSuccessCount =
      fundedClaim?.priorSuccessCount ??
      (await surveysCol.countDocuments({ stateId, resource, status: "succeeded" }));
    // Energy transition worlds: a worked-out deposit costs more to survey from 2035.
    let costAnchor = fundedClaim?.costAnchor;
    if (costAnchor == null) {
      const [era, fedBudget, stateBudget] = await Promise.all([
        getEraContext(db),
        federalBudgetCollection(db).findOne({ countryId }, { projection: { lawLevers: 1 } }),
        stateBudgetsCollection(db).findOne(
          { _id: stateId, countryId },
          { projection: { lawLevers: 1 } }
        ),
      ]);
      const lawProspectMult = resolveProspectCostMult(fedBudget?.lawLevers, stateBudget?.lawLevers);
      costAnchor =
        prospectCostAnchor(priorSuccessCount) *
        depositProspectCostMultiplier(cap, resource, era) *
        lawProspectMult;
    }
    const countryCode = COUNTRY_CURRENCY_MAP[countryId] as CurrencyCode | undefined;
    const fxByCurrency = await loadFxRatesByCurrency(db);
    let cashCurrency: CurrencyCode = (fundedClaim?.currencyCode ??
      countryCode ??
      "USD") as CurrencyCode;
    let fxRate = fundedClaim?.treasuryLocalPerAnchor ?? fxByCurrency.get(cashCurrency) ?? 1;
    let treasuryCashContext: Awaited<ReturnType<typeof loadTreasuryCashContext>> = null;
    if (fundedNationalCash && !fundedClaim) {
      treasuryCashContext = await loadTreasuryCashContext(db, turn);
      if (!treasuryCashContext?.treasuryCashLedgerEnabled)
        throw new Error("Funded government prospect requires the enabled Treasury cash ledger");
      cashCurrency = treasuryCashContext.treasuryCurrencies.get(countryId) ?? cashCurrency;
      fxRate = treasuryAnchorValuation({
        countryId,
        currencyCode: cashCurrency,
        preset: treasuryCashContext.preset,
        observedRate: treasuryCashContext.rates.get(cashCurrency) ?? fxByCurrency.get(cashCurrency),
      }).anchorRate;
    }
    let costLocal = fundedClaim?.costLocal ?? Math.round(costAnchor * fxRate);

    if (fundedNationalCash) {
      if (!fundedClaim) {
        fundedSurveyId = new ObjectId(
          createHash("sha256")
            .update(`government-prospect-claim:${turn}:${countryId}:${stateId}:${resource}`)
            .digest("hex")
            .slice(0, 24)
        );
        fundedPaymentKey = `government-prospect:${new ObjectId().toHexString()}`;
        const claim: ProspectingSurvey = {
          _id: fundedSurveyId,
          initiatorType,
          initiatorUserId: actor.userId,
          countryId,
          stateId,
          resource,
          startedTurn: turn,
          completesTurn: turn + prospectDurationTurns((await getEraContext(db)).year),
          costAnchor,
          status: "funding",
          fundingKey: fundedPaymentKey,
          costLocal,
          currencyCode: cashCurrency,
          treasuryLocalPerAnchor: fxRate,
          priorSuccessCount,
          createdAt: now,
          updatedAt: now,
        };
        const priorClaim = await surveysCol.findOne({ _id: fundedSurveyId });
        if (priorClaim?.status === "active") {
          return {
            ok: false,
            status: 409,
            error: "A survey for that resource is already underway here.",
          };
        }
        if (priorClaim?.status === "failed") {
          const restarted = await surveysCol.updateOne(
            { _id: fundedSurveyId, status: "failed" },
            { $set: { ...claim, _id: fundedSurveyId } }
          );
          fundedClaim =
            restarted.matchedCount === 1
              ? claim
              : await surveysCol.findOne({ _id: fundedSurveyId });
        } else if (priorClaim) {
          fundedClaim = priorClaim;
          fundedPaymentKey = priorClaim.fundingKey;
        } else {
          try {
            await surveysCol.insertOne(claim);
            fundedClaim = claim;
          } catch (error) {
            const code =
              typeof error === "object" && error !== null && "code" in error
                ? (error as { code?: unknown }).code
                : undefined;
            if (code !== 11000) throw error;
            fundedClaim = await surveysCol.findOne({ _id: fundedSurveyId });
            fundedPaymentKey = fundedClaim?.fundingKey;
          }
        }
        // The deterministic scope id serializes simultaneous launches, but a
        // losing request may have priced the survey before it observed the
        // winner's frozen claim. Always replace every economic input with the
        // persisted winner's quote before creating or resuming its receipt.
        if (fundedClaim) {
          fundedSurveyId = fundedClaim._id;
          fundedPaymentKey = fundedClaim.fundingKey;
          priorSuccessCount = fundedClaim.priorSuccessCount ?? priorSuccessCount;
          costAnchor = fundedClaim.costAnchor;
          cashCurrency = (fundedClaim.currencyCode as CurrencyCode | undefined) ?? cashCurrency;
          fxRate = fundedClaim.treasuryLocalPerAnchor ?? fxRate;
          costLocal = fundedClaim.costLocal ?? Math.round(costAnchor * fxRate);
        }
      }
      if (!fundedPaymentKey || !fundedSurveyId || !fundedClaim)
        throw new Error("Funded national prospect is missing its frozen receipt claim");
      const survey: ProspectingSurvey = {
        ...fundedClaim,
        status: "active",
        updatedAt: now,
      };
      const valuation = { currencyCode: cashCurrency, localPerAnchor: fxRate };
      const resetTargets =
        treasuryCashContext?.resetTreasuryTargets ??
        (await loadResetTreasuryCashTargets(db, [countryId]));
      const treasuryTarget = cashDebitLegTarget(resetTargets, countryId, { countryId }, costLocal);
      const transition: BankingTransition = {
        key: fundedPaymentKey,
        kind: "government_prospect_funding",
        turn,
        currency: cashCurrency,
        legs: [
          {
            kind: "debit",
            amount: costLocal,
            valuation,
            collection: treasuryTarget.collection,
            filter: treasuryTarget.filter,
            path: treasuryTarget.path,
            note: "Pay the national prospecting cost from spendable Treasury cash",
          },
          {
            kind: "burn",
            amount: costLocal,
            valuation,
            note: "Settle the prospecting expense outside government cash",
          },
        ],
        projections: [
          {
            collection: "federalBudget",
            filter: { countryId },
            update: { $inc: { treasuryBalance: -costLocal }, $set: { updatedAt: now } },
            note: "Record the funded prospecting expense in signed fiscal-position analytics",
          },
          {
            collection: "prospectingSurveys",
            filter: { _id: fundedSurveyId, status: "funding", fundingKey: fundedPaymentKey },
            update: { $set: { status: "active", updatedAt: now } },
            note: "Activate the survey funded by this Treasury receipt",
          },
        ],
        event: {
          kind: "monetary.executed",
          command: "extraction.prospecting.launch",
          subjectType: "government",
          subjectId: countryId,
          amount: costLocal,
          meta: {
            stateId,
            resource,
            level,
            costAnchor,
            costLocal,
            currencyCode: cashCurrency,
            priorSuccessCount,
            treasuryLocalPerAnchor: fxRate,
            surveyId: fundedSurveyId.toHexString(),
          },
        },
      };
      const settled = await settleTransition(db, transition);
      if (settled.status === "rejected") {
        await surveysCol.updateOne(
          { _id: fundedSurveyId, status: "funding", fundingKey: fundedPaymentKey },
          { $set: { status: "failed", resolvedTurn: turn, updatedAt: now } }
        );
        return {
          ok: false,
          status: 402,
          error: settled.error ?? "Insufficient funded Treasury cash.",
        };
      }
      if ((settled.status !== "applied" && settled.status !== "replayed") || settled.error)
        throw new Error(settled.error ?? "Funded government prospect receipt is incomplete");
      await emitTx(db, {
        type: "govt_prospecting_cost",
        turn,
        createdAt: now,
        subjectType: "government",
        countryId,
        subjectName: countryId,
        amount: -costLocal,
        currencyCode: cashCurrency,
        anchorAmount: -costAnchor,
        meta: { stateId, resource, level, countryId },
      });
      return {
        ok: true,
        status: 200,
        survey: { ...survey, status: "active" },
        costs: { costAnchor, costLocal, currencyCode: cashCurrency, priorSuccessCount },
      };
    }

    if (level === "national") {
      // NO pre-check. `treasuryBalance` is the SIGNED national cash position,
      // separate from the bond-ledger `debt.principal`, so a `balance < cost`
      // guard refused every survey for a country already in a cash hole.
      // `spendFromTreasury` borrows by splitting into fromSurplus and addedToDebt.
      await spendFromTreasury(db, countryId, costLocal);
    } else {
      // Spend 1 gubernatorial action point atomically.
      const apSpend = await governorOfficeStateCollection(db).updateOne(
        { countryId, stateId, gubernatorialActions: { $gte: 1 } },
        { $inc: { gubernatorialActions: -1 }, $set: { updatedAt: now } }
      );
      if (apSpend.modifiedCount === 0) {
        return { ok: false, status: 402, error: "Insufficient office action points." };
      }
      // Book the spend to the persistent state-budget prospecting line so it
      // survives the annual fiscal recompute (mirror of revenue.resourceRoyalties).
      const booked = await stateBudgetsCollection(db).updateOne(
        { _id: stateId, countryId },
        {
          $inc: { "spending.resourceProspecting": costLocal, "spending.total": costLocal },
          $set: { updatedAt: now },
        }
      );
      if (booked.matchedCount !== 1)
        return { ok: false, status: 409, error: "Regional budget changed. Refresh and try again." };
    }

    await emitTx(db, {
      type: "govt_prospecting_cost",
      turn,
      createdAt: now,
      subjectType: "government",
      // countryId only for NATIONAL surveys: the ledger's government account is
      // backed by federalBudget.treasuryBalance (balanceSnapshot.ts), which only
      // the national spendFromTreasury path moves. A state-level survey spends
      // AP + a state-budget line (not ledger-backed), so its row stays in the
      // audit log but is not derived (subjectAccount returns null without
      // countryId) — booking it against the national account would drift the
      // government stock check.
      ...(level === "national" ? { countryId } : {}),
      subjectName: level === "national" ? countryId : stateId,
      amount: -costLocal,
      currencyCode: (countryCode ?? "USD") as CurrencyCode,
      anchorAmount: -costAnchor,
      meta: { stateId, resource, level, countryId },
    });

    const survey: ProspectingSurvey = {
      _id: undefined as never,
      initiatorType,
      initiatorUserId: actor.userId,
      countryId,
      stateId,
      resource,
      startedTurn: turn,
      // Era-scaled: a 1953 survey is paper seismic read over seasons, not a
      // digitally-processed one. Stamped at LAUNCH so a survey already in the
      // ground keeps the duration it was sold with, even if the clock rolls
      // into a new era before it resolves.
      completesTurn: turn + prospectDurationTurns((await getEraContext(db)).year),
      costAnchor,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    const insert = await surveysCol.insertOne(survey);
    survey._id = insert.insertedId;

    return {
      ok: true,
      status: 200,
      survey,
      costs: { costAnchor, costLocal, currencyCode: countryCode ?? "USD", priorSuccessCount },
    };
  });
}
