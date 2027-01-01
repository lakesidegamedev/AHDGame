import { bankMayManageFunds } from "@/lib/indexFunds/sponsorship/rules/eligibility";
/**
 * Bank charters require a financial sector, legal charter type and posted capital.
 * loadCharterCapitalRequirements quotes capital for the world's era and currency;
 * issueCharter rechecks eligibility before debiting the corporation's treasury.
 */
import { ObjectId, type Db } from "mongodb";
import type { BankCharter, BankCharterType } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { CORPORATION_FOUNDING_COST } from "@/lib/constants/corporations";
import { getGdpAnchorRate, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { settleAtomicDocumentTransition } from "./atomicDocumentSettlement";
import { oid } from "./rules/boundary";
import { archiveCharter } from "@/lib/banking/charterHistory";
import { loanCharterEpochFilter } from "@/lib/banking/loanEpoch";
import { getLegalCharterTypes } from "@/lib/banking/separationLaw";
import { freezeAccountsAt, returnDepositBook } from "@/lib/banking/depositBookReturn";
import { lifecycleRefusal } from "@/lib/banking/rules/lifecycle";
import { clampOffsets, getRateCorridors } from "@/lib/banking/regulationQ";
import { startingBankOffsets } from "@/lib/banking/rules/rates";
import { getBankId } from "@/lib/centralBank/helpers";
import { getCurrentTurn } from "@/lib/currentTurn";
import { charterTypeMay } from "@/lib/banking/rules/capabilities";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { depositBookReturnKey } from "@/lib/banking/depositBookReturn";
import { getCashReserves } from "@/lib/banking/bankCash";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { cashBackedDeposits } from "@/lib/banking/rules/balanceSheet";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import type { Document } from "mongodb";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

/**
 * Charter capital as a multiple of the corporation founding cost.
 *
 * This prices commitment, not solvency: with deposits carrying their cash,
 * capital no longer has to buy survival. 5x the cost of creating the
 * corporation is a real commitment without being a wall. At 1953 US scale
 * that is ~71,700 from the corporate treasury against a ~14,300 founding
 * cost.
 */
export const CHARTER_CAPITAL_FOUNDING_MULTIPLE = 5;

/** Modern-era USD reference. Era/FX scaled at call time. */
const CHARTER_CAPITAL_REFERENCE_USD = CORPORATION_FOUNDING_COST * CHARTER_CAPITAL_FOUNDING_MULTIPLE;

/**
 * Share of the full requirement an INVESTMENT charter posts.
 *
 * Posted capital exists to stand between a bank failure and a depositor
 * haircut. An investment bank has no depositors, so charging it the same as a
 * retail bank was pricing a protection nobody receives. It still posts
 * something, because the prop desk can lose money and the resolution waterfall
 * needs a floor, but a third of the retail bar rather than all of it.
 */
export const INVESTMENT_CHARTER_CAPITAL_FRACTION = 1 / 3;

/**
 * Turns a charter type is locked after a switch.
 *
 * Sized against the corporation type-switch cooldown (72 turns) and then cut,
 * because the two decisions are not the same size. Changing what industry a
 * corporation is in should be close to permanent. Changing a bank between
 * taking deposits and running a proprietary book is a strategy change, and the
 * switch already costs the whole deposit base - that is the real price, and the
 * cooldown only exists to stop a bank flipping charter every few turns to
 * arbitrage whichever facility happens to be cheaper.
 */
export const CHARTER_SWITCH_COOLDOWN_TURNS = 12;

export type CharterEligibilityResult = {
  eligible: boolean;
  reasons: string[];
  /** Capital requirement computed during the check, reused by issueCharter. */
  requirement: number;
};

export type IssueCharterResult =
  { ok: true; charter: BankCharter; postedCapital: number } | { ok: false; reasons: string[] };

export type RevokeCharterResult =
  | {
      ok: true;
      /** Residual bank equity paid up to the parent, after depositors. */
      refundedCapital: number;
      /** Player savings pointers moved back to the central bank. */
      depositorsFlipped: number;
      /** Household deposits returned to the money supply. */
      npcDepositsReturned: number;
      charter: BankCharter;
    }
  | { ok: false; error: string };

/** Minimum posted capital by charter type, in the requested currency. */
export type CharterCapitalRequirements = Record<BankCharterType, number>;

/**
 * Quote all charter choices from one request-local world preset read.
 * The console reuses these quotes for display and eligibility. Mutation callers
 * still load fresh requirements through getCharterCapitalRequirement.
 */
export async function loadCharterCapitalRequirements(
  db: Db,
  currency: CurrencyCode
): Promise<CharterCapitalRequirements> {
  const preset = await loadWorldPreset(db);
  const eraUnitScale = getEraUnitScale(preset);
  const scale = eraUnitScale > 0 && Number.isFinite(eraUnitScale) ? eraUnitScale : 1;
  const countryId = getCountryIdForCurrency(currency);
  const rate = getGdpAnchorRate(countryId, preset);
  const safeRate = rate > 0 && Number.isFinite(rate) ? rate : 1;
  const requirement = (typeFraction: number) => {
    const anchor = (CHARTER_CAPITAL_REFERENCE_USD * typeFraction) / scale;
    return Math.max(1, Math.round(anchor / safeRate));
  };
  const retail = requirement(1);
  return {
    retail,
    universal: retail,
    investment: requirement(INVESTMENT_CHARTER_CAPITAL_FRACTION),
  };
}

/** Minimum posted capital, freshly priced for the active world and currency. */
export async function getCharterCapitalRequirement(
  db: Db,
  currency: CurrencyCode,
  charterType: BankCharterType = "retail"
): Promise<number> {
  return (await loadCharterCapitalRequirements(db, currency))[charterType];
}

async function corpOwnsFinancialSector(db: Db, corporationId: ObjectId): Promise<boolean> {
  const sector = await corporateSectorsCollection(db).findOne(
    { corporationId, sectorType: "financial" },
    { projection: { _id: 1 } }
  );
  return sector != null;
}

/**
 * Objective charter gates (no approval step). All reasons are collected so the
 * UI can show every blocker at once.
 */
export async function checkCharterEligibility(
  db: Db,
  corporation: Corporation,
  requestedType: BankCharterType,
  currency: CurrencyCode,
  options?: { skipFlagCheck?: boolean; capitalRequirements?: CharterCapitalRequirements }
): Promise<CharterEligibilityResult> {
  const reasons: string[] = [];

  if (!options?.skipFlagCheck) {
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          privateBankingEnabled: 1,
          bankPropTradingEnabled: 1,
          bankContagionEnabled: 1,
        },
      }
    );

    if (!(await isPrivateBankingEnabled(config))) {
      reasons.push("Private banking is not enabled");
    }
  }

  if (!(await corpOwnsFinancialSector(db, corporation._id))) {
    reasons.push("Corporation must own at least one financial sector");
  }

  if (corporation.bankCharter?.status === "active") {
    reasons.push("Corporation already has an active bank charter");
  }
  if (
    corporation.bankCharter &&
    corporation.bankCharter.status !== "active" &&
    corporation.bankCharter.charteredTurn === (await getCurrentTurn(db))
  ) {
    reasons.push("A bank can be rechartered starting next turn");
  }
  if (
    corporation.bankCharter?.status === "failed" &&
    typeof corporation.bankCharter.depositorsResolvedTurn !== "number"
  ) {
    reasons.push("Resolve the failed bank estate before rechartering");
  }

  const sponsoredFundCount = await indexFundsCollection<Document>(db).countDocuments({
    sponsorCorporationId: corporation._id,
    status: { $ne: "delisted" },
  });
  if (sponsoredFundCount > 0 && !bankMayManageFunds({ status: "active", type: requestedType }))
    reasons.push("Wind down sponsored funds before choosing a retail charter");

  const legalTypes = await getLegalCharterTypes(db, getCountryIdForCurrency(currency));
  if (legalTypes.length === 0) {
    reasons.push("Private bank charters are not available in a command economy");
  } else if (!legalTypes.includes(requestedType)) {
    // When only retail is on offer the withheld types are gated globally
    // by player charter access, not by this nation's separation law.
    reasons.push(
      legalTypes.length === 1 && legalTypes[0] === "retail"
        ? "Only retail bank charters are available right now."
        : requestedType === "universal"
          ? "Universal charters are not legal under this nation's banking separation law"
          : `Charter type "${requestedType}" is not legal in this jurisdiction`
    );
  }

  const corpCurrency = resolveCorpLiquidCurrencyCode(corporation) ?? "USD";
  if (corpCurrency !== currency) {
    reasons.push(`Corporation treasury is denominated in ${corpCurrency}, not ${currency}`);
  }

  const requirement =
    options?.capitalRequirements?.[requestedType] ??
    (await getCharterCapitalRequirement(db, currency, requestedType));
  if ((corporation.liquidCapital ?? 0) < requirement) {
    reasons.push(
      `Insufficient treasury: need ${requirement.toLocaleString()} ${currency} posted capital`
    );
  }

  return { eligible: reasons.length === 0, reasons, requirement };
}

