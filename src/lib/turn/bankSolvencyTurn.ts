import { processFinancialCrisisGuarantees } from "@/lib/crises/financialCrisisGuarantees";
import { ensureBankFailureResponseWindow } from "@/lib/crises/bankFailureResponseWindow";
/**
 * Bank runs and depositor protection. processBankSolvencyTurn evaluates bank
 * confidence, returns fleeing household deposits with their cash, and resolves
 * failed banks through deposit insurance and the creditor waterfall.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { BankCharter } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadBankingPolicy, type BankingPolicySnapshot } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { recordBankingStage } from "@/lib/banking/telemetry";
import { archiveCharter } from "@/lib/banking/charterHistory";
import { notifyBankFailure } from "@/lib/banking/failureNotice";
import { getCashReserves } from "@/lib/banking/bankCash";
import { turnMoveKey } from "@/lib/banking/moneyMove";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { oid } from "@/lib/banking/rules/boundary";
import { computeConfidence, type ConfidenceBand } from "@/lib/banking/rules/confidence";
import { resolveFailedBankDepositors } from "@/lib/banking/insurance";
import { unwindPropBookToCashReserves } from "@/lib/banking/supervision";
import {
  computePropEquityBase,
  forceLiquidateToLeverageCap,
  markBook,
} from "@/lib/banking/propTrading";
import { getReserveRequirement } from "@/lib/banking/reserves";
import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { discountWindowStigma } from "@/lib/banking/rules/discountWindow";
import { isDepositTakingCharter } from "@/lib/banking/charterKinds";
import { charterMay } from "@/lib/banking/rules/capabilities";
import {
  bankEquity,
  borrowingsFromCharter,
  cashBackedDeposits,
  RUN_FAILURE_COVER_FRACTION,
  totalBorrowings,
} from "@/lib/banking/rules/balanceSheet";
import {
  CONTAGION_PANIC_TURNS,
  FLIGHT_RATE_BY_BAND,
  INSOLVENCY_CURE_TURNS,
  depositFlight,
  depositTakerVerdict,
  propBankFails,
} from "@/lib/banking/rules/solvency";
import { notifyBankInsolvencyCure } from "@/lib/banking/insolvencyNotice";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { interbankLoansCollection } from "@/lib/db/repositories/interbankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

// Defined in the rules zone; re-exported for the turn's tests and dashboards.
export { CONTAGION_PANIC_TURNS, FLIGHT_RATE_BY_BAND, RUN_FAILURE_COVER_FRACTION };

export type BankSolvencyTurnSummary = {
  banksEvaluated: number;
  /** Total NPC deposit face value that fled back to externalBroadMoney. */
  fled: number;
  failures: number;
  /** Peers that received a contagion panic bump this turn. */
  contagionTriggered: number;
  /** Failed charters whose depositors were resolved this turn. */
  depositorsResolved: number;
  /** Fund + Treasury outflows that re-backed kept deposits. */
  insurancePaid: number;
  /** Total player excess haircut face value. */
  haircutsApplied: number;
  /** Banks whose prop book was force-liquidated for leverage breach. */
  forcedLiquidations: number;
};

const ZERO_SUMMARY: BankSolvencyTurnSummary = {
  banksEvaluated: 0,
  fled: 0,
  failures: 0,
  contagionTriggered: 0,
  depositorsResolved: 0,
  insurancePaid: 0,
  haircutsApplied: 0,
  forcedLiquidations: 0,
};

function isPropRunningCharter(charter: BankCharter | undefined): charter is BankCharter {
  return charterMay(charter, "proprietaryTrading");
}

type EvalResult = {
  corpId: ObjectId;
  currency: CurrencyCode;
  confidence: number;
  warningBand: ConfidenceBand;
  npcDeposits: number;
  totalDeposits: number;
  panicTurnsBefore: number;
  failed: boolean;
  fled: number;
  isDepositTaking: boolean;
  /** Open cure window stamp, or null when the bank's equity is not negative. */
  insolventSinceTurn: number | null;
  /** The stamp the charter carried before this pass. */
  insolventSinceBefore: number | null;
};

