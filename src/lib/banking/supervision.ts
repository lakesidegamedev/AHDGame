/**
 * The supervisory pass: assess every active charter against the capital
 * requirement, mark the breaches, and revoke the charters that ran out of time.
 *
 * Runs alongside the solvency pass rather than inside it, because the two
 * answer different questions. Solvency asks "can this bank meet withdrawals
 * today"; supervision asks "is this bank carrying enough capital for what it
 * has lent". A bank can pass one and fail the other, and conflating them would
 * mean either failing solvent-but-thin banks outright or never catching them.
 */

import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { BankLoan } from "@/lib/db/types/bank";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { createNotification } from "@/lib/notifications";
import { recordAudit } from "@/lib/audit/recordAudit";
import { createSystemNewsPost } from "@/lib/news";
import type { BookTranche } from "@/lib/banking/rules/creditBands";
import { getCashReserves } from "@/lib/banking/bankCash";
import { settlePropBookChange } from "./propSettlement";
import { releasePropBondUnits, reservePropBondUnits } from "./propBondHolders";
import { revokeCharter } from "./charter";
import {
  RECAP_GRACE_TURNS,
  assessCapital,
  capitalShortfall,
  recapDeadlineExpired,
} from "./rules/capitalAdequacy";
import { borrowingsFromCharter, type CapitalStanding } from "./rules/balanceSheet";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";

/**
 * Outstanding household tranches per bank, keyed by bank corp id hex.
 *
 * One query for the whole pass. Named player loans are excluded: the shock is a
 * household-credit scenario, and a named borrower's risk is already carried by
 * their own rating rather than by a band.
 */
async function loadBookTranches(db: Db, bankIds: ObjectId[]): Promise<Map<string, BookTranche[]>> {
  const byBank = new Map<string, BookTranche[]>();
  if (bankIds.length === 0) return byBank;

  const loans = await bankLoansCollection(db)
    .find({
      bankCorporationId: { $in: bankIds },
      borrowerType: "npcBulk",
      status: { $in: ["current", "arrears"] },
    })
    .project<Pick<BankLoan, "bankCorporationId" | "creditBand" | "outstanding">>({
      bankCorporationId: 1,
      creditBand: 1,
      outstanding: 1,
    })
    .toArray();

  for (const loan of loans) {
    const key = loan.bankCorporationId.toString();
    const list = byBank.get(key) ?? [];
    list.push({ creditBand: loan.creditBand, outstanding: loan.outstanding ?? 0 });
    byBank.set(key, list);
  }
  return byBank;
}

export interface SupervisionSummary {
  banksAssessed: number;
  stressed: number;
  undercapitalized: number;
  chartersRevoked: number;
  errors: string[];
}

const ZERO: SupervisionSummary = {
  banksAssessed: 0,
  stressed: 0,
  undercapitalized: 0,
  chartersRevoked: 0,
  errors: [],
};