/**
 * Issue a bank charter: re-check eligibility, then atomically debit posted
 * capital and write `bankCharter` on the same corporation document (standalone
 * Mongo - one-doc update is crash-safe).
 */
export async function issueCharter(
  db: Db,
  corporationId: ObjectId,
  requestedType: BankCharterType,
  currency: CurrencyCode,
  options?: { skipFlagCheck?: boolean }
): Promise<IssueCharterResult> {
  const result = await issueCharterInner(db, corporationId, requestedType, currency, options);
  emitBankingAuditEvent(
    result.ok
      ? {
          kind: "charter.issued",
          command: "bank.charter.issue",
          turn: result.charter.charteredTurn,
          outcome: "ok",
          currency,
          bankId: corporationId.toString(),
          statusAfter: "active",
          amount: result.postedCapital,
          settlementId: result.settlementId,
          meta: { charterType: requestedType },
        }
      : {
          kind: "charter.issued",
          command: "bank.charter.issue",
          turn: await getCurrentTurn(db),
          outcome: "rejected",
          reason: result.reasons[0] ?? "ineligible",
          currency,
          bankId: corporationId.toString(),
          meta: { charterType: requestedType },
        },
    db
  );
  return result.ok
    ? { ok: true, charter: result.charter, postedCapital: result.postedCapital }
    : result;
}

