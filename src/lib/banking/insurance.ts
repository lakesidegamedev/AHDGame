/**
 * Deposit insurance: era-anchored insured cap, risk-weighted premiums, and
 * failed-bank depositor resolution with a Treasury backstop.
 *
 * Failure resolution itself lives in `depositBookReturn.ts`, which every way a
 * deposit book can end now shares. What stays here is the premium machinery,
 * the insured cap, the fund, and the failure-specific wrapper.
 *
 * Money model, in one line: the household deposit book is cash and must be
 * returned as cash, funded from the bank, then the fund, then the treasury;
 * player savings are a pointer and are returned by flipping the pointer.
 */

import type { Db, ObjectId } from "mongodb";
import type { DepositInsuranceFund } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  depositBookReturnKey,
  freezeAccountsAt,
  returnDepositBook,
} from "@/lib/banking/depositBookReturn";
import { resumeSettlement } from "@/lib/banking/settlementJournal";
import { lifecycleStage } from "@/lib/banking/rules/lifecycle";
import {
  getGdpAnchorRate,
  loadWorldEraUnitScale,
  loadWorldPreset,
} from "@/lib/currency/gdpAnchorRate";

export {
  INSURED_CAP_REFERENCE_USD,
  BASE_PREMIUM_ANNUAL,
  computeEvidenceBasedPremiumAnnualRate,
  computeInsurancePremium,
  sumInsuredPlayerDeposits,
  computeReserveRatioActual,
} from "@/lib/banking/rules/insurance";
import { insuredCapForWorld } from "@/lib/banking/rules/insurance";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { depositInsuranceFundsCollection } from "@/lib/db/repositories/depositInsuranceFunds";

/** Federal budget spending.byCategory key for Treasury insurance backstop. */
export { DEPOSIT_INSURANCE_SPENDING_KEY } from "@/lib/banking/depositBookReturn";

export type ResolveFailedBankDepositorsResult = {
  resolved: boolean;
  /** Player depositors whose holder was flipped (0 when skipped). */
  depositorsResolved: number;
  /** Fund balance drawn + Treasury backstop used to re-back totalKept. */
  insurancePaid: number;
  /** Total face value haircut applied to player excess above the cap. */
  haircutsApplied: number;
  /** Recovery pool extracted from the failed corp. */
  recoveryUsed: number;
  /** Treasury backstop portion of insurancePaid. */
  treasuryBackstop: number;
  /** NPC deposits returned to externalBroadMoney. */
  npcReturned: number;
  /** Set when the waterfall could not settle; the estate stays `resolving` for recovery. */
  error?: string;
};

/**
 * Insured deposit cap in `currency` face value.
 *
 * Base is {@link INSURED_CAP_REFERENCE_USD} in USD-1953 reference terms,
 * deflated by the world's era unit scale, then converted via
 * {@link getGdpAnchorRate} (local = anchor / rate). Same path as charter capital.
 */
export async function getInsuredCap(
  db: Db,
  currency: CurrencyCode,
  insuranceMult = 1
): Promise<number> {
  const [eraUnitScale, preset] = await Promise.all([
    loadWorldEraUnitScale(db),
    loadWorldPreset(db),
  ]);
  return insuredCapForWorld(
    eraUnitScale,
    getGdpAnchorRate(getCountryIdForCurrency(currency), preset),
    insuranceMult
  );
}

