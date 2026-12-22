import type { Db } from "mongodb";
import { federalSurplus, type SurplusInputs } from "./federalSurplus";
import {
  effectiveSovereignDebtPrincipal,
  sovereignBondOutstanding,
  sovereignDebtTerms,
} from "@/lib/bonds/sovereignPrincipal";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { resolveRatioGdp } from "./rules/gdpDenominator";
import { logger } from "@/lib/observability/logger";

/**
 * Stored fiscal fields that must agree with their definitions at every close:
 *
 *   surplus        === revenue.total - spending.total   (see federalSurplus)
 *   debt.principal === outstanding sovereign bond stock (see
 *                      bonds/sovereignPrincipal.ts: active, non-defaulted
 *                      sovereign face minus restructure haircuts)
 *
 * `surplus` is a cache of sibling fields and can drift intra-turn while writers
 * interleave, which is why the hygiene pass below reconciles it. `debt.principal`
 * is maintained incrementally by the bond-ledger writers and is NEVER derived
 * from `treasuryBalance`: treasury cash is a separate position, and a country may
 * hold cash and bond debt at the same time.
 *
 * This check must run at the END of a turn, since budget writes land well after
 * the corporation phase.
 *
 * Tolerance is 1 unit: these are whole-currency amounts in the billions, so
 * sub-unit float noise is not a breach.
 */
const TOLERANCE = 1;
const RATIO_TOLERANCE = 1e-9;

export interface InvariantInputs extends SurplusInputs {
  surplus?: number;
  treasuryBalance?: number;
  debt?: { principal?: number } | null;
  /**
   * Canonical outstanding sovereign principal for this country: the
   * haircut-adjusted active non-defaulted sovereign bond face (see
   * bonds/sovereignPrincipal.ts). The reconciliation pass supplies it from the
   * `bonds` collection; unit callers pass the sum they set up. When absent the
   * debt leg cannot be validated against the ledger and is skipped, so legacy
   * docs and bond-blind callers never trip a false breach.
   */
  outstandingSovereignPrincipal?: number;
}

export interface InvariantBreach {
  field: "surplus" | "debtPrincipal";
  stored: number;
  derived: number;
  absDelta: number;
}

export function checkFederalBudgetInvariants(budget: InvariantInputs): InvariantBreach[] {
  const breaches: InvariantBreach[] = [];

  if (typeof budget.surplus === "number") {
    const derived = federalSurplus(budget);
    const absDelta = Math.abs(budget.surplus - derived);
    if (absDelta > TOLERANCE) {
      breaches.push({ field: "surplus", stored: budget.surplus, derived, absDelta });
    }
  }

  const principal = budget.debt?.principal;
  const outstanding = budget.outstandingSovereignPrincipal;
  if (typeof principal === "number" && typeof outstanding === "number") {
    const derived = Math.max(0, outstanding);
    const absDelta = Math.abs(principal - derived);
    if (absDelta > TOLERANCE) {
      breaches.push({ field: "debtPrincipal", stored: principal, derived, absDelta });
    }
  }

  return breaches;
}

/**
 * A drift so large the STORED value is probably not the broken half.
 *
 * Reconciliation assumes the derived expression is the truth, which is what makes it
 * safe: `surplus` is defined over stored revenue/spending, and `debt.principal`
 * is defined as the outstanding bond stock. If a source field were itself corrupt,
 * writing the stored value from it would launder the corruption into a
 * player-visible number instead of reporting it. Observed real drift is fractions
 * of a percent, so a quarter of the derived value is far outside the race this
 * fixes and squarely in "something else is wrong".
 *
 * Zero outstanding principal is always reconcilable: repudiation and merger
 * legitimately empty the stock, so a zero derived value is expected, not suspect.
 */
const IMPLAUSIBLE_DRIFT_RATIO = 0.25;

export interface InvariantReconciliation {
  checked: number;
  corrected: number;
  skipped: number;
}