async function issueCharterInner(
  db: Db,
  corporationId: ObjectId,
  requestedType: BankCharterType,
  currency: CurrencyCode,
  options?: { skipFlagCheck?: boolean }
): Promise<IssueCharterResult & { settlementId?: string }> {
  const corporation = await corporationsCollection<Corporation & { settledKeys?: string[] }>(
    db
  ).findOne({
    _id: corporationId,
  });
  if (!corporation) {
    return { ok: false, reasons: ["Corporation not found"] };
  }
  if (corporation.bankUnderwritingFunding) {
    return {
      ok: false,
      reasons: ["Finish the funded underwriting placement before changing this bank"],
    };
  }
  const expectedSettledKeys = corporation.settledKeys ? [...corporation.settledKeys] : null;

  // skipFlagCheck is for SEED-TIME use only (NPC banks charter before the
  // world flag is on). Player routes must never pass it.
  const eligibility = await checkCharterEligibility(
    db,
    corporation,
    requestedType,
    currency,
    options
  );
  if (!eligibility.eligible) {
    return { ok: false, reasons: eligibility.reasons };
  }

  const postedCapital = eligibility.requirement;
  const charteredTurn = await getCurrentTurn(db);
  const now = new Date();

  // Overwriting a non-active charter: archive the old sub-doc first so history
  // survives the $set that replaces bankCharter entirely.
  const prior = corporation.bankCharter;
  if (prior && prior.status !== "active") {
    await archiveCharter(db, corporationId, prior, charteredTurn, "recharter");
  }
  // Seed the counter from only this charter's current/arrears epoch, not a
  // stale charter counter. Pending requests and terminal loans are not exposure.
  const survivingLoans = await bankLoansCollection(db)
    .find(
      {
        bankCorporationId: corporationId,
        status: { $in: ["current", "arrears"] },
        ...loanCharterEpochFilter(charteredTurn),
      },
      { projection: { outstanding: 1 } }
    )
    .toArray();
  const totalLoans = survivingLoans.reduce(
    (sum, loan) => sum + Math.max(0, loan.outstanding ?? 0),
    0
  );

  // Start within the legal corridor with room for the CEO to move either way.
  const corridors = await getRateCorridors(db, getCountryIdForCurrency(currency));
  const initialOffsets = startingBankOffsets(corridors);

  const charter: BankCharter = {
    type: requestedType,
    status: "active",
    currency,
    charteredTurn,
    postedCapital,
    // Posted capital IS the bank's opening cash. It was debited from the
    // corporation a line below; this is where it lands.
    cashReserves: postedCapital,
    totalLoans,
    depositOffset: initialOffsets.depositOffset,
    lendingOffset: initialOffsets.lendingOffset,
    blacklist: {},
  };

  const identity = { _id: oid(corporationId.toHexString()) };
  const settlement = await settleAtomicDocumentTransition(
    db,
    {
      key: `bank_charter_capital:${corporationId}:${new ObjectId()}`,
      kind: "bank_charter_capital",
      turn: charteredTurn,
      currency,
      legs: [
        {
          kind: "debit",
          amount: postedCapital,
          collection: "corporations",
          filter: identity,
          path: "liquidCapital",
          note: "Corporation posts charter capital",
        },
        {
          kind: "credit",
          amount: postedCapital,
          collection: "corporations",
          filter: identity,
          path: "bankCharter.cashReserves",
          note: "Opening charter vault",
        },
      ],
      projections: [
        {
          collection: "corporations",
          filter: identity,
          update: {
            $inc: { liquidCapital: -postedCapital },
            $set: { bankCharter: charter, updatedAt: now },
          },
          note: "Publish fully funded charter",
        },
      ],
      event: { kind: "charter.issued", command: "bank.charter.issue" },
    },
    {
      identity,
      guard: {
        bankCharter: prior === undefined ? { $exists: false } : prior,
        bankConstructionFunding: { $exists: false },
        bankPrimaryFunding: { $exists: false },
        bankUnderwritingFunding: { $exists: false },
      },
      expectedSettledKeys,
    }
  );
  if (settlement.status !== "applied" && settlement.status !== "replayed") {
    return {
      ok: false,
      reasons: ["Failed to post capital (insufficient funds or charter changed)"],
    };
  }

  return {
    ok: true,
    charter,
    postedCapital,
    settlementId: settlement.key,
  };
}

