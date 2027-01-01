/**
 * Atomic forced rollover of a matured sovereign bond's pool holding when the
 * Treasury cannot fund the cash claim. The old bond sheds the pool's units and
 * face, a new par bond carries them, and the frozen maturity claim is rebased
 * by the same amount so the ordinary funded payout only settles what remains.
 * Debt principal and Treasury cash are untouched by the exchange itself.
 */
import type { Db, Document } from "mongodb";
import { BOND_UNIT_FACE_VALUE, type Bond, type BondMaturityTurns } from "@/lib/db/types/bond";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { planForcedPoolRollover } from "./rules/forcedSovereignRollover";
import { primaryDocumentId } from "./sovereignPrimarySettlement";
import { frozenClaimPoolCashPerFace } from "./sovereignMaturityPayoutTargets";
import { sovereignRolloverBondId, sovereignRolloverBondUpsert } from "./sovereignRolloverBond";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { treasuryPaymentWitness } from "@/lib/budget/treasuryPaymentWitness";

type MaturityClaim = NonNullable<Bond["sovereignMaturityClaim"]>;

export const FORCED_ROLLOVER_MATURITY: BondMaturityTurns = 48;

export function hasRolloverHaircut(bond: Pick<Bond, "restructureHaircutPercent">): boolean {
  return bond.restructureHaircutPercent != null && bond.restructureHaircutPercent !== 0;
}

/**
 * Returns true when this call or an earlier attempt landed the exchange.
 * Replays are safe: the claim carries a one-shot receipt and the replacement
 * id is derived from the claim id.
 */
