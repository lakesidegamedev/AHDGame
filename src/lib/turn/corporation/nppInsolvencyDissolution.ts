import { dissolutionClaimBlock } from "@/lib/corporations/rules/dissolutionClaims";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { isCommandEconomy, isSoeSpared } from "@/lib/constants/commandEconomy";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
} from "@/lib/currency/corporationCapital";
import { withCorporationSettlementLock } from "@/lib/corporations/settlementLock";
import { executeCorporationBondDefaultDissolution } from "@/lib/bonds/executeCorporationBondDefaultDissolution";
import { corporateCashArrearsAnchor } from "@/lib/bonds/corporateCredit";
import { isMateriallyInsolvent } from "./nppInsolvencyRules";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

// NPP-run corps have no owner to dissolve an insolvent or bond-defaulted company, so they
// would bleed liquidCapital negative forever and pollute wealth metrics. Any NPP corps whose
// cash falls below DISSOLUTION_ANCHOR_THRESHOLD, stays insolvent for
// PERSISTENT_INSOLVENCY_GRACE_TURNS, or leaves a bond default unresolved for
// LINGERING_DEFAULT_GRACE_TURNS is wound down through the standard bond-default
// dissolution: sectors pass to NPP successors, share-market exposure settles, and the
// settlement pool is capped at cash plus salvaged sector value so nothing is minted.
// Player, natcorp, and suspended corps are excluded. Work is capped per turn so a
// backlog drains over a few turns instead of stalling one.

// Deep-insolvency trigger, in ₳. Roughly a half starting-capital of debt — well
// past a transient dip, so healthy corps riding a temporary loss are never
// caught; only terminally-underwater ones are. Fires immediately (no grace).
const DISSOLUTION_ANCHOR_THRESHOLD = -1_000_000;
// Consecutive turns of negative effective cash (LC + positive escrow) before a
// slow-bleeding NPP corp is wound down. Long enough to clear cyclical dips,
// short enough to remove zombies within a season.
export const PERSISTENT_INSOLVENCY_GRACE_TURNS = 30;

/** gameConfig.nppInsolvencyGraceTurns when it is a whole number of at least 1, else the default. */
export function insolvencyGraceTurns(configured: number | undefined | null): number {
  return typeof configured === "number" && Number.isInteger(configured) && configured >= 1
    ? configured
    : PERSISTENT_INSOLVENCY_GRACE_TURNS;
}
// Turns a defaulted, unresolved bond may linger before its NPP issuer is wound
// down. The bondTurn auto-resolver gets this many attempts at refinance /
// restructure first; only defaults it could never cure land here.
export const LINGERING_DEFAULT_GRACE_TURNS = 30;
// Max dissolutions per turn — bounds the settlement work on any single turn.
const MAX_DISSOLUTION_ATTEMPTS_PER_TURN = 25;