/**
 * Revoke a charter, returning the deposit book on the way out.
 *
 * Revocation must run the {@link returnDepositBook} waterfall, as failure, admin
 * unwind, and charter switch do: household deposits return to the money supply
 * out of the bank's cash (insurance covers any shortfall), player pointers flip
 * to the central bank, and only the genuine leftover, capped at book equity,
 * reaches the shareholder. Skipping this strands depositors on a dead bank and
 * erases the balance sheet.
 */
export async function revokeCharter(
  db: Db,
  corporationId: ObjectId,
  reason: string
): Promise<RevokeCharterResult> {
  const result = await revokeCharterInner(db, corporationId, reason);
  if (result.ok) {
    emitBankingAuditEvent(
      {
        kind: "charter.revoked",
        command: "bank.charter.revoke",
        turn: result.charter.revokedTurn ?? 0,
        outcome: "ok",
        currency: result.charter.currency,
        bankId: corporationId.toString(),
        statusBefore: "active",
        statusAfter: "revoked",
        settlementId: depositBookReturnKey(
          corporationId,
          "revocation",
          result.charter.revokedTurn ?? 0
        ),
        amount: result.refundedCapital,
        meta: {
          depositorsFlipped: result.depositorsFlipped,
          npcDepositsReturned: result.npcDepositsReturned,
        },
      },
      db
    );
  } else {
    emitBankingAuditEvent(
      {
        kind: "charter.revoked",
        command: "bank.charter.revoke",
        turn: await getCurrentTurn(db),
        outcome: "rejected",
        reason: result.error,
        bankId: corporationId.toString(),
      },
      db
    );
  }
  return result;
}