export async function rollOverUnfundedSovereignPoolFloat(
  db: Db,
  input: {
    bond: Bond;
    claim: MaturityClaim;
    turn: number;
    now: Date;
    couponRate: number;
    budgetId: string;
    client?: import("mongodb").MongoClient;
    /** Add the units to the issuer's shared rollover bond for the turn. */
    consolidateReplacement?: boolean;
  }
): Promise<boolean> {
  const { bond, claim, turn, now, couponRate, budgetId, client } = input;
  if (claim.forcedRollover) return true;
  const countryId = bond.countryId;
  const disposition = claim.publicFloatDisposition;
  if (
    !countryId ||
    !bond.issuerName ||
    !bond.corporationId ||
    !Number.isFinite(couponRate) ||
    !Number.isFinite(bond.couponRate) ||
    !Number.isFinite(claim.escrowLocal) ||
    claim.escrowLocal < 0 ||
    (claim.escrowLocal !== 0 && claim.escrowLocal !== claim.refundedHolderFaceLocal) ||
    claim.fundingAttemptTurn !== undefined ||
    claim.paid ||
    (disposition?.mode === "novation" && disposition.status !== "applied")
  )
    return false;

  const novatedUnits = disposition?.mode === "novation" ? disposition.acceptedUnits : 0;
  // A trade after the quote froze would break the payout's stock identity.
  if (bond.publicFloat !== claim.sourcePublicFloat - novatedUnits) return false;
  const poolLegIndex = claim.holderLegs.findIndex(
    (leg) => leg.collection === "bondMarketPools" && String(leg.filter._id) === claim.currencyCode
  );
  if (poolLegIndex < 0) return false;
  const poolLeg = claim.holderLegs[poolLegIndex]!;
  // A claim frozen under the fiscal scale split repays the pool book face times
  // the scale. Rolling units moves book face; the cash it stops owing is that
  // face at the same rate.
  const cashPerFace = frozenClaimPoolCashPerFace(claim);
  const owedLocal =
    disposition?.mode === "novation" ? (disposition.residualAmountLocal ?? 0) : claim.amountLocal;
  const unfundedLocal = owedLocal - claim.escrowLocal;
  const plan = planForcedPoolRollover({
    liveFloatUnits: bond.publicFloat,
    liveTotalIssued: bond.totalIssued,
    poolLegAmount: poolLeg.amount / cashPerFace,
    novatedUnits,
    maxRolloverFaceLocal: claim.escrowLocal > 0 ? unfundedLocal / cashPerFace : undefined,
  });
  if (plan.refusal) return false;

  const { units, faceLocal } = plan;
  const cashLocal = faceLocal * cashPerFace;
  const residualCashLocal = owedLocal - cashLocal;
  if (residualCashLocal < claim.escrowLocal) return false;
  // Partial refunding leaves the signed principal payment for the final funding step.
  const paymentLocal = residualCashLocal === claim.escrowLocal ? claim.escrowLocal : 0;
  const [paymentWitness] = treasuryPaymentWitness({
    key: `${claim.id}:forced-rollover`,
    country: countryId,
    currency: claim.currencyCode,
    amount: 0,
    rate: claim.treasuryLocalPerAnchor,
    turn,
    signedPositionOwned: paymentLocal > 0,
    signedPositionAmount: paymentLocal,
    txType: "gov_bond_maturity_payment",
    now,
  });
  const sourceCouponRate =
    disposition?.mode === "novation" ? disposition.sourceCouponRate : bond.couponRate;
  const couponDelta = ((couponRate - sourceCouponRate) / 100) * faceLocal;
  const sharedIdentity =
    input.consolidateReplacement && !hasRolloverHaircut(bond)
      ? {
          countryId,
          currencyCode: claim.currencyCode,
          issuerName: bond.issuerName,
          corporationId: bond.corporationId,
          couponRate,
          maturityTurns: FORCED_ROLLOVER_MATURITY,
          issuedAtTurn: turn,
        }
      : null;
  const replacementId = sharedIdentity
    ? sovereignRolloverBondId(sharedIdentity)
    : primaryDocumentId(`${claim.id}:forced-rollover`);
  const holderLegs = claim.holderLegs.map((leg, index) =>
    index === poolLegIndex ? { ...leg, amount: leg.amount - cashLocal } : leg
  );
  const replacement: Omit<Bond, "_id"> = {
    issuerType: "sovereign",
    corporationId: bond.corporationId,
    countryId,
    issuerName: bond.issuerName,
    faceValue: BOND_UNIT_FACE_VALUE,
    couponRate,
    maturityTurns: FORCED_ROLLOVER_MATURITY,
    issuedAtTurn: turn,
    maturityTurn: turn + FORCED_ROLLOVER_MATURITY,
    marketPrice: 1,
    totalIssued: faceLocal,
    publicFloat: units,
    holders: [],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    restructureHaircutPercent: bond.restructureHaircutPercent ?? null,
    restructureExtendedMaturityTurn: null,
    originalMaturityTurn: null,
    originalTotalIssued: null,
    currencyCode: claim.currencyCode,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await runRequiredTransaction(
      async (session) => {
        if (sharedIdentity) {
          // The source guard below is the one-shot receipt: a replay aborts
          // the transaction before these units are added twice.
          const shared = sovereignRolloverBondUpsert(sharedIdentity, units, now);
          await bondsCollection(db).updateOne(shared.filter, shared.update, {
            upsert: true,
            session,
          });
        } else {
          await bondsCollection(db).insertOne({ _id: replacementId, ...replacement } as Bond, {
            session,
          });
        }
        const source = await bondsCollection(db).updateOne(
          {
            _id: bond._id,
            issuerType: "sovereign",
            countryId,
            matured: false,
            defaulted: false,
            maturityTurn: claim.dueTurn,
            totalIssued: bond.totalIssued,
            publicFloat: bond.publicFloat,
            "sovereignMaturityClaim.id": claim.id,
            "sovereignMaturityClaim.amountLocal": claim.amountLocal,
            "sovereignMaturityClaim.escrowLocal": claim.escrowLocal,
            "sovereignMaturityClaim.fundingAttemptTurn": { $exists: false },
            "sovereignMaturityClaim.forcedRollover": { $exists: false },
          },
          {
            $inc: {
              totalIssued: -faceLocal,
              publicFloat: -units,
              "sovereignMaturityClaim.amountLocal": -cashLocal,
              "sovereignMaturityClaim.sourcePublicFloat": -units,
              ...(disposition?.mode === "novation"
                ? {
                    "sovereignMaturityClaim.publicFloatDisposition.sourceTotalIssued": -faceLocal,
                    "sovereignMaturityClaim.publicFloatDisposition.residualAmountLocal": -cashLocal,
                  }
                : {}),
            },
            $set: {
              "sovereignMaturityClaim.holderLegs": holderLegs,
              "sovereignMaturityClaim.forcedRollover": {
                replacementBondId: replacementId,
                units,
                faceLocal,
                replacementCouponRate: couponRate,
                replacementMaturityTurns: FORCED_ROLLOVER_MATURITY,
                rolledAtTurn: turn,
              },
              updatedAt: now,
            },
          },
          { session }
        );
        if (source.matchedCount !== 1)
          throw new Error("Sovereign bond changed before forced rollover commit");
        const budget = await federalBudgetCollection(db).updateOne(
          { _id: budgetId, countryId },
          {
            $inc: {
              "spending.debtInterest": couponDelta,
              "spending.total": couponDelta,
              surplus: -couponDelta,
              ...(paymentLocal > 0 ? { treasuryBalance: -paymentLocal } : {}),
            },
            $set: { updatedAt: now },
          },
          { session }
        );
        if (budget.matchedCount !== 1)
          throw new Error("Sovereign budget disappeared before forced rollover commit");
        if (paymentWitness?.insert)
          await ledgerEntriesCollection<Document>(db).insertOne(paymentWitness.insert, { session });
      },
      { client }
    );
  } catch (error) {
    const latest = await bondsCollection(db).findOne(
      { _id: bond._id },
      { projection: { sovereignMaturityClaim: 1 } }
    );
    if (!latest?.sovereignMaturityClaim?.forcedRollover) throw error;
  }
  return true;
}

/** Face (local currency) a forced rollover moved off this bond instead of paying it from Treasury cash. */
export async function readForcedRolloverFaceLocal(db: Db, bond: Bond): Promise<number> {
  const stored = await bondsCollection(db).findOne(
    { _id: bond._id },
    { projection: { sovereignMaturityClaim: 1 } }
  );
  return stored?.sovereignMaturityClaim?.forcedRollover?.faceLocal ?? 0;
}