/**
 * Reconcile every federal budget whose stored fiscal values drifted this turn.
 *
 * `surplus` drifts because every writer does its own read-modify-write. The stored
 * value cannot be left stale: it gates treasury transfers against the debt
 * ceiling, sizes quarterly sovereign bond issuance, and feeds national metrics,
 * the central-bank page and the public API history.
 *
 * `debt.principal` is reconciled against the bond ledger, never the treasury
 * balance: the pass sums haircut-adjusted active non-defaulted sovereign face per
 * country and re-points any drifted stock at that sum. Cash movements cannot move
 * it.
 *
 * This writes rather than warns, and runs once after every phase when the
 * authoritative fields have all landed. Never throws: a hygiene pass must not
 * fail a turn.
 */
export async function reconcileFederalBudgetInvariants(
  db: Db,
  turn: number
): Promise<InvariantReconciliation> {
  const result: InvariantReconciliation = { checked: 0, corrected: 0, skipped: 0 };
  try {
    const bondsColl = bondsCollection(db);
    const useBondAggregate = typeof bondsColl.aggregate === "function";
    const [budgets, bondAggregation, bondRows] = await Promise.all([
      federalBudgetCollection(db)
        .find(
          {},
          {
            projection: {
              countryId: 1,
              "revenue.total": 1,
              "spending.total": 1,
              surplus: 1,
              treasuryBalance: 1,
              "debt.principal": 1,
              debtToGdpRatio: 1,
              gdp: 1,
              gdpSmoothed: 1,
              investorConfidence: 1,
              imfSovereignBailoutActive: 1,
              sovereignRiskAnchor: 1,
              sovereignCrisisState: 1,
              crisisChoice: 1,
              lastDefaultTurn: 1,
              updatedAt: 1,
            },
          }
        )
        .toArray(),
      useBondAggregate
        ? bondsColl
            .aggregate<{ _id: string; principal: number }>([
              { $match: { issuerType: "sovereign", matured: false, defaulted: false } },
              {
                // Mirror sovereignBondOutstanding's positive face and fractional haircut gates.
                $group: {
                  _id: "$countryId",
                  principal: {
                    $sum: {
                      $cond: [
                        { $and: [{ $isNumber: "$totalIssued" }, { $gt: ["$totalIssued", 0] }] },
                        {
                          $multiply: [
                            "$totalIssued",
                            {
                              $subtract: [
                                1,
                                {
                                  $cond: [
                                    {
                                      $and: [
                                        { $isNumber: "$restructureHaircutPercent" },
                                        { $gt: ["$restructureHaircutPercent", 0] },
                                        { $lt: ["$restructureHaircutPercent", 1] },
                                      ],
                                    },
                                    "$restructureHaircutPercent",
                                    0,
                                  ],
                                },
                              ],
                            },
                          ],
                        },
                        0,
                      ],
                    },
                  },
                },
              },
            ])
            .toArray()
        : Promise.resolve(null),
      useBondAggregate
        ? Promise.resolve(null)
        : bondsColl
            .find(
              { issuerType: "sovereign", matured: false, defaulted: false },
              {
                projection: {
                  countryId: 1,
                  issuerType: 1,
                  matured: 1,
                  defaulted: 1,
                  totalIssued: 1,
                  restructureHaircutPercent: 1,
                },
              }
            )
            .toArray(),
    ]);
    result.checked = budgets.length;
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    );
    const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
    const outstandingByCountry = new Map<string, number>();
    if (bondAggregation) {
      for (const row of bondAggregation) {
        if (row._id) outstandingByCountry.set(String(row._id), row.principal);
      }
    } else {
      for (const bond of bondRows ?? []) {
        if (!bond.countryId) continue;
        outstandingByCountry.set(
          bond.countryId,
          (outstandingByCountry.get(bond.countryId) ?? 0) + sovereignBondOutstanding(bond)
        );
      }
    }

    const ops = [];
    for (const budget of budgets) {
      const key = String(budget.countryId ?? budget._id);
      // A successful bonds read with no rows for this country means the stock
      // is genuinely empty (repudiated, merged away, or never indebted), not
      // unknown: the debt leg then expects zero.
      const outstanding = outstandingByCountry.get(key) ?? 0;
      const breaches = checkFederalBudgetInvariants({
        ...budget,
        outstandingSovereignPrincipal: outstanding,
      });
      const set: Record<string, number | string> = {};
      for (const breach of breaches) {
        const scale = Math.abs(breach.derived);
        if (scale > 0 && breach.absDelta > scale * IMPLAUSIBLE_DRIFT_RATIO) {
          // Report and leave alone. Writing this would hide a broken source field
          // behind a freshly consistent stored value.
          result.skipped += 1;
          logger.warn(
            "BudgetInvariant",
            "Reconciliation skipped because drift suggests a broken source field",
            {
              turn,
              countryId: budget.countryId ?? String(budget._id),
              field: breach.field,
              absDelta: breach.absDelta,
              driftThresholdRatio: IMPLAUSIBLE_DRIFT_RATIO,
              derived: breach.derived,
              stored: breach.stored,
            }
          );
          continue;
        }
        if (breach.field === "surplus") {
          set.surplus = breach.derived;
        } else {
          set["debt.principal"] = Math.round(breach.derived);
        }
      }

      const storedPrincipal = budget.debt?.principal;
      const correctedPrincipal = set["debt.principal"];
      const ratioGdp = resolveRatioGdp(budget);
      const storedRatio = budget.debtToGdpRatio;
      const effectivePrincipal = effectiveSovereignDebtPrincipal(
        typeof storedPrincipal === "number" ? storedPrincipal : 0,
        budget.treasuryBalance,
        { treasuryCashLedgerEnabled }
      );
      // Bond transitions or treasury overdrafts can move unified debt without refreshing derived terms.
      const staleRatio =
        typeof storedPrincipal === "number" &&
        typeof storedRatio === "number" &&
        ratioGdp > 0 &&
        Math.abs(storedRatio - effectivePrincipal / ratioGdp) > RATIO_TOLERANCE &&
        !breaches.some((breach) => breach.field === "debtPrincipal");

      if (typeof correctedPrincipal === "number" || staleRatio) {
        const terms = sovereignDebtTerms(
          typeof correctedPrincipal === "number" ? correctedPrincipal : (storedPrincipal ?? 0),
          {
            gdp: budget.gdp ?? 0,
            gdpSmoothed: budget.gdpSmoothed,
            treasuryBalance: budget.treasuryBalance,
            treasuryCashLedgerEnabled,
            investorConfidence: budget.investorConfidence,
            imfBailoutActive: budget.imfSovereignBailoutActive,
            sovereignRiskAnchor: budget.sovereignRiskAnchor,
            sovereignCrisisState: budget.sovereignCrisisState,
            crisisChoice: budget.crisisChoice,
            lastDefaultTurn: budget.lastDefaultTurn,
          },
          turn
        );
        set["debt.interestRate"] = terms.interestRate;
        set.debtToGdpRatio = terms.debtToGdpRatio;
        set.creditRating = terms.creditRating;
      }

      if (Object.keys(set).length > 0) {
        const filter =
          set.debtToGdpRatio === undefined
            ? { _id: budget._id }
            : {
                _id: budget._id,
                "debt.principal": storedPrincipal,
                gdp: budget.gdp ?? { $exists: false },
                gdpSmoothed: budget.gdpSmoothed ?? { $exists: false },
                sovereignCrisisState: budget.sovereignCrisisState ?? { $exists: false },
                crisisChoice: budget.crisisChoice ?? null,
                lastDefaultTurn: budget.lastDefaultTurn ?? null,
              };
        ops.push({ updateOne: { filter, update: { $set: set } } });
      }
    }

    if (ops.length > 0) {
      const written = await federalBudgetCollection(db).bulkWrite(ops, { ordered: false });
      result.corrected = written.modifiedCount;
      logger.info("BudgetInvariant", "Reconciled federal budgets to their derived values", {
        turn,
        corrected: result.corrected,
        checked: result.checked,
      });
    }
  } catch (error) {
    logger.warn("BudgetInvariant", "Reconcile skipped", { turn, error });
  }
  return result;
}