async function revokeCharterInner(
  db: Db,
  corporationId: ObjectId,
  reason: string
): Promise<RevokeCharterResult> {
  const corporation = await corporationsCollection(db).findOne({
    _id: corporationId,
  });
  if (!corporation) {
    return { ok: false, error: "Corporation not found" };
  }
  if (corporation.bankCharter?.status !== "active") {
    return { ok: false, error: "Corporation has no active bank charter" };
  }
  if (corporation.bankUnderwritingFunding) {
    return {
      ok: false,
      error: "Finish the funded underwriting placement before revoking this charter",
    };
  }

  const charter = corporation.bankCharter;
  const currentTurn = await getCurrentTurn(db);
  const now = new Date();

  // Claim the estate before anything moves. The claim puts the charter in the
  // `resolving` stage, where deposits, loans, payouts and switches are all
  // refused, and a second revocation racing this one matches nothing. A
  // revocation that crashed after claiming is finished here as well, under
  // the turn it was claimed on, so the waterfall's idempotency key is the
  // same and the money moves once.
  const claim = await corporationsCollection(db).updateOne(
    {
      _id: corporationId,
      bankUnderwritingFunding: { $exists: false },
      "bankCharter.status": "active",
      "bankCharter.resolutionClaimedTurn": { $exists: false },
      bankConstructionFunding: { $exists: false },
      bankPrimaryFunding: { $exists: false },
    },
    {
      $set: {
        "bankCharter.resolutionClaimedTurn": currentTurn,
        "bankCharter.pendingRevocationReason": reason,
        updatedAt: now,
      },
    }
  );
  let revokedTurn = currentTurn;
  if (claim.modifiedCount !== 1) {
    if (typeof charter.resolutionClaimedTurn !== "number") {
      return { ok: false, error: "The charter is already being revoked." };
    }
    revokedTurn = charter.resolutionClaimedTurn;
  }
  await freezeAccountsAt(db, corporationId.toString(), charter.currency as CurrencyCode, now);

  // Depositors before shareholders, and the waterfall decides what is left
  // rather than a gate deciding whether anything is returned at all. The
  // residual it releases is the whole cash balance when the bank has no
  // deposits, which is the case the old refund rule handled and the only case
  // it handled correctly.
  const returned = await returnDepositBook(db, corporationId, {
    cause: "revocation",
    turn: revokedTurn,
    releaseResidualToOwner: true,
  });
  if (returned.error) {
    // Claimed and frozen, not settled. The charter reads as `resolving` and the
    // recovery worker finishes it; nothing here is undone, because undoing a
    // half-moved waterfall is the one thing a retry must never do.
    return { ok: false, error: `Could not return the deposit book: ${returned.error}` };
  }
  const refund = returned.ownerResidual;

  const revokedCharter: BankCharter = {
    ...charter,
    status: "revoked",
    revokedTurn,
    revokedReason: reason,
  };

  const update: {
    $set: Record<string, unknown>;
    $unset: Record<string, "">;
  } = {
    $set: {
      "bankCharter.status": "revoked",
      "bankCharter.revokedTurn": revokedTurn,
      "bankCharter.revokedReason": reason,
      updatedAt: now,
    },
    $unset: { "bankCharter.pendingRevocationReason": "" },
  };
  // No cash leg here: `returnDepositBook` already moved every currency unit it
  // was going to move, with a netting check on the legs. A second refund here
  // would pay the shareholder twice.

  const result = await corporationsCollection(db).updateOne(
    { _id: corporationId, "bankCharter.status": "active" },
    update
  );

  if (result.modifiedCount !== 1) {
    return { ok: false, error: "Failed to revoke charter (no longer active)" };
  }

  await archiveCharter(db, corporationId, revokedCharter, revokedTurn, "revoked");

  return {
    ok: true,
    refundedCapital: refund,
    depositorsFlipped: returned.depositorsFlipped,
    npcDepositsReturned: returned.npcReturned,
    charter: revokedCharter,
  };
}

export type CharterSwitchBlocker =
  | "no_active_charter"
  | "same_type"
  | "illegal_type"
  | "cooldown"
  | "discount_window_outstanding"
  | "cb_margin_outstanding"
  /** The charter's lifecycle stage does not admit a switch (impaired, or not active). */
  | "lifecycle_stage"
  | "underwriting_settlement"
  | "sponsored_funds"
  /** The corporation cannot fund the target charter's minimum posted capital. */
  | "insufficient_capital"
  /** A deposit-taking bank lacks enough cash reserves to return its deposits without insurance. */
  | "insufficient_cash_for_deposits";

export type CharterSwitchPreview = {
  allowed: boolean;
  blockers: CharterSwitchBlocker[];
  /** Human-readable reason per blocker, in the same order. */
  reasons: string[];
  /** Turn the cooldown expires, when one is running. */
  cooldownUntilTurn?: number;
  /** Deposits that will be returned if the switch goes ahead. */
  depositsReleased: number;
  /** Whether the target charter can hold deposits at all. */
  targetTakesDeposits: boolean;
  /** Minimum posted capital the target charter type requires. */
  requiredCapital: number;
  /** Treasury capital the switch moves into the charter to reach that minimum. */
  capitalTopUp: number;
};

export type SwitchCharterResult =
  | {
      ok: true;
      charter: BankCharter;
      depositorsFlipped: number;
      npcDepositsReturned: number;
      cooldownUntilTurn: number;
      /** Treasury capital posted to bring the target up to its requirement. */
      capitalTopUp: number;
    }
  | { ok: false; blockers: CharterSwitchBlocker[]; reasons: string[] };