/**
 * Private-bank solvency: prop-book mark-to-market, confidence/warning band,
 * NPC deposit flight on amber/red, run failure, depositor resolution, contagion.
 *
 * Runs immediately AFTER recomputeSharePrices so prop-book marking lands against
 * fresh equity / index / bond / FX prices.
 *
 * `turn` is the in-flight turn number from the registry (`newTurn`).
 */
export async function processBankSolvencyTurn(
  db: Db,
  turn: number,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<BankSolvencyTurnSummary> {
  const policy = await loadBankingPolicy(db);
  if (!policy.privateBanking) {
    return { ...ZERO_SUMMARY };
  }

  const propEnabled = policy.propTrading;

  const corps = await (
    await getCorporationsCollection(db)
  )
    .find(
      {
        "bankCharter.status": "active",
        "bankCharter.type": { $in: ["retail", "universal", "investment"] },
      },
      // Candidate filtering needs only the charter; the cohort's full docs are
      // loaded together once the candidates are known.
      { projection: { bankCharter: 1 }, batchSize: 500 }
    )
    .toArray();

  const candidates: Corporation[] = [];
  for (const corp of corps) {
    const charter = corp.bankCharter;
    if (!charter || charter.status !== "active") continue;
    if (charter.lastSolvencyTurn === turn) continue;
    const depositTaking = isDepositTakingCharter(charter);
    const propRunning = propEnabled && isPropRunningCharter(charter);
    // Investment banks enter the solvency pass once they can run a prop book.
    if (!depositTaking && !propRunning) continue;
    candidates.push(corp);
  }

  const summary: BankSolvencyTurnSummary = { ...ZERO_SUMMARY };

  if (candidates.length > 0) {
    const currencies = [
      ...new Set(candidates.map((corp) => corp.bankCharter!.currency as CurrencyCode)),
    ];
    const candidateIds = candidates.map((corp) => corp._id);
    // The per-bank live read below used one findOne per candidate. Load the
    // full documents once up front; no bank's evaluation writes another bank's
    // document, so the cohort snapshot is the same one each findOne returned.
    const [reservePairs, loanExposureByBank, liveCorps] = await Promise.all([
      Promise.all(
        currencies.map(
          async (currency) => [currency, await getReserveRequirement(db, currency)] as const
        )
      ),
      loadLoanExposureByBank(db, candidates, turn),
      (await getCorporationsCollection(db))
        .find(
          { _id: { $in: candidateIds } },
          {
            projection: {
              name: 1,
              userId: 1,
              countryId: 1,
              liquidCapital: 1,
              bankCharter: 1,
              bankPropBookRevision: 1,
              bankUnderwritingFunding: 1,
            },
            batchSize: 500,
          }
        )
        .toArray(),
    ]);
    const liveById = new Map(liveCorps.map((corp) => [corp._id.toString(), corp]));
    const reserveByCurrency = new Map<CurrencyCode, number>(reservePairs);
    const evals: EvalResult[] = [];
    const evaluated = new Map<string, NonNullable<Awaited<ReturnType<typeof evaluateOneBank>>>>();
    const centralBankLocks = new KeyedQueue();

    const solvencyStarted = Date.now();
    await runInLanes(candidates, 8, async (corp) => {
      await centralBankLocks.run([`centralBanks:${corp.bankCharter!.currency}`], async () => {
        const result = await evaluateOneBank(
          db,
          turn,
          corp,
          liveById.get(corp._id.toString()),
          reserveByCurrency,
          loanExposureByBank,
          policy,
          lawLeversByCountry
        );
        if (!result) return;
        evaluated.set(corp._id.toString(), result);
      });
    });
    for (const corp of candidates) {
      const result = evaluated.get(corp._id.toString());
      if (!result) continue;
      evals.push(result.row);
      summary.banksEvaluated += 1;
      summary.fled += result.row.fled;
      if (result.row.failed) summary.failures += 1;
      if (result.forcedLiquidation) summary.forcedLiquidations += 1;
    }
    recordBankingStage(db, turn, "solvency", Date.now() - solvencyStarted);

    // Contagion: every OTHER active deposit-taking charter in the same currency.
    const newlyPanicked = new Map<string, number>();
    if (policy.contagion) {
      const failedByCurrency = new Map<CurrencyCode, ObjectId[]>();
      for (const row of evals) {
        if (!row.failed || !row.isDepositTaking) continue;
        const list = failedByCurrency.get(row.currency) ?? [];
        list.push(row.corpId);
        failedByCurrency.set(row.currency, list);
      }

      if (failedByCurrency.size > 0) {
        const peers = await (
          await getCorporationsCollection(db)
        )
          .find(
            {
              "bankCharter.status": "active",
              "bankCharter.type": { $in: ["retail", "universal"] },
            },
            { projection: { _id: 1, bankCharter: 1 }, batchSize: 500 }
          )
          .toArray();

        for (const [currency, failedIds] of failedByCurrency) {
          const failedHex = new Set(failedIds.map((id) => id.toString()));
          for (const peer of peers) {
            if (!isDepositTakingCharter(peer.bankCharter)) continue;
            if (peer.bankCharter.currency !== currency) continue;
            const peerHex = peer._id.toString();
            if (failedHex.has(peerHex)) continue;
            const existing = peer.bankCharter.panicTurns ?? 0;
            const next = Math.max(existing, CONTAGION_PANIC_TURNS);
            newlyPanicked.set(peerHex, next);
          }
        }
      }
    }

    const healthWrites: AnyBulkWriteOperation<Corporation>[] = [];
    for (const row of evals) {
      const hex = row.corpId.toString();
      if (row.failed) {
        continue;
      }

      let panicTurns: number;
      if (newlyPanicked.has(hex)) {
        panicTurns = newlyPanicked.get(hex)!;
        newlyPanicked.delete(hex);
        summary.contagionTriggered += 1;
      } else {
        panicTurns = Math.max(0, row.panicTurnsBefore - 1);
      }

      healthWrites.push({
        updateOne: {
          filter: {
            _id: row.corpId,
            "bankCharter.status": "active",
            $or: [
              { "bankCharter.lastSolvencyTurn": { $ne: turn } },
              { "bankCharter.lastSolvencyTurn": { $exists: false } },
            ],
          },
          update: {
            $set: {
              "bankCharter.confidence": row.confidence,
              "bankCharter.warningBand": row.warningBand,
              "bankCharter.npcDeposits": row.npcDeposits,
              "bankCharter.totalDeposits": row.totalDeposits,
              "bankCharter.panicTurns": panicTurns,
              "bankCharter.lastSolvencyTurn": turn,
              updatedAt: new Date(),
            },
          },
        },
      });
    }
    // Cure-window stamps change rarely, so only the banks whose stamp moved are
    // written, in one round trip.
    const cureWrites: AnyBulkWriteOperation<Corporation>[] = [];
    for (const row of evals) {
      if (row.failed || row.insolventSinceTurn === row.insolventSinceBefore) continue;
      cureWrites.push({
        updateOne: {
          filter: { _id: row.corpId, "bankCharter.status": "active" as const },
          update:
            row.insolventSinceTurn === null
              ? { $unset: { "bankCharter.insolventSinceTurn": "" as const } }
              : { $set: { "bankCharter.insolventSinceTurn": row.insolventSinceTurn } },
        },
      });
    }

    const panicWrites: AnyBulkWriteOperation<Corporation>[] = [];
    for (const [hex, panicTurns] of newlyPanicked) {
      summary.contagionTriggered += 1;
      panicWrites.push({
        updateOne: {
          filter: { _id: new ObjectId(hex), "bankCharter.status": "active" },
          update: {
            $set: {
              "bankCharter.panicTurns": panicTurns,
              updatedAt: new Date(),
            },
          },
        },
      });
    }
    const writeBatches: Promise<unknown>[] = [];
    if (healthWrites.length > 0) {
      writeBatches.push(corporationsCollection(db).bulkWrite(healthWrites, { ordered: false }));
    }
    if (cureWrites.length > 0) {
      writeBatches.push(corporationsCollection(db).bulkWrite(cureWrites, { ordered: false }));
    }
    if (panicWrites.length > 0) {
      writeBatches.push(corporationsCollection(db).bulkWrite(panicWrites, { ordered: false }));
    }
    if (writeBatches.length > 0) {
      await Promise.all(writeBatches);
    }
  }

  await processFinancialCrisisGuarantees(db, turn, policy);

  const unresolved = await (
    await getCorporationsCollection(db)
  )
    .find(
      {
        "bankCharter.status": "failed",
        "bankCharter.depositorsResolvedTurn": { $exists: false },
      },
      { projection: { _id: 1 }, batchSize: 500 }
    )
    .toArray();

  const resolutionStarted = Date.now();
  for (const failed of unresolved) {
    const resolution = await resolveFailedBankDepositors(db, failed._id, turn, lawLeversByCountry);
    if (!resolution.resolved) continue;
    summary.depositorsResolved += 1;
    summary.insurancePaid += resolution.insurancePaid;
    summary.haircutsApplied += resolution.haircutsApplied;
  }
  if (unresolved.length > 0) {
    recordBankingStage(db, turn, "resolution", Date.now() - resolutionStarted);
  }

  return summary;
}

async function evaluateOneBank(
  db: Db,
  turn: number,
  corp: Corporation,
  live: Corporation | undefined,
  reserveByCurrency: Map<CurrencyCode, number>,
  loanExposureByBank: Map<string, LoanExposure>,
  policy: BankingPolicySnapshot,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<{ row: EvalResult; forcedLiquidation: boolean } | null> {
  const propEnabled = policy.propTrading;
  if (
    !live?.bankCharter ||
    live.bankUnderwritingFunding ||
    live.bankCharter.lastSolvencyTurn === turn
  ) {
    return null;
  }

  let charter = live.bankCharter;
  const depositTaking = isDepositTakingCharter(charter);
  const propRunning = propEnabled && isPropRunningCharter(charter);
  if (!depositTaking && !propRunning) {
    return null;
  }

  const currency = charter.currency as CurrencyCode;
  // The BANK's ring-fenced cash, not the holding company's treasury. Reading
  // `live.liquidCapital` here after the ring-fence would have compared the
  // parent's balance against the bank's deposit obligations: once the migration
  // moves cash onto the charter, `cover` collapses to posted capital alone and
  // every deposit-taking bank fails its liquidity test on the next pass.
  let cashReserves = getCashReserves(charter);
  let npcDeposits = Math.max(0, charter.npcDeposits ?? 0);
  const totalLoans = Math.max(0, charter.totalLoans ?? 0);
  let totalDeposits = Math.max(0, charter.totalDeposits ?? 0);
  const panicTurnsBefore = Math.max(0, charter.panicTurns ?? 0);
  let forcedLiquidation = false;

  // Mark prop book before confidence so leverage / equity use fresh prices.
  if (propRunning) {
    const beforeMarkCharter = charter;
    const marked = await markBook(db, charter);
    const liq = await forceLiquidateToLeverageCap(
      db,
      corp._id,
      cashReserves,
      charter,
      marked,
      live.bankPropBookRevision,
      corp.name,
      turn,
      { playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, currency) }
    );
    if (liq.stale) return null;
    cashReserves = liq.cashReserves;
    charter = liq.charter;
    forcedLiquidation = liq.forced;
    if (!liq.forced) {
      const markedUpdate = await (
        await getCorporationsCollection(db)
      ).updateOne(
        {
          _id: corp._id,
          bankCharter: beforeMarkCharter,
          "bankCharter.status": "active",
          bankPropBookRevision:
            live.bankPropBookRevision === undefined
              ? { $exists: false }
              : live.bankPropBookRevision,
        },
        {
          $set: {
            bankPropBookRevision: (live.bankPropBookRevision ?? 0) + 1,
            "bankCharter.propBook": marked.positions,
            "bankCharter.propBookMarkValue": marked.propBookMarkValue,
            updatedAt: new Date(),
          },
        }
      );
      if (markedUpdate.matchedCount !== 1) return null;
      charter = {
        ...charter,
        propBook: marked.positions,
        propBookMarkValue: marked.propBookMarkValue,
      };
    }
  }

  if (!reserveByCurrency.has(currency)) {
    reserveByCurrency.set(currency, await getReserveRequirement(db, currency));
  }
  const reserveRatioRequired = reserveByCurrency.get(currency) ?? 0;

  const exposure = loanExposureByBank.get(corp._id.toString());
  const arrearsOutstanding = exposure?.arrears ?? 0;
  const defaultsLastTurn = (exposure?.retailDefaults ?? 0) + (exposure?.interbankDefaults ?? 0);

  const postedCapital = Math.max(0, charter.postedCapital ?? 0);
  const bankCountryId = live.countryId ?? getCountryIdForCurrency(currency);
  const capitalOffsetPp = lawLever(lawLeversByCountry?.get(bankCountryId), "bankCapitalOffsetPp");
  const { confidence, band } = computeConfidence({
    cashReserves,
    liquidSecurities: Math.max(0, charter.sovereignTreasuryMarkValue ?? 0),
    postedCapital,
    // The cash-backed base. Player pointer deposits are excluded for the same
    // reason they are excluded from the reserve requirement; once the
    // currency's savings accounts are authoritative they are cash the bank
    // holds and a liability it owes, and they count.
    cashBackedDeposits:
      Math.max(0, npcDeposits) +
      (savingsReadsAuthoritative(policy, currency) ? Math.max(0, charter.playerDeposits ?? 0) : 0),
    totalLoans,
    reserveRatioRequired,
    arrearsOutstanding,
    defaultsLastTurn,
    panicTurns: panicTurnsBefore,
    forcedLiquidation,
    discountWindowStigma: discountWindowStigma(charter, {
      playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, currency),
    }),
    capitalOffsetPp,
  });

  let fled = 0;
  if (depositTaking) {
    const priorBand = charter.warningBand;
    if (priorBand === "amber" || priorBand === "red") {
      const outflow = depositFlight({ priorBand, npcDeposits, cashReserves });
      const flightKey = turnMoveKey("solvency-deposit-flight", corp._id.toString(), turn);
      // An empty vault can be the result of an unfinished debit. Leave that
      // bank for recovery before testing failure against half-delivered cash.
      if (outflow === 0) {
        const unfinished = await bankMoneyMovesCollection<{ _id: string; status?: string }>(
          db
        ).findOne(
          {
            _id: flightKey,
            status: "partial",
          },
          // Existence only: recovery loads the record it needs.
          { projection: { _id: 1 } }
        );
        if (unfinished) return null;
      }
      const cbDocId = getBankId(getCountryIdForCurrency(currency));
      const flightMove = await settleTransition(db, {
        key: flightKey,
        kind: "solvency_deposit_flight",
        turn,
        currency,
        legs:
          outflow > 0
            ? [
                {
                  kind: "debit",
                  amount: outflow,
                  collection: "corporations",
                  filter: { _id: oid(corp._id.toString()) },
                  path: "bankCharter.cashReserves",
                  note: "fleeing depositors drain the vault",
                },
                {
                  kind: "credit",
                  amount: outflow,
                  collection: "centralBanks",
                  filter: { _id: cbDocId },
                  path: "externalBroadMoney",
                  note: "fled deposits return to the household pool",
                },
              ]
            : [],
        projections: [
          {
            collection: "corporations",
            filter: { _id: oid(corp._id.toString()), "bankCharter.status": "active" },
            update: {
              $inc: {
                "bankCharter.npcDeposits": -outflow,
                "bankCharter.totalDeposits": -outflow,
              },
            },
            note: "deposit liabilities leave with the withdrawn cash",
          },
        ],
        event: { kind: "account.withdrawn", command: "bank.solvency.flight", amount: outflow },
      });
      if (flightMove.status === "partial" || flightMove.status === "rejected" || flightMove.error)
        return null;
      const afterFlight = await (
        await getCorporationsCollection(db)
      ).findOne({ _id: corp._id }, { projection: { bankCharter: 1 } });
      if (!afterFlight?.bankCharter) return null;
      const settledCharter = afterFlight.bankCharter;
      // Replays may have loaded the already-reduced balances at the start of
      // this pass. Read what landed instead of subtracting a fresh quote.
      fled = Math.max(0, npcDeposits - Math.max(0, settledCharter.npcDeposits ?? 0));
      npcDeposits = Math.max(0, settledCharter.npcDeposits ?? 0);
      cashReserves = getCashReserves(settledCharter);
      totalDeposits = Math.max(0, settledCharter.totalDeposits ?? 0);
    }
  }

  const priorBand = charter.warningBand;
  const equityBase = computePropEquityBase(cashReserves, { ...charter, npcDeposits }, undefined, {
    playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, currency),
  });

  let fails = false;
  let insolventSinceTurn: number | null = null;
  let effectiveBand: ConfidenceBand = band;
  if (depositTaking) {
    const playerDepositsAreLiabilities = savingsReadsAuthoritative(policy, currency);
    const liveSheet = { ...charter, cashReserves, npcDeposits };
    // Cash-backed base only, matching bankingTurn's reserve requirement. Not
    // `+ postedCapital`: posted capital is a memo of cash already inside the
    // reserve balance, so adding it counted the same money twice.
    const verdict = depositTakerVerdict({
      turn,
      // Realized credit losses can exhaust equity before a cash run. Include
      // marked securities here: the conservative distribution-capital measure
      // deliberately excludes them, but purchased assets still back the estate.
      netAssets:
        bankEquity(liveSheet, { playerDepositsAreLiabilities }) +
        Math.max(0, charter.propBookMarkValue ?? 0),
      owed:
        cashBackedDeposits(liveSheet, { playerDepositsAreLiabilities }) +
        totalBorrowings(borrowingsFromCharter(charter)),
      insolventSinceTurn: charter.insolventSinceTurn,
      priorBand,
      cashReserves,
      liquidSecurities: Math.max(0, charter.sovereignTreasuryMarkValue ?? 0),
      requiredLiquidity:
        reserveRatioRequired *
        (npcDeposits +
          (playerDepositsAreLiabilities ? Math.max(0, charter.playerDeposits ?? 0) : 0)),
    });
    fails = verdict.outcome === "fail";
    if (verdict.outcome === "cure") {
      insolventSinceTurn = verdict.insolventSinceTurn;
      // Never leave a bank in active cure countdown displaying green.
      if (effectiveBand === "green") effectiveBand = "amber";
      // A healthy-looking bank must never be closed without notice: the owner
      // hears the size of the hole and the deadline the turn it opens.
      if (typeof charter.insolventSinceTurn !== "number") {
        await notifyBankInsolvencyCure(db, {
          corporationId: corp._id,
          bankName: live.name ?? corp.name,
          userId: live.userId,
          currency,
          deficit: verdict.deficit,
          openedTurn: verdict.insolventSinceTurn,
          deadlineTurn: verdict.deadlineTurn,
        });
      }
    }
  } else if (propRunning) {
    // Investment banks get the same cure window and notice before closure
    // instead of failing instantaneously when equity dips to zero under red band.
    if (propBankFails({ band, equityBase })) {
      const since =
        typeof charter.insolventSinceTurn === "number" && charter.insolventSinceTurn <= turn
          ? charter.insolventSinceTurn
          : turn;
      const deadlineTurn = since + INSOLVENCY_CURE_TURNS;
      if (turn >= deadlineTurn) {
        fails = true;
      } else {
        insolventSinceTurn = since;
        if (typeof charter.insolventSinceTurn !== "number") {
          await notifyBankInsolvencyCure(db, {
            corporationId: corp._id,
            bankName: live.name ?? corp.name,
            userId: live.userId,
            currency,
            deficit: Math.max(0, -equityBase),
            openedTurn: since,
            deadlineTurn,
          });
        }
      }
    }
  }

  if (fails) {
    // Liquidate any proprietary book into cash reserves and release bond
    // holder rows back to publicFloat before marking the bank failed; wiping
    // `propBook` directly strands `bonds.holders[]` earning coupons and
    // matured principal for the parent corporation. Re-read the live charter
    // so `settlePropBookChange`'s exact-document guard always matches.
    if ((charter.propBook?.length ?? 0) > 0 || (charter.propBookMarkValue ?? 0) > 0) {
      const freshForUnwind = await (
        await getCorporationsCollection(db)
      ).findOne(
        { _id: corp._id, "bankCharter.status": "active" },
        { projection: { name: 1, bankCharter: 1, bankPropBookRevision: 1 } }
      );
      if (!freshForUnwind?.bankCharter) return null;
      const unwound = await unwindPropBookToCashReserves(
        db,
        {
          _id: corp._id,
          name: freshForUnwind.name ?? corp.name,
          bankCharter: freshForUnwind.bankCharter,
          bankPropBookRevision: freshForUnwind.bankPropBookRevision,
        },
        turn,
        { operation: "failure_unwind", reason: "bank_failure_prop_unwind" }
      );
      if (unwound === null) return null;
      cashReserves = (freshForUnwind.bankCharter.cashReserves ?? cashReserves) + unwound;
      charter = {
        ...charter,
        cashReserves,
        propBook: [],
        propBookMarkValue: 0,
      };
    }

    const failedCharter: BankCharter = {
      ...charter,
      status: "failed",
      failedTurn: turn,
      confidence,
      warningBand: effectiveBand,
      npcDeposits,
      totalDeposits,
      lastSolvencyTurn: turn,
    };
    const failed = await (
      await getCorporationsCollection(db)
    ).updateOne(
      {
        _id: corp._id,
        bankUnderwritingFunding: { $exists: false },
        "bankCharter.status": "active",
        $or: [
          { "bankCharter.lastSolvencyTurn": { $ne: turn } },
          { "bankCharter.lastSolvencyTurn": { $exists: false } },
        ],
      },
      {
        $set: {
          "bankCharter.status": "failed",
          "bankCharter.failedTurn": turn,
          "bankCharter.confidence": confidence,
          "bankCharter.warningBand": effectiveBand,
          "bankCharter.npcDeposits": npcDeposits,
          "bankCharter.totalDeposits": totalDeposits,
          // Interbank and central bank claims are NOT cleared here any more.
          // Clearing them at failure meant the resolution waterfall, which runs
          // in a later sweep this same turn, found nothing to pay: the lenders
          // and the central bank were written off before anyone checked whether
          // the estate could cover them. They are settled, in priority order,
          // by `returnDepositBook`.
          "bankCharter.lastSolvencyTurn": turn,
          updatedAt: new Date(),
        },
      }
    );
    if (failed.modifiedCount === 1) {
      await Promise.all([
        archiveCharter(db, corp._id, failedCharter, turn, "failed"),
        writeOffLenderSideInterbankOnFailure(db, corp._id, turn),
        notifyBankFailure(db, {
          corporationId: corp._id,
          bankName: corp.name,
          userId: corp.userId,
          turn,
          depositTaking,
        }),
      ]);
      emitBankingAuditEvent(
        {
          kind: "bank.failed",
          command: depositTaking ? "bank.solvency.run" : "bank.solvency.insolvency",
          turn,
          outcome: "ok",
          currency,
          bankId: corp._id.toString(),
          statusBefore: "active",
          statusAfter: "failed",
          amount: npcDeposits,
          meta: {
            charterType: charter.type,
            confidence,
            band,
            cashReserves,
            totalLoans,
            equityBase,
          },
        },
        db
      );
    }
  }

  // Give the responsible domestic offices a short response window while the
  // bank is still active. A bank already determined insolvent above proceeds
  // directly to the existing same-turn estate and depositor waterfall.
  if (!fails && band === "red" && live.countryId) {
    await ensureBankFailureResponseWindow(db, {
      bankId: corp._id,
      countryId: live.countryId,
      charteredTurn: charter.charteredTurn,
      currentTurn: turn,
    });
  }

  return {
    row: {
      corpId: corp._id,
      currency,
      confidence,
      warningBand: effectiveBand,
      npcDeposits,
      totalDeposits,
      panicTurnsBefore,
      failed: fails,
      fled,
      isDepositTaking: depositTaking,
      insolventSinceTurn,
      insolventSinceBefore:
        typeof charter.insolventSinceTurn === "number" ? charter.insolventSinceTurn : null,
    },
    forcedLiquidation,
  };
}