export async function processNppInsolventCorpDissolution(
  db: Db,
  turn: number
): Promise<{ dissolved: number; candidates: number }> {
  const now = new Date();

  // Soft budget constraint (v2 P1): whether an insolvent command-economy SOE is
  // SPARED or allowed to FOLD is now the per-country Gosbank budget-softness dial
  // (economicFactors.budgetSoftness, 0 hard … 1 soft), written each turn by the
  // command economy phase. SOFT (≥ threshold) → spared, as before (losses persist
  // → more overhang). HARD (< threshold) → the SOE folds via the normal exit
  // (efficiency pressure; the reform nudge flows through the marketization
  // policy-stance term, which reads hard budgets as reformist). NPP default is
  // fairly soft, so a hands-off world keeps the historical spare-everyone shape.
  const gc = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { commandEconomyEnabled: 1, nppInsolvencyGraceTurns: 1 } }
  );
  const commandEconomyEnabled = gc?.commandEconomyEnabled === true;
  const graceTurns = insolvencyGraceTurns(gc?.nppInsolvencyGraceTurns);
  const gs = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1 } }
  );
  const currentYear = gs?.currentYear ?? null;

  let corps = await corporationsCollection(db)
    .find(
      { ceoType: "npp", countryOwnerId: { $exists: false }, suspended: { $ne: true } },
      { projection: SETTLEMENT_HISTORY_EXCLUDED }
    )
    .toArray();
  if (commandEconomyEnabled) {
    // Per-country budget softness (default fairly soft when not yet written).
    const softnessBudgets = await federalBudgetCollection(db)
      .find({}, { projection: { countryId: 1, "economicFactors.budgetSoftness": 1 } })
      .toArray();
    const softnessByCountry = new Map<string, number>();
    for (const b of softnessBudgets) {
      const s = b.economicFactors?.budgetSoftness;
      if (typeof s === "number" && Number.isFinite(s)) softnessByCountry.set(b.countryId, s);
    }
    corps = corps.filter((corp) => {
      if (!isCommandEconomy(corp.countryId, currentYear, commandEconomyEnabled)) return true;
      // Keep as a dissolution candidate only under a HARD budget; soft budgets
      // spare the SOE entirely (no clock stamp, no fold).
      return !isSoeSpared(softnessByCountry.get(corp.countryId));
    });
  }
  if (corps.length === 0) return { dissolved: 0, candidates: 0 };

  const fxByCurrency = await loadFxRatesByCurrency(db);

  // NPP issuers whose bond default has lingered past the auto-resolver's reach.
  const lingeringDefaultIssuerIds = new Set(
    (
      await bondsCollection(db).distinct("corporationId", {
        matured: false,
        defaulted: true,
        defaultedAtTurn: { $lte: turn - LINGERING_DEFAULT_GRACE_TURNS },
        issuerType: { $ne: "sovereign" },
      })
    ).map((id) => String(id))
  );

  // ── Maintain the persistent-insolvency clock ──────────────────────────────
  // Effective cash includes a positive share-buyback escrow because bondTurn
  // treats that as usable cash when covering shortfalls — a corp with negative
  // LC but a fat escrow is not actually insolvent. (Negative escrow — buyback
  // debt — is already reflected as a deeper hole at settlement; the clock
  // deliberately ignores it so this trigger is strictly conservative.)
  const clockOps: AnyBulkWriteOperation<Corporation>[] = [];
  const effectiveAnchorById = new Map<string, number>();
  const insolventSinceById = new Map<string, number>();
  for (const corp of corps) {
    const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const arrearsAnchor = corporateCashArrearsAnchor({
      operatingByCurrency: corp.operatingCashArrearsByCurrency,
      federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
      fxByCurrency,
    });
    const effectiveLocal = (corp.liquidCapital ?? 0) + Math.max(0, corp.shareEscrowBalance ?? 0);
    const effectiveAnchor = corpLiquidCapitalToAnchor(effectiveLocal, corp, fxRate) - arrearsAnchor;
    const idStr = corp._id.toString();
    effectiveAnchorById.set(idStr, effectiveAnchor);

    const stamped = corp.nppInsolventSinceTurn;
    // Immaterial dust against a profitable corp does not start the clock, and
    // clears a stamp it already set.
    const clockRuns = isMateriallyInsolvent(effectiveAnchor, corp.earningsHistory?.at(-1));
    if (clockRuns) {
      const since = stamped ?? turn;
      insolventSinceById.set(idStr, since);
      if (stamped == null) {
        clockOps.push({
          updateOne: {
            filter: { _id: corp._id },
            update: { $set: { nppInsolventSinceTurn: turn, updatedAt: now } },
          },
        });
      }
    } else if (stamped != null) {
      clockOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $unset: { nppInsolventSinceTurn: "" }, $set: { updatedAt: now } },
        },
      });
    }
  }
  if (clockOps.length > 0) {
    await corporationsCollection(db).bulkWrite(clockOps);
  }

  const insolvent = corps
    .filter((corp) => {
      const idStr = corp._id.toString();
      const anchor =
        corpLiquidCapitalToAnchor(
          corp.liquidCapital ?? 0,
          corp,
          fxRateForCorpFromMap(corp, fxByCurrency)
        ) -
        corporateCashArrearsAnchor({
          operatingByCurrency: corp.operatingCashArrearsByCurrency,
          federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
          fxByCurrency,
        });
      // Trigger 1: terminally deep hole — immediate (pre-#3237 behavior).
      if (anchor < DISSOLUTION_ANCHOR_THRESHOLD) return true;
      // Trigger 2: persistently insolvent past the grace window and still
      // effectively cashless this turn.
      const since = insolventSinceById.get(idStr);
      if (since != null && turn - since >= graceTurns) {
        return true;
      }
      // Trigger 3: a bond default the auto-resolver could never cure.
      return lingeringDefaultIssuerIds.has(idStr);
    })
    // Deepest holes first — clear the worst offenders when the per-turn cap bites.
    .sort(
      (a, b) =>
        (effectiveAnchorById.get(a._id.toString()) ?? 0) -
        (effectiveAnchorById.get(b._id.toString()) ?? 0)
    );

  const claimFree = insolvent.filter((corp) => !dissolutionClaimBlock(corp));
  const candidateIds = claimFree.map((corp) => corp._id);
  const [loans, assessments] = candidateIds.length
    ? await Promise.all([
        bankLoansCollection(db)
          .find(
            {
              borrowerType: "corporation",
              borrowerId: { $in: candidateIds },
              status: { $nin: ["repaid", "rejected"] },
              $or: [{ outstanding: { $gt: 0 } }, { status: "pending" }],
            },
            { projection: { borrowerId: 1 } }
          )
          .toArray(),
        supplyAgreementsCollection(db)
          .find(
            { "transferPricingPendingAssessment.liableCorpId": { $in: candidateIds.map(String) } },
            { projection: { transferPricingPendingAssessment: 1 } }
          )
          .toArray(),
      ])
    : [[], []];
  const encumbered = new Set([
    ...loans.flatMap((loan) => (loan.borrowerId ? [String(loan.borrowerId)] : [])),
    ...assessments.flatMap((agreement) =>
      agreement.transferPricingPendingAssessment
        ? [agreement.transferPricingPendingAssessment.liableCorpId]
        : []
    ),
  ]);
  // Creditors retain their estate; ordinary voluntary liquidation cannot discharge their claims.
  const eligible = claimFree.filter((corp) => !encumbered.has(String(corp._id)));
  let attempted = 0;
  let dissolved = 0;
  // Forensics/alt-detection audit spine (plan §3.1, T2.7) — an NPP corp
  // being wound down is a real "silent state change" (it disappears from
  // the wealth list, index-fund NAVs, etc. with nobody having acted), so
  // each dissolution gets its own entry (bounded by MAX_DISSOLUTION_ATTEMPTS_PER_TURN
  // = 25, never unbounded). Collected and flushed with ONE `recordAuditBulk`
  // call after the loop, not per-corp.
  const actionAuditEntries: ActionAuditInput[] = [];
  if (eligible.length < insolvent.length)
    actionAuditEntries.push({
      source: "turn",
      category: "corp",
      action: "corp.auto_liquidate_deferred",
      phase: "corporationTurn",
      subject: { type: "corpBatch", name: "Creditor-backed insolvent estates" },
      outcome: "ok",
      turn,
      meta: {
        deferred: insolvent.length - eligible.length,
        reason: "unsettled_creditor_claims",
        preserved: true,
      },
    });
  for (const corp of eligible) {
    if (attempted >= MAX_DISSOLUTION_ATTEMPTS_PER_TURN) break;
    attempted += 1;
    try {
      const result = await withCorporationSettlementLock(
        db,
        corp._id,
        "bondSettlementInProgressAt",
        now,
        (db) =>
          executeCorporationBondDefaultDissolution(db, corp, {
            requireDefaultedBonds: false,
            exitReason: "npp_insolvency",
            turn,
          })
      );
      // null → settlement already in progress elsewhere; skip, it'll be retried
      // next turn if still insolvent.
      if (result) {
        dissolved += 1;
        console.log(
          `[nppInsolvency] dissolved insolvent NPP corp ${corp.name} (${corp._id}) — liquidCapital ${Math.round(corp.liquidCapital ?? 0)}`
        );
        actionAuditEntries.push({
          source: "turn",
          category: "corp",
          action: "corp.auto_liquidate",
          phase: "corporationTurn",
          subject: { type: "corporation", id: corp._id.toString(), name: corp.name },
          outcome: "ok",
          turn,
          meta: {
            reason: "npp_insolvency",
            liquidCapital: Math.round(corp.liquidCapital ?? 0),
          },
        });
      }
    } catch (err) {
      console.error(
        `[nppInsolvency] failed to dissolve insolvent NPP corp ${corp._id.toString()}:`,
        err
      );
    }
  }
  if (actionAuditEntries.length > 0) {
    recordAuditBulk(actionAuditEntries);
  }

  return { dissolved, candidates: insolvent.length };
}