const SWITCH_BLOCKER_MESSAGE: Record<CharterSwitchBlocker, string> = {
  sponsored_funds: "Wind down sponsored funds before choosing a retail charter.",
  no_active_charter: "This corporation has no active bank charter.",
  same_type: "The bank already holds that charter type.",
  illegal_type: "That charter type is not legal in this jurisdiction.",
  cooldown: "The charter was switched too recently.",
  discount_window_outstanding:
    "Repay the discount window first. The window is open to deposit-taking charters only, and an investment bank cannot carry one.",
  cb_margin_outstanding:
    "Repay the CB margin line first. Only investment and universal charters may carry margin debt.",
  lifecycle_stage: "An impaired bank may not change charter type. Restore its capital first.",
  underwriting_settlement: "Finish the funded underwriting placement before changing this charter.",
  insufficient_capital:
    "Post enough capital to cover the target charter's minimum. The corporation cannot fund the difference from its treasury.",
  insufficient_cash_for_deposits:
    "Build cash reserves to cover all deposits before switching to an investment charter. A live charter switch cannot draw on deposit insurance or the Treasury.",
};

function takesDeposits(type: BankCharterType): boolean {
  return charterTypeMay(type, "acceptPlayerDeposits");
}

function mayBorrowOnMargin(type: BankCharterType): boolean {
  return charterTypeMay(type, "centralBankMargin");
}

/**
 * Can this bank change charter type, and what will it cost?
 *
 * Read-only, so the console can show the consequences before the CEO commits
 * rather than after. Every blocker is collected instead of returning the first,
 * for the same reason `checkCharterEligibility` does it.
 */
export async function previewCharterSwitch(
  db: Db,
  corporation: Corporation,
  targetType: BankCharterType,
  currentTurn: number,
  options?: { capitalRequirements?: CharterCapitalRequirements }
): Promise<CharterSwitchPreview> {
  const blockers: CharterSwitchBlocker[] = [];
  const charter = corporation.bankCharter;

  if (!charter || charter.status !== "active") {
    return {
      allowed: false,
      blockers: ["no_active_charter"],
      reasons: [SWITCH_BLOCKER_MESSAGE.no_active_charter],
      depositsReleased: 0,
      targetTakesDeposits: takesDeposits(targetType),
      requiredCapital: 0,
      capitalTopUp: 0,
    };
  }

  if (corporation.bankUnderwritingFunding) blockers.push("underwriting_settlement");
  if (
    !bankMayManageFunds({ status: "active", type: targetType }) &&
    (await indexFundsCollection<Document>(db).countDocuments({
      sponsorCorporationId: corporation._id,
      status: { $ne: "delisted" },
    })) > 0
  )
    blockers.push("sponsored_funds");

  if (charter.type === targetType) blockers.push("same_type");

  const legalTypes = await getLegalCharterTypes(db, getCountryIdForCurrency(charter.currency));
  if (!legalTypes.includes(targetType)) blockers.push("illegal_type");

  const cooldownUntilTurn = charter.charterSwitchCooldownUntilTurn;
  if (typeof cooldownUntilTurn === "number" && currentTurn < cooldownUntilTurn) {
    blockers.push("cooldown");
  }

  // The stage table, not a band check here: an impaired bank restructuring
  // its way out of supervision is the case the rule exists for.
  if (lifecycleRefusal(charter, "switchType")) blockers.push("lifecycle_stage");

  // Facilities that do not survive the target charter must be settled first.
  // Carrying them across would leave the bank holding a line it is no longer
  // eligible to draw on, which the servicing passes have no rule for.
  const windowDebt =
    Math.max(0, charter.discountWindowDebt ?? 0) + Math.max(0, charter.discountWindowArrears ?? 0);
  if (!takesDeposits(targetType) && windowDebt > 0) {
    blockers.push("discount_window_outstanding");
  }
  if (!takesDeposits(targetType)) {
    const policy = await loadBankingPolicy(db);
    const depositsToReturn = cashBackedDeposits(charter, {
      playerDepositsAreLiabilities: savingsReadsAuthoritative(
        policy,
        charter.currency as CurrencyCode
      ),
    });
    const cashAvailable = Math.max(0, getCashReserves(charter) - windowDebt);
    if (cashAvailable + 1e-9 < depositsToReturn) {
      blockers.push("insufficient_cash_for_deposits");
    }
  }
  const marginDebt =
    Math.max(0, charter.cbMarginDebt ?? 0) + Math.max(0, charter.cbMarginArrears ?? 0);
  if (!mayBorrowOnMargin(targetType) && marginDebt > 0) {
    blockers.push("cb_margin_outstanding");
  }

  // A switch carries the charter's posted capital into the target type, and
  // the target type's own floor still applies. Moving from an investment
  // charter (a third of the bar) to retail or universal needs the difference
  // posted, and a charter drawn down to nothing (for example by an upstream)
  // must be refilled rather than moved across empty and left to fail the next
  // solvency pass with zero capital and zero reserves.
  const requirements =
    options?.capitalRequirements ??
    (await loadCharterCapitalRequirements(db, charter.currency as CurrencyCode));
  const requiredCapital = requirements[targetType];
  const postedCapital = Math.max(0, charter.postedCapital ?? 0);
  const capitalTopUp = Math.max(0, requiredCapital - postedCapital);
  if (capitalTopUp > 0 && (corporation.liquidCapital ?? 0) < capitalTopUp) {
    blockers.push("insufficient_capital");
  }

  return {
    allowed: blockers.length === 0,
    blockers,
    reasons: blockers.map((b) => SWITCH_BLOCKER_MESSAGE[b]),
    cooldownUntilTurn: typeof cooldownUntilTurn === "number" ? cooldownUntilTurn : undefined,
    // Moving to a charter that cannot hold deposits returns the whole book.
    depositsReleased: takesDeposits(targetType) ? 0 : Math.max(0, charter.totalDeposits ?? 0),
    targetTakesDeposits: takesDeposits(targetType),
    requiredCapital,
    capitalTopUp,
  };
}