export async function processBankSupervision(
  db: Db,
  turn: number,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<SupervisionSummary> {
  const summary: SupervisionSummary = { ...ZERO, errors: [] };

  const corps = await corporationsCollection(db)
    .find({ "bankCharter.status": "active" })
    .project<
      Pick<
        Corporation,
        | "_id"
        | "name"
        | "countryId"
        | "userId"
        | "liquidCapital"
        | "bankCharter"
        | "bankPropBookRevision"
      >
    >({
      name: 1,
      countryId: 1,
      userId: 1,
      liquidCapital: 1,
      bankCharter: 1,
      bankPropBookRevision: 1,
    })
    .toArray();

  // Book composition for the band-weighted stress scenario, loaded once for
  // every bank rather than per bank inside the loop: this pass runs over every
  // active charter every turn.
  const tranchesByBank = await loadBookTranches(
    db,
    corps.map((corp) => corp._id)
  );

  // Each health write targets a distinct bank charter, so they land in one
  // bulkWrite instead of one round trip per assessed bank.
  const supervisionWrites: AnyBulkWriteOperation<Corporation>[] = [];
  for (const corp of corps) {
    const charter = corp.bankCharter;
    if (!charter || charter.status !== "active") continue;
    if (charter.lastSupervisionTurn === turn) continue;

    try {
      const countryId = corp.countryId ?? getCountryIdForCurrency(charter.currency as CurrencyCode);
      const capitalOffsetPp = lawLever(lawLeversByCountry?.get(countryId), "bankCapitalOffsetPp");
      const position = assessCapital({
        cashReserves: getCashReserves(charter),
        totalLoans: charter.totalLoans ?? 0,
        borrowings: borrowingsFromCharter(charter),
        propBookMarkValue: charter.propBookMarkValue ?? 0,
        sovereignTreasuryMarkValue: charter.sovereignTreasuryMarkValue ?? 0,
        bookTranches: tranchesByBank.get(corp._id.toString()),
        capitalOffsetPp,
      });
      summary.banksAssessed += 1;

      const previous: CapitalStanding = charter.capitalStanding ?? "adequate";
      const standing = position.standing;
      if (standing === "stressed") summary.stressed += 1;
      if (standing === "undercapitalized") summary.undercapitalized += 1;

      // The clock starts when the breach starts and is cleared the moment the
      // bank is back above the minimum, so a bank that cures and later breaches
      // again gets a fresh grace period rather than inheriting a stale one.
      const since =
        standing === "undercapitalized" ? (charter.undercapitalizedSinceTurn ?? turn) : undefined;

      const expired = standing === "undercapitalized" && recapDeadlineExpired(since, turn);

      if (expired) {
        const revoked = await revokeForUndercapitalization(db, corp, turn);
        if (revoked) summary.chartersRevoked += 1;
        continue;
      }

      supervisionWrites.push({
        updateOne: {
          filter: { _id: corp._id, "bankCharter.status": "active" },
          update: {
            $set: {
              "bankCharter.capitalStanding": standing,
              "bankCharter.capitalRatio": Math.round(position.capitalRatio * 10_000) / 10_000,
              "bankCharter.stressedCapitalRatio":
                Math.round(position.stressedCapitalRatio * 10_000) / 10_000,
              // Published so the console can show the shock the bank was actually
              // measured against, rather than the flat number it used to be.
              "bankCharter.appliedStressLossFraction":
                Math.round(position.appliedStressLossFraction * 10_000) / 10_000,
              "bankCharter.lastSupervisionTurn": turn,
              ...(since !== undefined ? { "bankCharter.undercapitalizedSinceTurn": since } : {}),
              updatedAt: new Date(),
            },
            ...(since === undefined
              ? { $unset: { "bankCharter.undercapitalizedSinceTurn": "" } }
              : {}),
          },
        },
      });

      // Notify only on a CHANGE of standing. A bank that has been stressed for
      // thirty turns does not need thirty notifications, and the one that just
      // slipped needs to not miss it among them.
      if (standing !== previous && corp.userId) {
        void createNotification({
          userId: corp.userId,
          type: standing === "adequate" ? "bank_supervision_cleared" : "bank_supervision_breach",
          title:
            standing === "undercapitalized"
              ? "Bank undercapitalized"
              : standing === "stressed"
                ? "Bank failed its stress test"
                : "Bank capital restored",
          message: supervisionMessage(corp.name, standing, position, turn, capitalOffsetPp),
          metadata: { corporationId: corp._id.toHexString() },
        });
      }
    } catch (err) {
      summary.errors.push(`${corp.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (supervisionWrites.length > 0) {
    try {
      await corporationsCollection(db).bulkWrite(supervisionWrites, { ordered: false });
    } catch (err) {
      summary.errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return summary;
}

function supervisionMessage(
  bankName: string,
  standing: CapitalStanding,
  position: ReturnType<typeof assessCapital>,
  turn: number,
  capitalOffsetPp = 0
): string {
  if (standing === "undercapitalized") {
    const shortfall = capitalShortfall(position, capitalOffsetPp);
    return `${bankName} is below the minimum capital requirement. Post ${shortfall.toLocaleString()} more capital by turn ${turn + RECAP_GRACE_TURNS} or the charter is revoked.`;
  }
  if (standing === "stressed") {
    return `${bankName} meets the minimum capital requirement but does not survive the supervisory scenario. It cannot distribute to its owner or take new proprietary positions until it does.`;
  }
  return `${bankName} is back above the capital requirement. Distributions are available again.`;
}

async function revokeForUndercapitalization(
  db: Db,
  corp: Pick<Corporation, "_id" | "name" | "userId" | "bankCharter" | "bankPropBookRevision">,
  turn: number
): Promise<boolean> {
  const now = new Date();
  // Revoked, not "failed": the supervisor pulled the licence of a bank that
  // would not recapitalize; it did not run out of money to pay depositors.
  //
  // An investment bank's value sits in its prop book and cash reserves, neither
  // of which is the corporation's `liquidCapital`, so flatten the prop book to
  // cash first, then use the shared revoke path. `revokeCharter` runs the
  // deposit-book waterfall: depositors are paid first, and only the residual,
  // capped at book equity, reaches the shareholder.
  const unwoundPropBook = await unwindPropBookToCashReserves(db, corp, turn);
  if (unwoundPropBook === null) return false;
  const revoked = await revokeCharter(db, corp._id, "undercapitalized");
  if (!revoked.ok) return false;

  if (corp.userId) {
    void createNotification({
      userId: corp.userId,
      type: "bank_supervision_breach",
      title: "Bank charter revoked",
      message: `${corp.name}'s banking charter has been revoked: it stayed below the minimum capital requirement past the recapitalization deadline.`,
      metadata: { corporationId: corp._id.toHexString() },
    });
  }

  createSystemNewsPost(
    `Regulators revoked ${corp.name}'s banking charter after it failed to meet the minimum capital requirement.`,
    "legislation"
  ).catch(() => {});

  recordAudit({
    source: "turn",
    action: "bank.charter.revoke_undercapitalized",
    category: "money",
    turn,
    ts: now,
    subject: { type: "corporation", id: corp._id, name: corp.name },
    refs: { corporationId: corp._id },
    outcome: "ok",
    meta: {
      reason: "undercapitalized",
      graceTurns: RECAP_GRACE_TURNS,
      refundedCapital: revoked.refundedCapital,
      unwoundPropBook,
    },
  });
  return true;
}

/**
 * Flatten a proprietary book back into the bank's cash at its last marked
 * value, returning the amount credited.
 *
 * `bankSolvencyTurn` has already marked the book against this turn's prices, so
 * the cached `propBookMarkValue` is the orderly close-out price — we do not
 * re-hit the market position by position. Prop buys debit `cashReserves` and
 * credit the mark (`propTrading.ts`); this reverses that so the value is on the
 * cash side of the ring-fence when `revokeCharter` refunds it.
 */
export async function unwindPropBookToCashReserves(
  db: Db,
  corp: Pick<Corporation, "_id" | "name" | "bankCharter" | "bankPropBookRevision">,
  turn: number,
  options?: { operation?: string; reason?: string }
): Promise<number | null> {
  const charter = corp.bankCharter;
  if (!charter || charter.status !== "active") return 0;
  const mark = Math.max(0, charter.propBookMarkValue ?? 0);
  const positions = charter.propBook ?? [];
  const hasPositions = positions.length > 0;
  if (mark <= 0 && !hasPositions) return 0;

  // Release any bond holdings back to publicFloat and remove the bank's
  // holder row so coupons and maturity principal cannot pay out after the
  // prop book is flattened into cash reserves.
  const bondReleases = new Map<string, { bondId: ObjectId; units: number }>();
  for (const p of positions) {
    if (p.asset === "bond" && p.units > 0 && ObjectId.isValid(p.ref)) {
      const bondId = new ObjectId(p.ref);
      const key = bondId.toString();
      const prev = bondReleases.get(key);
      bondReleases.set(key, { bondId, units: (prev?.units ?? 0) + p.units });
    }
  }
  const bondNow = new Date();
  const releasedBonds: Array<{ bondId: ObjectId; units: number }> = [];
  const rollbackReleasedBonds = async () => {
    for (const released of releasedBonds) {
      await reservePropBondUnits(db, released.bondId, corp._id, released.units, bondNow);
    }
  };
  for (const release of bondReleases.values()) {
    const released = await releasePropBondUnits(
      db,
      release.bondId,
      corp._id,
      release.units,
      bondNow
    );
    if (!released.ok) {
      await rollbackReleasedBonds();
      return null;
    }
    releasedBonds.push(release);
  }

  const result = await settlePropBookChange(db, {
    bankId: corp._id,
    bankName: corp.name,
    charter,
    revision: corp.bankPropBookRevision,
    operation: options?.operation ?? "supervision_unwind",
    turn,
    cashDelta: mark,
    nextBook: [],
    nextMark: 0,
    meta: { reason: options?.reason ?? "supervision_revoke_unwind" },
  });
  if (!result.ok) {
    await rollbackReleasedBonds();
    return null;
  }
  return mark;
}
