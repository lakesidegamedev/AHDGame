import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
/**
 * A7 part 2 service: filing a listing petition, deciding one, and letting the
 * deadline decide the ones nobody answered.
 *
 * The committee is the SAME seat that rules on merger review, resolved through
 * the same `resolveMergerAuthority` query rather than a parallel copy. Two
 * resolvers would eventually disagree about who holds a country's commercial
 * discretion, and the whole point of the seat is that it is one person.
 */

import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CountryId } from "@/lib/constants/countries";
import type {
  IndexListingPetition,
  IndexListingPetitionStatus,
} from "@/lib/db/types/indexListingPetition";
import { resolveMergerAuthority } from "@/lib/corporations/mergerReview/authority";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  atomicallyDebitCorpLiquidCapital,
  refundCharacterCash,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { creditTreasuryProceedsFromAnchor } from "@/lib/nationalization/treasury";
import { loadTreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import { cashCreditLegTarget } from "@/lib/resetFinance/treasuryTarget";
import { settleTransition } from "@/lib/banking/settlementJournal";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { applyListingStandards, isMateriallyInsolvent } from "../listingStandards";
import type { IndexFundCandidate } from "../constituents";
import { isEligibleIndexFundConstituent } from "../constituents";
import {
  decidePetitionAutomatically,
  isWaiverActive,
  PETITION_DECISION_TURNS,
  WAIVER_TURNS,
} from "./rules";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexListingPetitionsCollection } from "@/lib/db/repositories/indexListingPetitions";

export const INDEX_LISTING_PETITIONS = "indexListingPetitions";

/** Corporations holding a waiver the listing screen must honour this turn. */
export async function loadActiveWaiverIds(db: Db, currentTurn: number): Promise<Set<string>> {
  const granted = await indexListingPetitionsCollection<IndexListingPetition>(db)
    .find(
      { status: "granted", waiverUntilTurn: { $gte: currentTurn } },
      { projection: { corporationId: 1 } }
    )
    .toArray();
  return new Set(granted.map((p) => p.corporationId.toString()));
}

export async function findPendingPetition(
  db: Db,
  corporationId: ObjectId
): Promise<IndexListingPetition | null> {
  return indexListingPetitionsCollection<IndexListingPetition>(db).findOne({
    corporationId,
    status: "pending",
  });
}

export async function findActiveWaiver(
  db: Db,
  corporationId: ObjectId,
  currentTurn: number
): Promise<IndexListingPetition | null> {
  return indexListingPetitionsCollection<IndexListingPetition>(db).findOne({
    corporationId,
    status: "granted",
    waiverUntilTurn: { $gte: currentTurn },
  });
}

export type FilePetitionResult =
  { ok: true; petition: IndexListingPetition } | { ok: false; error: string; status: number };

/**
 * File a petition and pay the lobbying contribution.
 *
 * The money is spent on filing and never refunded on a refusal. Lobbying buys
 * attention, not an outcome, and a contribution that came back when the answer
 * was no would be a free option rather than a political act.
 *
 * When a character holds the seat the money reaches them personally, which is
 * what makes the record worth reading. When the seat is NPP-held or vacant
 * there is no person to pay, so it goes to the country treasury: the spend still
 * happens and still counts toward the automatic rule, but nobody pockets it.
 */