/**
 * Change a bank's charter type in place.
 *
 * Moving to an investment charter returns the whole deposit book, since an
 * investment bank cannot hold deposits: player savings pointers flip back to
 * the central bank (balances untouched) and NPC household deposits return to
 * `externalBroadMoney` with conservation. Refusing the switch instead would
 * leave the CEO with no way to shed deposits, and returning the book is the
 * honest price: the bank gives up the funding base it built.
 *
 * Loans are left in place and keep amortizing, the same rule `unwindBank`
 * uses. A charter change is not a jubilee.
 */
export async function switchCharterType(
  db: Db,
  corporationId: ObjectId,
  targetType: BankCharterType
): Promise<SwitchCharterResult> {
  const result = await switchCharterTypeInner(db, corporationId, targetType);
  const turn = result.ok ? (result.charter.charterSwitchTurn ?? 0) : await getCurrentTurn(db);
  emitBankingAuditEvent(
    result.ok
      ? {
          kind: "charter.switched",
          command: "bank.charter.switch",
          turn,
          outcome: "ok",
          currency: result.charter.currency,
          bankId: corporationId.toString(),
          statusAfter: result.charter.type,
          ...(result.npcDepositsReturned > 0 || result.depositorsFlipped > 0
            ? { settlementId: depositBookReturnKey(corporationId, "charter_switch", turn) }
            : {}),
          meta: {
            depositorsFlipped: result.depositorsFlipped,
            npcDepositsReturned: result.npcDepositsReturned,
            cooldownUntilTurn: result.cooldownUntilTurn,
            capitalTopUp: result.capitalTopUp,
          },
        }
      : {
          kind: "charter.switched",
          command: "bank.charter.switch",
          turn,
          outcome: "rejected",
          reason: result.reasons[0] ?? result.blockers[0] ?? "blocked",
          bankId: corporationId.toString(),
          statusAfter: targetType,
        },
    db
  );
  return result;
}