/** Resolve the world's cap inputs once for the whole currency cohort. */
export async function getInsuredCaps(
  db: Db,
  currencies: readonly CurrencyCode[],
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<Map<CurrencyCode, number>> {
  if (currencies.length === 0) return new Map();
  const [eraUnitScale, preset] = await Promise.all([
    loadWorldEraUnitScale(db),
    loadWorldPreset(db),
  ]);
  return new Map(
    currencies.map((currency) => {
      const countryId = getCountryIdForCurrency(currency);
      const insuranceMult = lawLever(lawLeversByCountry?.get(countryId), "depositInsuranceMult");
      return [
        currency,
        insuredCapForWorld(eraUnitScale, getGdpAnchorRate(countryId, preset), insuranceMult),
      ];
    })
  );
}

function initialFund(currency: CurrencyCode, insuredCap: number): DepositInsuranceFund {
  return {
    _id: currency,
    balance: 0,
    insuredCap,
    premiumsCollectedLifetime: 0,
    payoutsLifetime: 0,
    treasuryBackstopLifetime: 0,
    insuredDepositExposureTurnsLifetime: 0,
    measuredGrossClaimsSincePricingStart: 0,
    measuredRecoveriesSincePricingStart: 0,
    measuredPaidClaimsSincePricingStart: 0,
  };
}

/** Preserve existing funds and initialize all missing currencies in one batch. */
export async function ensureFunds(
  db: Db,
  caps: ReadonlyMap<CurrencyCode, number>
): Promise<Map<CurrencyCode, DepositInsuranceFund>> {
  if (caps.size === 0) return new Map();
  const col = depositInsuranceFundsCollection(db);
  const currencies = [...caps.keys()];
  const funds = await col.find({ _id: { $in: currencies } }).toArray();
  const byId = new Map(funds.map((fund) => [fund._id, fund]));
  const missing = currencies.filter((currency) => !byId.has(currency));
  if (missing.length) {
    await col.bulkWrite(
      missing.map((currency) => {
        const { _id, ...fields } = initialFund(currency, caps.get(currency)!);
        return { updateOne: { filter: { _id }, update: { $setOnInsert: fields }, upsert: true } };
      }),
      { ordered: false }
    );
    const inserted = await col.find({ _id: { $in: missing } }).toArray();
    for (const fund of inserted) byId.set(fund._id, fund);
    for (const currency of missing)
      if (!byId.has(currency)) byId.set(currency, initialFund(currency, caps.get(currency)!));
  }
  return byId;
}

/**
 * Upsert the currency's deposit insurance fund. Sets era-anchored insuredCap
 * only on first touch ($setOnInsert).
 */
export async function ensureFund(
  db: Db,
  currency: CurrencyCode,
  insuranceMult = 1
): Promise<DepositInsuranceFund> {
  const insuredCap = await getInsuredCap(db, currency, insuranceMult);
  const col = depositInsuranceFundsCollection(db);
  const { _id, ...fields } = initialFund(currency, insuredCap);
  await col.updateOne({ _id }, { $setOnInsert: fields }, { upsert: true });
  const doc = await col.findOne({ _id: currency });
  if (doc) return doc;
  // Driver/mocks that do not materialize upserts still get a usable shape.
  return initialFund(currency, insuredCap);
}

/**
 * Resolve a failed bank's deposit book.
 *
 * The whole waterfall now lives in `depositBookReturn.ts`, which is the single
 * path shared with revocation, admin unwind and a charter switch away from
 * deposit taking. This wrapper keeps the failure-specific claim (the
 * `depositorsResolvedTurn` stamp) and the failure-specific reporting.
 *
 * ## What changed for players, and why
 *
 * The old resolution haircut player savings and then had the insurance fund pay
 * for the balances it did not haircut. Player savings are a POINTER: the money
 * never left the character, so the haircut destroyed money that the bank had
 * never received and the insurance payment created money that reached nobody.
 * Neither leg had a counterparty, which is the disease this release is treating.
 *
 * A failed bank now costs a player depositor the yield and the counterparty,
 * not the principal, and deposit insurance stands behind the household book,
 * which is the part that is actually made of cash.
 */
export async function resolveFailedBankDepositors(
  db: Db,
  corporationId: ObjectId,
  turn: number,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<ResolveFailedBankDepositorsResult> {
  const empty: ResolveFailedBankDepositorsResult = {
    resolved: false,
    depositorsResolved: 0,
    insurancePaid: 0,
    haircutsApplied: 0,
    recoveryUsed: 0,
    treasuryBackstop: 0,
    npcReturned: 0,
  };

  // Claim first: on a database with no transactions the only safe order is to
  // make a concurrent attempt a no-op BEFORE any money moves. The claim is the
  // resolution stamp, not the settlement stamp: it moves the charter into the
  // `resolving` stage, where nothing is admitted but recovery, and the
  // settlement stamp lands with the waterfall's own projections. So an estate
  // that crashed between claim and settlement is visible as `resolving`, is
  // picked up again by the sweep, and finishes under the SAME idempotency key
  // (the claim turn), which is what makes the retry a completion rather than
  // a second payout.
  const now = new Date();
  const claimed = await corporationsCollection(db).findOneAndUpdate(
    {
      _id: corporationId,
      "bankCharter.status": "failed",
      "bankCharter.resolutionClaimedTurn": { $exists: false },
      bankConstructionFunding: { $exists: false },
      bankPrimaryFunding: { $exists: false },
      $or: [
        { "bankCharter.depositorsResolvedTurn": { $exists: false } },
        { "bankCharter.depositorsResolvedTurn": null },
      ],
    },
    { $set: { "bankCharter.resolutionClaimedTurn": turn, updatedAt: now } },
    { returnDocument: "after" }
  );
  let charter = claimed?.bankCharter ?? null;
  let recovering = false;
  if (!charter) {
    // Not ours to claim. Either another attempt holds it, or it is already
    // settled, or it was claimed earlier and never settled. Only the last is
    // ours: read it back and decide by stage.
    const current = await corporationsCollection(db).findOne(
      { _id: corporationId },
      { projection: { bankCharter: 1 } }
    );
    const stage = lifecycleStage(current?.bankCharter);
    const claimedOn = current?.bankCharter?.resolutionClaimedTurn;
    // Recovery is for an estate claimed on an EARLIER turn. One claimed this
    // turn is in flight in another attempt (the sweep runs once per turn),
    // and running the waterfall beside it would only race it for the key.
    if (
      stage !== "resolving" ||
      current?.bankCharter?.status !== "failed" ||
      typeof claimedOn !== "number" ||
      claimedOn >= turn
    ) {
      return empty;
    }
    charter = current.bankCharter;
    recovering = true;
  }
  const claimTurn = charter.resolutionClaimedTurn ?? turn;
  const currency = charter.currency as CurrencyCode;

  // Freeze before the waterfall. Idempotent, so recovery freezes nothing new.
  await freezeAccountsAt(db, corporationId.toString(), currency, now);
  const insuranceMult = lawLever(
    lawLeversByCountry?.get(getCountryIdForCurrency(currency)),
    "depositInsuranceMult"
  );
  await ensureFund(db, currency, insuranceMult);

  if (recovering) {
    // Whatever the earlier attempt left half-done is finished from its own
    // record first: legs that did not land, then projections. Only then does
    // the waterfall run again, as a replay that releases the accounts.
    const resumed = await resumeSettlement(
      db,
      depositBookReturnKey(corporationId, "failure", claimTurn)
    );
    if (resumed.status === "partial") {
      return { ...empty, error: resumed.error ?? "resolution could not be resumed" };
    }
  }
  const result = await returnDepositBook(db, corporationId, {
    cause: "failure",
    turn: claimTurn,
    effectsTurn: turn,
    // A failed bank's shareholders are last in line and, by definition of
    // failure, there is nothing left for them. Never release a residual here.
    releaseResidualToOwner: false,
  });
  if (result.error) {
    // Claimed, frozen, not settled: the sweep finds it again next turn as
    // `resolving`, and recovery runs this same function to completion.
    return { ...empty, error: result.error };
  }
  if (recovering && !result.returned) {
    // The money moved on the earlier attempt; the release just ran. Report
    // the recovery without inventing amounts.
    return { ...empty, resolved: true, depositorsResolved: result.depositorsFlipped };
  }

  for (const source of ["insurance", "treasury"] as const) {
    const amount = source === "insurance" ? result.fromInsuranceFund : result.fromTreasury;
    if (!(amount > 0)) continue;
    await emitTx(db, {
      type: "bank_insurance_payout",
      turn: claimTurn,
      createdAt: new Date(),
      subjectType: source === "insurance" ? "system" : "government",
      ...(source === "treasury" ? { countryId: getCountryIdForCurrency(currency) } : {}),
      subjectName:
        source === "insurance"
          ? `${currency} deposit insurance fund`
          : `${currency} Treasury backstop`,
      amount: -amount,
      currencyCode: currency,
      counterpartyType: "system",
      counterpartyName: "Household depositors",
      meta: {
        kind: "fund_payout",
        bankCorporationId: corporationId.toString(),
        treasuryBackstop: source === "treasury" ? amount : 0,
        source: source === "insurance" ? "insurance_fund" : "treasury_backstop",
        ...(source === "insurance"
          ? { collection: "depositInsuranceFunds", cashPath: "balance" }
          : {}),
      },
    });
  }

  return {
    resolved: true,
    depositorsResolved: result.depositorsFlipped,
    insurancePaid: result.fromInsuranceFund + result.fromTreasury,
    // Player principal is never haircut on this path. Kept in the result shape
    // so callers and dashboards that read it do not have to change.
    haircutsApplied: 0,
    recoveryUsed: result.fromBankCash,
    treasuryBackstop: result.fromTreasury,
    npcReturned: result.npcReturned,
  };
}