export async function fileListingPetition(opts: {
  db: Db;
  corporation: Corporation;
  filedByCharacterId: ObjectId;
  contributionAnchor: number;
  currentTurn: number;
  currentYear: number | null;
}): Promise<FilePetitionResult> {
  return withAtomicResult(opts.db, async (db): Promise<FilePetitionResult> => {
    const { filedByCharacterId, contributionAnchor, currentTurn } = opts;
    const refusal = await fenceEconomicTurn(db);
    if (refusal) return refusal;
    const state = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    if (state?.currentTurn !== currentTurn)
      return { ok: false, status: 409, error: "The game advanced; refresh before filing" };
    const corporation = await corporationsCollection(db).findOne({
      _id: opts.corporation._id,
      ceoId: filedByCharacterId,
    });
    if (!corporation)
      return { ok: false, status: 403, error: "Only the current CEO may file a petition" };

    if (!Number.isFinite(contributionAnchor) || contributionAnchor <= 0) {
      return { ok: false, error: "Contribution must be a positive amount", status: 400 };
    }
    if (corporation.isPrivate) {
      return {
        ok: false,
        error: "A private corporation has no index membership to petition for",
        status: 400,
      };
    }

    const existing = await findPendingPetition(db, corporation._id);
    if (existing) {
      return {
        ok: false,
        error: "This corporation already has a petition before the committee",
        status: 409,
      };
    }
    const waiver = await findActiveWaiver(db, corporation._id, currentTurn);
    if (waiver) {
      return { ok: false, error: "This corporation already holds a listing waiver", status: 409 };
    }

    const authority = await resolveMergerAuthority(
      db,
      corporation.countryId as string,
      opts.currentYear
    );
    if (!authority) {
      return {
        ok: false,
        error: "This country has no index committee, so there is nobody to petition",
        status: 400,
      };
    }

    // The contribution is set in anchor terms, so every corporation pays the same
    // value: charge it in the corporation's own currency at its rate.
    const feeCurrency = (corporation.liquidCurrencyCode ?? "USD") as CurrencyCode;
    const corpFx = await getCorpFxRate(db, corporation);
    const feeLocal = Math.round(anchorToCorpLiquidCapital(contributionAnchor, corporation, corpFx));
    // With the Treasury cash ledger on, a positive Treasury credit must be one
    // half of a paired transition. Paying a vacant seat's contribution through
    // the plain credit threw after the corporation was already charged, so the
    // money left the corporation and never reached the Treasury. That branch
    // now debits and credits in one settlement instead of debiting up front.
    const treasuryCash = authority.holderCharacterId
      ? null
      : await loadTreasuryCashContext(db, currentTurn);
    const fundedTreasury = !!treasuryCash?.treasuryCashLedgerEnabled;
    if (!fundedTreasury) {
      const debit = await atomicallyDebitCorpLiquidCapital(db, corporation._id, feeLocal);
      if (!debit.ok) return { ok: false, error: debit.error, status: 400 };
    }

    const now = new Date();
    const petition: IndexListingPetition = {
      _id: new ObjectId(),
      corporationId: corporation._id,
      countryId: corporation.countryId as CountryId,
      filedByCharacterId,
      filedAtTurn: currentTurn,
      deadlineAtTurn: currentTurn + PETITION_DECISION_TURNS,
      seatId: authority.seatId,
      seatName: authority.seatName,
      contributionAnchor,
      ...(authority.holderCharacterId
        ? { contributionRecipientCharacterId: authority.holderCharacterId }
        : {}),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };

    try {
      await indexListingPetitionsCollection<IndexListingPetition>(db).insertOne(petition);
    } catch (e) {
      // The debit already happened, so put it back rather than leaving the corp
      // out of pocket for a petition that does not exist.
      if (!fundedTreasury) await refundCorpLiquidCapital(db, corporation._id, feeLocal);
      throw e;
    }

    // Credit through the same helpers every other money movement uses, so the
    // forex-aware balance field and the treasury account stay single-sourced.
    // What the treasury actually received, in its own currency, when nobody holds
    // the seat. Witnessed by the treasury writer; the row below keeps the record.
    let treasuryCredit: { amount: number; currencyCode: CurrencyCode } | null = null;
    if (authority.holderCharacterId) {
      await refundCharacterCash(
        db,
        authority.holderCharacterId,
        feeCurrency,
        feeLocal,
        await isForexEnabled()
      );
    } else if (fundedTreasury && treasuryCash) {
      const countryId = corporation.countryId as CountryId;
      const treasuryCurrency =
        treasuryCash.treasuryCurrencies.get(countryId) ??
        (COUNTRY_CURRENCY_MAP[countryId] as CurrencyCode | undefined) ??
        "USD";
      const treasuryRate = treasuryAnchorValuation({
        countryId,
        currencyCode: treasuryCurrency,
        preset: treasuryCash.preset,
        observedRate: treasuryCash.rates.get(treasuryCurrency),
      }).anchorRate;
      const treasuryLocal = Math.round((feeLocal / corpFx) * treasuryRate);
      const treasuryCreditTarget = cashCreditLegTarget(
        treasuryCash.resetTreasuryTargets,
        countryId,
        { countryId }
      );
      const transition: BankingTransition = {
        key: `index-listing-petition:${petition._id.toString()}`,
        kind: "index_listing_lobbying",
        turn: currentTurn,
        currency: feeCurrency,
        legs: [
          {
            kind: "debit",
            amount: feeLocal,
            valuation: { currencyCode: feeCurrency, localPerAnchor: corpFx },
            collection: "corporations",
            filter: { _id: corporation._id, liquidCapital: { $gte: feeLocal } },
            path: "liquidCapital",
            note: "Pay the listing petition contribution from the corporation",
          },
          {
            kind: "credit",
            amount: treasuryLocal,
            valuation: { currencyCode: treasuryCurrency, localPerAnchor: treasuryRate },
            collection: treasuryCreditTarget.collection,
            filter: treasuryCreditTarget.filter,
            path: treasuryCreditTarget.path,
            note: "Deliver a vacant seat's petition contribution into national Treasury cash",
          },
        ],
        projections: [
          {
            collection: "federalBudget",
            filter: { countryId },
            update: { $inc: { treasuryBalance: treasuryLocal }, $set: { updatedAt: now } },
            note: "Record the funded petition contribution in signed fiscal-position analytics",
          },
        ],
        event: {
          kind: "monetary.executed",
          command: "indexFunds.petition.contribution",
          subjectType: "corporation",
          subjectId: corporation._id.toString(),
          amount: feeLocal,
          meta: {
            petitionId: petition._id.toString(),
            sourceCurrency: feeCurrency,
            destinationCurrency: treasuryCurrency,
            sourceLocalPerAnchor: corpFx,
            destinationLocalPerAnchor: treasuryRate,
          },
        },
      };
      const settled = await settleTransition(db, transition);
      if (settled.status !== "applied" && settled.status !== "replayed") {
        // Nothing was charged when the settlement refused, so the petition goes too.
        if (settled.status === "rejected") {
          await indexListingPetitionsCollection<IndexListingPetition>(db).deleteOne({
            _id: petition._id,
          });
          return {
            ok: false,
            status: 400,
            error: insufficientCapitalMessage(
              "The contribution",
              feeLocal,
              corporation.liquidCapital ?? 0,
              feeCurrency
            ),
          };
        }
        throw new Error(settled.error ?? "Funded petition contribution is incomplete");
      }
      treasuryCredit = { amount: treasuryLocal, currencyCode: treasuryCurrency };
    } else {
      // `contributionAnchor` is in ₳; `creditTreasuryProceeds` expects the
      // country's own units, so crediting it raw banked an unconverted figure
      // for every non-anchor currency (same unit confusion).
      const countryId = corporation.countryId as CountryId;
      const credited = await creditTreasuryProceedsFromAnchor(
        db,
        countryId,
        contributionAnchor,
        now,
        {
          flow: "index_listing_lobbying",
        }
      );
      treasuryCredit = {
        amount: credited,
        currencyCode: (COUNTRY_CURRENCY_MAP[countryId] ?? "USD") as CurrencyCode,
      };
    }

    // Both legs, so the ledger nets to zero: the corporation pays and either the
    // officeholder or the treasury receives. A one-sided lobbying debit would
    // read as money destroyed.
    await emitTx(db, {
      type: "index_listing_lobbying",
      turn: currentTurn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: corporation._id,
      subjectName: corporation.name,
      amount: -feeLocal,
      currencyCode: feeCurrency,
      counterpartyType: authority.holderCharacterId ? "character" : "government",
      ...(authority.holderCharacterId ? { counterpartyId: authority.holderCharacterId } : {}),
      counterpartyName: authority.holderName ?? authority.seatName,
      meta: {
        petitionId: petition._id.toString(),
        seatId: authority.seatId,
        seatName: authority.seatName,
      },
    });
    await emitTx(db, {
      type: "index_listing_lobbying",
      turn: currentTurn,
      createdAt: now,
      ...(authority.holderCharacterId
        ? {
            subjectType: "character" as const,
            subjectId: authority.holderCharacterId,
            subjectName: authority.holderName ?? authority.seatName,
          }
        : {
            subjectType: "government" as const,
            countryId: corporation.countryId as string,
            subjectName: `${corporation.countryId} Treasury`,
          }),
      // The treasury row records what the treasury received, in its own currency.
      amount: treasuryCredit?.amount ?? feeLocal,
      currencyCode: treasuryCredit?.currencyCode ?? feeCurrency,
      counterpartyType: "corporation",
      counterpartyId: corporation._id,
      counterpartyName: corporation.name,
      meta: {
        petitionId: petition._id.toString(),
        seatId: authority.seatId,
        seatName: authority.seatName,
        ...(treasuryCredit ? { ledgerOwnedByWitness: true } : {}),
      },
    });

    return { ok: true, petition };
  });
}