/**
 * On failure, the loans this bank made AS A LENDER die with it.
 *
 * Borrowers keep the cash and the asset is written off: chasing an interbank
 * borrower early because its lender failed is a second failure, not a
 * recovery.
 *
 * Claims AGAINST this bank are NOT touched here. They are settled in priority
 * order by `returnDepositBook`, which runs in the resolution sweep later this
 * turn.
 */
async function writeOffLenderSideInterbankOnFailure(
  db: Db,
  failedCorpId: ObjectId,
  turn: number
): Promise<void> {
  await interbankLoansCollection(db).updateMany(
    {
      lenderCorporationId: failedCorpId,
      status: "current",
    },
    {
      $set: {
        status: "defaulted",
        lastProcessedTurn: turn,
      },
    }
  );
}

type LoanExposure = { arrears: number; retailDefaults: number; interbankDefaults: number };

async function loadLoanExposureByBank(
  db: Db,
  candidates: readonly Corporation[],
  turn: number
): Promise<Map<string, LoanExposure>> {
  const ids = candidates.map((corp) => corp._id);
  const [retailRows, interbankRows] = await Promise.all([
    bankLoansCollection(db)
      .aggregate<{ _id: { bankCorporationId: ObjectId; status: string }; total: number }>([
        {
          $match: {
            bankCorporationId: { $in: ids },
            borrowerType: { $in: ["character", "corporation"] },
            $or: [{ status: "arrears" }, { status: "defaulted", lastProcessedTurn: turn }],
          },
        },
        {
          $group: {
            _id: { bankCorporationId: "$bankCorporationId", status: "$status" },
            total: { $sum: "$outstanding" },
          },
        },
      ])
      .toArray(),
    interbankLoansCollection(db)
      .aggregate<{ _id: ObjectId; total: number }>([
        {
          $match: {
            lenderCorporationId: { $in: ids },
            status: "defaulted",
            lastProcessedTurn: turn,
          },
        },
        { $group: { _id: "$lenderCorporationId", total: { $sum: "$outstanding" } } },
      ])
      .toArray(),
  ]);
  const exposures = new Map<string, LoanExposure>();
  const forBank = (id: string) => {
    const existing = exposures.get(id);
    if (existing) return existing;
    const created = { arrears: 0, retailDefaults: 0, interbankDefaults: 0 };
    exposures.set(id, created);
    return created;
  };
  for (const row of retailRows) {
    if (!row._id?.bankCorporationId) continue;
    const exposure = forBank(String(row._id.bankCorporationId));
    const total = Number.isFinite(row.total) ? row.total : 0;
    if (row._id.status === "arrears") exposure.arrears = total;
    if (row._id.status === "defaulted") exposure.retailDefaults = total;
  }
  for (const row of interbankRows) {
    if (!row._id) continue;
    forBank(String(row._id)).interbankDefaults = Number.isFinite(row.total) ? row.total : 0;
  }
  return exposures;
}