async function switchCharterTypeInner(
  db: Db,
  corporationId: ObjectId,
  targetType: BankCharterType
): Promise<SwitchCharterResult> {
  const corporation = await corporationsCollection(db).findOne({
    _id: corporationId,
  });
  if (!corporation) {
    return { ok: false, blockers: ["no_active_charter"], reasons: ["Corporation not found"] };
  }

  const currentTurn = await getCurrentTurn(db);
  const preview = await previewCharterSwitch(db, corporation, targetType, currentTurn);
  if (!preview.allowed) {
    return { ok: false, blockers: preview.blockers, reasons: preview.reasons };
  }

  const charter = corporation.bankCharter!;
  const currency = charter.currency as CurrencyCode;
  const now = new Date();
  const cooldownUntilTurn = currentTurn + CHARTER_SWITCH_COOLDOWN_TURNS;
  // `previewCharterSwitch` measured the target's minimum against the posted
  // capital already in the charter. Post the difference from the corporation's
  // treasury in the same guarded write so the target never starts below its
  // requirement.
  const capitalTopUp = preview.capitalTopUp;
  const targetPostedCapital = Math.max(0, charter.postedCapital ?? 0) + capitalTopUp;

  let depositorsFlipped = 0;
  let npcDepositsReturned = 0;

  if (!preview.targetTakesDeposits) {
    // The shared waterfall, not a local copy of it. The local copy credited the
    // central bank's money pool with the household book and left the matching
    // cash in the bank, so the same money existed twice.
    const returned = await returnDepositBook(db, corporationId, {
      cause: "charter_switch",
      turn: currentTurn,
      // A switch is not a wind-up: the bank keeps trading, so its cash stays
      // with it rather than being paid up to the parent.
      releaseResidualToOwner: false,
    });
    if (returned.error) {
      return {
        ok: false,
        blockers: ["no_active_charter"],
        reasons: [`Could not return the deposit book: ${returned.error}`],
      };
    }
    depositorsFlipped = returned.depositorsFlipped;
    npcDepositsReturned = returned.npcReturned;
  }

  // Offsets are re-clamped: the Regulation Q corridor an investment bank sits
  // in is not the one a retail bank sits in, and carrying an out-of-band offset
  // across would have the rates pass silently correct it later.
  const corridors = await getRateCorridors(db, getCountryIdForCurrency(currency));
  const offsets = clampOffsets(
    { depositOffset: charter.depositOffset, lendingOffset: charter.lendingOffset },
    corridors
  );

  // Deposit aggregates are cleared by `returnDepositBook`, after its cash legs
  // land. Clearing them here as well would be harmless today and wrong the day
  // the waterfall stops half way, because it would hide the hole. The
  // branch-network figures are not aggregate money: they are the ceiling and
  // share a deposit taker carried, and a charter with no branch network has
  // none, so they are removed rather than left to read as a stale ceiling.

  const updated = await corporationsCollection(db).findOneAndUpdate(
    {
      _id: corporationId,
      "bankCharter.status": "active",
      "bankCharter.type": charter.type,
      bankConstructionFunding: { $exists: false },
      bankPrimaryFunding: { $exists: false },
      bankUnderwritingFunding: { $exists: false },
      ...(capitalTopUp > 0 ? { liquidCapital: { $gte: capitalTopUp } } : {}),
    },
    {
      $set: {
        "bankCharter.type": targetType,
        "bankCharter.depositOffset": offsets.depositOffset,
        "bankCharter.lendingOffset": offsets.lendingOffset,
        "bankCharter.charterSwitchTurn": currentTurn,
        "bankCharter.charterSwitchCooldownUntilTurn": cooldownUntilTurn,
        ...(capitalTopUp > 0 ? { "bankCharter.postedCapital": targetPostedCapital } : {}),
        updatedAt: now,
      },
      ...(capitalTopUp > 0
        ? {
            $inc: {
              liquidCapital: -capitalTopUp,
              "bankCharter.cashReserves": capitalTopUp,
            },
          }
        : {}),
      ...(charterTypeMay(targetType, "branchNetwork")
        ? {}
        : {
            $unset: {
              "bankCharter.depositCeiling": "",
              "bankCharter.branchCapacityShare": "",
            },
          }),
    },
    { returnDocument: "after" }
  );

  if (!updated?.bankCharter) {
    return {
      ok: false,
      blockers: [capitalTopUp > 0 ? "insufficient_capital" : "no_active_charter"],
      reasons: [
        capitalTopUp > 0
          ? "The corporation's treasury could not fund the target charter's posted capital, or the charter changed while the switch was in flight. Try again."
          : "The charter changed while the switch was in flight. Try again.",
      ],
    };
  }

  await archiveCharter(db, corporationId, charter, currentTurn, "recharter");

  return {
    ok: true,
    charter: updated.bankCharter,
    depositorsFlipped,
    npcDepositsReturned,
    cooldownUntilTurn,
    capitalTopUp,
  };
}

/**
 * Whether `characterId` is the seated chair of the central bank that issues
 * `currency` (via the currency's anchor country → shared bank id).
 */
export async function isChairOfCurrencyBank(
  db: Db,
  characterId: ObjectId,
  currency: CurrencyCode
): Promise<boolean> {
  const countryId = getCountryIdForCurrency(currency);
  const bankId = getBankId(countryId);
  const bank = await centralBanksCollection(db).findOne(
    { _id: bankId },
    { projection: { chairCharacterId: 1 } }
  );
  return !!bank?.chairCharacterId && bank.chairCharacterId.equals(characterId);
}