/**
 * Measure the petitioner against the standards as they stand right now.
 *
 * Deliberately re-measured at decision time rather than snapshotted at filing:
 * a corporation that fixed its float while the petition sat should not be
 * granted a waiver it no longer needs, and one that got worse should not be
 * judged on how it looked twelve turns ago.
 */
/** Market cap in ₳: share price and shares are in the corp's home currency. */
export async function marketCapInAnchor(
  db: Db,
  corp: Pick<Corporation, "sharePrice" | "totalShares" | "liquidCurrencyCode" | "countryId">,
  rates?: Map<string, Promise<number>>
): Promise<number> {
  const local = (corp.sharePrice ?? 0) * (corp.totalShares ?? 0);
  return corpLiquidCapitalToAnchor(local, corp, await cachedCorpFxRate(db, corp, rates));
}

/** One rate read per currency when a caller values a whole pool. */
function cachedCorpFxRate(
  db: Db,
  corp: Pick<Corporation, "liquidCurrencyCode" | "countryId">,
  rates?: Map<string, Promise<number>>
): Promise<number> {
  if (!rates) return getCorpFxRate(db, corp);
  const key = resolveCorpLiquidCurrencyCode(corp) ?? "";
  let rate = rates.get(key);
  if (!rate) {
    rate = getCorpFxRate(db, corp);
    rates.set(key, rate);
  }
  return rate;
}

export async function measurePetitioner(
  db: Db,
  petition: IndexListingPetition
): Promise<{
  marketCapAnchor: number;
  worstShortfallRatio: number | null;
  hasUnwaivableFailure: boolean;
} | null> {
  const corps = await corporationsCollection(db)
    .find<IndexFundCandidate>(
      { countryId: petition.countryId, isPrivate: { $ne: true } },
      {
        projection: {
          _id: 1,
          countryId: 1,
          type: 1,
          secondaryType: 1,
          sharePrice: 1,
          totalShares: 1,
          liquidCurrencyCode: 1,
          countryOwnerId: 1,
          isPrivate: 1,
          hiddenFromExchange: 1,
          publicFloat: 1,
          liquidCapital: 1,
        },
      }
    )
    .toArray();

  // The pool is that country's broad index: the same peers the size bar would
  // be measured against if a fund rebalanced this turn.
  const pool = corps.filter((c) =>
    isEligibleIndexFundConstituent(c, {
      scope: "country",
      kind: "broad",
      countryId: petition.countryId,
    })
  );

  const rates = new Map<string, Promise<number>>();
  const poolCapsAnchor = await Promise.all(pool.map((c) => marketCapInAnchor(db, c, rates)));
  const verdicts = applyListingStandards(
    pool.map((c, i) => ({
      corporationId: c._id.toString(),
      marketCapAnchor: poolCapsAnchor[i],
      freeFloatRatio:
        c.publicFloat !== undefined && (c.totalShares ?? 0) > 0
          ? c.publicFloat / (c.totalShares as number)
          : undefined,
      insolvent: isMateriallyInsolvent(c.liquidCapital, (c.sharePrice ?? 0) * (c.totalShares ?? 0)),
    }))
  );

  const key = petition.corporationId.toString();
  const verdict = verdicts.find((v) => v.corporationId === key);
  const corp = pool.find((c) => c._id.toString() === key);
  if (!verdict || !corp) return null;

  return {
    marketCapAnchor: await marketCapInAnchor(db, corp, rates),
    worstShortfallRatio: verdict.worstShortfallRatio,
    hasUnwaivableFailure: verdict.failures.includes("insolvent"),
  };
}

async function closePetition(
  db: Db,
  petition: IndexListingPetition,
  outcome: {
    status: IndexListingPetitionStatus;
    currentTurn: number;
    decidedByCharacterId?: ObjectId;
    decidedAutomatically?: boolean;
  }
): Promise<void> {
  const now = new Date();
  await indexListingPetitionsCollection<IndexListingPetition>(db).updateOne(
    { _id: petition._id, status: "pending" },
    {
      $set: {
        status: outcome.status,
        decidedAtTurn: outcome.currentTurn,
        ...(outcome.decidedByCharacterId
          ? { decidedByCharacterId: outcome.decidedByCharacterId }
          : {}),
        ...(outcome.decidedAutomatically ? { decidedAutomatically: true } : {}),
        ...(outcome.status === "granted"
          ? { waiverUntilTurn: outcome.currentTurn + WAIVER_TURNS }
          : {}),
        updatedAt: now,
      },
    }
  );
}

/** A seated officeholder rules on a petition. */
export async function decideListingPetition(opts: {
  db: Db;
  petition: IndexListingPetition;
  decidedByCharacterId: ObjectId;
  grant: boolean;
  currentTurn: number;
}): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  if (opts.petition.status !== "pending") {
    return { ok: false, error: "This petition has already been decided", status: 409 };
  }

  if (opts.grant) {
    // The officeholder's discretion runs over the waivable bars and stops at
    // solvency, exactly as the automatic rule does. A committee cannot vote a
    // corporation solvent.
    const measured = await measurePetitioner(opts.db, opts.petition);
    if (measured?.hasUnwaivableFailure) {
      return {
        ok: false,
        error: "An insolvent corporation cannot be granted a listing waiver",
        status: 400,
      };
    }
  }

  await closePetition(opts.db, opts.petition, {
    status: opts.grant ? "granted" : "refused",
    currentTurn: opts.currentTurn,
    decidedByCharacterId: opts.decidedByCharacterId,
  });
  return { ok: true };
}

/**
 * Let the deadline decide everything nobody answered.
 *
 * Runs in the index-fund turn phase, before the rebalance, so a waiver granted
 * this turn is honoured by this turn's screen rather than the next one.
 */
export async function resolveDueListingPetitions(
  db: Db,
  currentTurn: number
): Promise<{ granted: number; refused: number }> {
  const due = await indexListingPetitionsCollection<IndexListingPetition>(db)
    .find({ status: "pending", deadlineAtTurn: { $lte: currentTurn } })
    .toArray();

  let granted = 0;
  let refused = 0;

  for (const petition of due) {
    const measured = await measurePetitioner(db, petition);
    const decision = decidePetitionAutomatically({
      contributionAnchor: petition.contributionAnchor,
      marketCapAnchor: measured?.marketCapAnchor ?? 0,
      // A petitioner that has left the candidate pool entirely (went private,
      // delisted) is not failing a measurable bar, so there is nothing to waive.
      worstShortfallRatio: measured?.worstShortfallRatio ?? null,
      hasUnwaivableFailure: measured?.hasUnwaivableFailure ?? false,
    });

    await closePetition(db, petition, {
      status: decision.granted ? "granted" : "refused",
      currentTurn,
      decidedAutomatically: true,
    });

    if (decision.granted) granted += 1;
    else refused += 1;
  }

  return { granted, refused };
}

export { isWaiverActive };
