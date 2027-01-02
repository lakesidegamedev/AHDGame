import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { creditRegionalExtractionReceipt } from "@/lib/extraction/creditRegionalExtractionReceipt";
import { createHash } from "node:crypto";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { StateBudget } from "@/lib/db/types/budget";
import type { NotificationInput } from "@/lib/notifications";
import { createNotifications } from "@/lib/notifications";
import { getExtractionContractsCollection } from "@/lib/db/collections/extractionContracts";
import { getStateResourceCapacityCollection } from "@/lib/db/collections/stateResourceCapacity";
import { creditTreasury } from "@/lib/budget/treasurySpend";
import { emitTx, emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import {
  loadFxRatesByCurrency,
  anchorToCorpLiquidCapital,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import {
  EXTRACTABLE_RESOURCES,
  COMMODITY_BASE_PRICES,
  COMMODITY_LABELS,
} from "@/lib/constants/commodities";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import { CONTRACT_DEFAULT_MISSED_PAYMENTS } from "@/lib/constants/prospecting";
import { loadTreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import { cashCreditLegTarget } from "@/lib/resetFinance/treasuryTarget";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import {
  resumeSettlement,
  settleTransition,
  type SettlementResult,
} from "@/lib/banking/settlementJournal";
import { oid, type BankingTransition } from "@/lib/banking/rules/boundary";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveExtractionRoyaltyMult } from "@/lib/turn/corporation/lawLeverLookups";

export interface ExtractionContractSettlementOptions {
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
}

export interface ContractSettlementResult {
  contractsSettled: number;
  royaltiesPaid: number;
  paymentsMissed: number;
  contractsDefaulted: number;
  offersExpired: number;
  contractsExpired: number;
  totalRoyaltyAnchor: number;
  /** Contracts whose issuer credit failed after the corp debit; the debit was
   * refunded and the settlement stamp rolled back so the retry re-charges. */
  errors: number;
}

/**
 * Royalty due for one turn, in ANCHOR units.
 *
 * royaltyDue = royaltyRatePerTurn × share × stateCapacity[resource] × price.
 * Commodity prices and COMMODITY_BASE_PRICES are anchor-calibrated, so the
 * product is anchor-denominated; the caller converts to the corp's and issuer's
 * currencies for the debit and credit legs.
 */
export function royaltyDueAnchor(
  royaltyRatePerTurn: number,
  share: number,
  stateCapacityUnits: number,
  priceAnchor: number,
  royaltyMult = 1
): number {
  if (royaltyRatePerTurn <= 0 || share <= 0 || stateCapacityUnits <= 0 || priceAnchor <= 0) {
    return 0;
  }
  const base = royaltyRatePerTurn * share * stateCapacityUnits * priceAnchor;
  if (royaltyMult === 1) return base;
  const mult = Number.isFinite(royaltyMult) ? Math.max(0.5, Math.min(1.8, royaltyMult)) : 1;
  return base * mult;
}

function stableRoyaltyLogId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

interface FrozenRoyaltyQuote {
  turn: number;
  anchorAmount: number;
  amountCorp: number;
  sourceCurrency: CurrencyCode;
  sourceLocalPerAnchor: number;
  amountTreasury: number;
  treasuryCurrency: CurrencyCode;
  treasuryLocalPerAnchor: number;
  metadata: {
    contractId: string;
    stateId: string;
    resource: string;
    grantedByLevel: string;
  };
}

interface FundedRoyaltyReceipt {
  _id: string;
  turn?: number;
  event?: { meta?: Record<string, unknown> };
}

function isCompletedSettlement(result: SettlementResult): boolean {
  return result.status === "applied" || (result.status === "replayed" && !result.error);
}

function isValuedQuoteConflict(result: SettlementResult): boolean {
  return (
    result.status === "rejected" &&
    result.error?.includes("already owns a different valued settlement quote") === true
  );
}

function parseFrozenRoyaltyQuote(receipt: FundedRoyaltyReceipt): FrozenRoyaltyQuote {
  const meta = receipt.event?.meta ?? {};
  const numeric = [
    receipt.turn,
    meta.anchorAmount,
    meta.amountCorp,
    meta.sourceLocalPerAnchor,
    meta.amountTreasury,
    meta.treasuryLocalPerAnchor,
  ].map(Number);
  const [turn, anchorAmount, amountCorp, sourceRate, amountTreasury, treasuryRate] = numeric;
  const sourceCurrency = meta.sourceCurrency;
  const treasuryCurrency = meta.treasuryCurrency;
  if (
    numeric.some((value) => !Number.isFinite(value)) ||
    !Number.isInteger(turn) ||
    typeof sourceCurrency !== "string" ||
    typeof treasuryCurrency !== "string"
  ) {
    throw new Error(`National royalty receipt ${receipt._id} is missing its frozen quote`);
  }
  return {
    turn,
    anchorAmount,
    amountCorp,
    sourceCurrency: sourceCurrency as CurrencyCode,
    sourceLocalPerAnchor: sourceRate,
    amountTreasury,
    treasuryCurrency: treasuryCurrency as CurrencyCode,
    treasuryLocalPerAnchor: treasuryRate,
    metadata: {
      contractId: typeof meta.contractId === "string" ? meta.contractId : receipt._id,
      stateId: typeof meta.stateId === "string" ? meta.stateId : "",
      resource: typeof meta.resource === "string" ? meta.resource : "",
      grantedByLevel: typeof meta.grantedByLevel === "string" ? meta.grantedByLevel : "",
    },
  };
}

async function loadFundedRoyaltyReceipt(db: Db, key: string): Promise<FundedRoyaltyReceipt | null> {
  return bankMoneyMovesCollection<FundedRoyaltyReceipt>(db).findOne(
    { _id: key },
    { projection: { _id: 1, turn: 1, event: 1 } }
  );
}

async function resumeFrozenRoyaltyReceipt(db: Db, key: string): Promise<FrozenRoyaltyQuote> {
  const resumed = await resumeSettlement(db, key);
  if (!isCompletedSettlement(resumed)) {
    throw new Error(resumed.error ?? `National royalty receipt ${key} is incomplete`);
  }
  const receipt = await loadFundedRoyaltyReceipt(db, key);
  if (!receipt) throw new Error(`National royalty receipt ${key} disappeared during recovery`);
  return parseFrozenRoyaltyQuote(receipt);
}

async function emitFundedRoyaltyLogs(
  db: Db,
  thresholds: Awaited<ReturnType<typeof loadTxThresholds>>,
  contract: ExtractionContract,
  corp: Corporation | undefined,
  now: Date,
  receiptKey: string,
  quote: FrozenRoyaltyQuote
): Promise<void> {
  const sharedMeta = {
    contractId: quote.metadata.contractId || contract._id.toString(),
    stateId: quote.metadata.stateId || contract.stateId,
    resource: quote.metadata.resource || contract.resource,
    grantedByLevel: quote.metadata.grantedByLevel || contract.grantedByLevel,
  };
  await emitTx(
    db,
    {
      type: "contract_royalty_payment",
      turn: quote.turn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: contract.corporationId,
      subjectName: corp?.name ?? "Corporation",
      amount: -quote.amountCorp,
      currencyCode: quote.sourceCurrency,
      anchorAmount: -quote.anchorAmount,
      meta: sharedMeta,
    },
    thresholds,
    { _id: stableRoyaltyLogId(`${receiptKey}:payer`) }
  );
  await emitTx(
    db,
    {
      type: "govt_royalty_receipt",
      turn: quote.turn,
      createdAt: now,
      subjectType: "government",
      countryId: contract.countryId,
      subjectName: `${contract.countryId} Government`,
      amount: quote.amountTreasury,
      currencyCode: quote.treasuryCurrency,
      anchorAmount: quote.anchorAmount,
      meta: sharedMeta,
    },
    thresholds,
    { _id: stableRoyaltyLogId(`${receiptKey}:treasury`) }
  );
}

/**
 * Per-turn extraction-contract settlement (contract-issuance feature).
 *
 * For each ACTIVE contract with a royalty: charge the corp (atomic guarded
 * debit with FX conversion), credit the issuer (national treasury or a
 * persistent state-budget royalty line), and emit the royalty tx. Insufficient
 * funds increments missedPayments and defaults the contract at
 * CONTRACT_DEFAULT_MISSED_PAYMENTS. Also lapses expired offers and expired
 * terms. No-op is enforced by the registry (contractIssuanceEnabled gate).
 *
 * Ordering: this phase runs AFTER commodityPrices so `price` reflects this
 * turn's market.
 */
export async function settleExtractionContracts(
  db: Db,
  turn: number,
  now: Date,
  treasuryCashLedgerEnabled = false,
  options?: ExtractionContractSettlementOptions
): Promise<ContractSettlementResult> {
  const result: ContractSettlementResult = {
    contractsSettled: 0,
    royaltiesPaid: 0,
    paymentsMissed: 0,
    contractsDefaulted: 0,
    offersExpired: 0,
    contractsExpired: 0,
    totalRoyaltyAnchor: 0,
    errors: 0,
  };

  const contractsCol = await getExtractionContractsCollection(db);

  // ── Offer expiry: pending offers past their window lapse to `expired`. ──────
  const expiredOffers = await contractsCol
    .find({ status: "offered", offerExpiresTurn: { $lte: turn }, revokedTurn: { $exists: false } })
    .toArray();
  if (expiredOffers.length > 0) {
    // The filter repeats the selection: an offer accepted or revoked after the
    // read keeps that outcome instead of being stamped expired over it.
    const expiry = await contractsCol.bulkWrite(
      expiredOffers.map((c) => ({
        updateOne: {
          filter: { _id: c._id, status: "offered", revokedTurn: { $exists: false } },
          update: { $set: { status: "expired", revokedTurn: turn, updatedAt: now } },
        },
      }))
    );
    result.offersExpired = expiry.matchedCount;
  }

  // ── Active contracts: term expiry + royalty settlement. ─────────────────────
  const activeContracts = await contractsCol
    .find({ status: "active", revokedTurn: { $exists: false } })
    .toArray();
  if (activeContracts.length === 0) return result;

  const treasuryCashContext = treasuryCashLedgerEnabled
    ? await loadTreasuryCashContext(db, turn)
    : null;
  if (treasuryCashLedgerEnabled && !treasuryCashContext?.treasuryCashLedgerEnabled) {
    throw new Error("Extraction royalties require the enabled Treasury cash ledger context");
  }

  // Batch-load supporting data.
  const stateIds = [...new Set(activeContracts.map((c) => c.stateId))];
  const capCol = await getStateResourceCapacityCollection(db);
  const [capDocs, priceDocs, fxByCurrency, thresholds, stateBudgets, regionalBudgets] =
    await Promise.all([
      capCol.find({ stateId: { $in: stateIds } }).toArray(),
      commodityPricesCollection(db)
        .find({ commodity: { $in: [...EXTRACTABLE_RESOURCES] } })
        .toArray(),
      loadFxRatesByCurrency(db),
      loadTxThresholds(db),
      treasuryCashLedgerEnabled
        ? stateBudgetsCollection(db)
            .find({
              _id: { $in: [...new Set(activeContracts.map((contract) => contract.stateId))] },
            })
            .toArray()
        : Promise.resolve([] as StateBudget[]),
      treasuryCashLedgerEnabled
        ? regionalBudgetsCollection(db)
            .find({ _id: { $in: stateIds } }, { projection: { _id: 1, countryId: 1 } })
            .toArray()
        : Promise.resolve([]),
    ]);
  const capByKey = new Map<string, StateResourceCapacity>();
  for (const doc of capDocs) capByKey.set(`${doc.stateId}|${doc.countryId}`, doc);
  const priceByCommodity = new Map<string, CommodityPrice>();
  for (const doc of priceDocs) priceByCommodity.set(doc.commodity, doc);
  const stateBudgetKeys = new Set(
    [...stateBudgets, ...regionalBudgets].map((budget) => `${budget._id}|${budget.countryId}`)
  );
  const royaltyReceiptKeys = treasuryCashLedgerEnabled
    ? activeContracts.map((contract) => `extraction-royalty:${contract._id.toString()}:${turn}`)
    : [];
  const royaltyReceipts = treasuryCashLedgerEnabled
    ? await bankMoneyMovesCollection<FundedRoyaltyReceipt>(db)
        .find({ _id: { $in: royaltyReceiptKeys } }, { projection: { _id: 1, turn: 1, event: 1 } })
        .toArray()
    : [];
  const royaltyReceiptByKey = new Map(royaltyReceipts.map((receipt) => [receipt._id, receipt]));

  const corpIds = [...new Set(activeContracts.map((c) => c.corporationId.toString()))].map(
    (id) => new ObjectId(id)
  );
  const corpById = new Map<string, Corporation>();
  if (corpIds.length > 0) {
    const corps = await corporationsCollection(db)
      .find(
        { _id: { $in: corpIds } },
        {
          projection: {
            userId: 1,
            name: 1,
            liquidCapital: 1,
            liquidCurrencyCode: 1,
            countryId: 1,
          },
        }
      )
      .toArray();
    for (const c of corps) corpById.set(c._id.toString(), c);
  }

  const notifications: NotificationInput[] = [];
  const txEntries: Parameters<typeof emitTxBulk>[1] = [];
  const orphanedContractIds: ObjectId[] = [];

  let pendingContractWrites: AnyBulkWriteOperation<ExtractionContract>[] = [];
  const stampFilter = (contract: ExtractionContract) => ({
    _id: contract._id,
    status: "active" as const,
    revokedTurn: { $exists: false },
    $or: [{ lastRoyaltyTurn: { $lt: turn } }, { lastRoyaltyTurn: { $exists: false } }],
  });
  const flushContractWrites = async () => {
    if (!pendingContractWrites.length) return;
    await contractsCol.bulkWrite(pendingContractWrites);
    pendingContractWrites = [];
  };

  for (const contract of activeContracts) {
    // Term expiry takes precedence — an expiring contract is not charged.
    if (contract.expiresTurn != null && contract.expiresTurn <= turn) {
      pendingContractWrites.push({
        updateOne: {
          filter: { _id: contract._id },
          update: { $set: { status: "expired", revokedTurn: turn, updatedAt: now } },
        },
      });
      result.contractsExpired += 1;
      const corp = corpById.get(contract.corporationId.toString());
      if (corp?.userId) {
        notifications.push(contractNotification(contract, corp.userId, "contract_expired"));
      }
      continue;
    }

    const receiptKey = `extraction-royalty:${contract._id.toString()}:${turn}`;
    const priorRoyaltyReceipt = treasuryCashLedgerEnabled
      ? royaltyReceiptByKey.get(receiptKey)
      : undefined;
    const fundedNational =
      treasuryCashLedgerEnabled &&
      (priorRoyaltyReceipt !== undefined ||
        contract.grantedByLevel === "national" ||
        !stateBudgetKeys.has(`${contract.stateId}|${contract.countryId}`));
    if (priorRoyaltyReceipt) {
      await flushContractWrites();
      const resumed = await resumeFrozenRoyaltyReceipt(db, receiptKey);
      await emitFundedRoyaltyLogs(
        db,
        thresholds,
        contract,
        corpById.get(contract.corporationId.toString()),
        now,
        receiptKey,
        resumed
      );
      result.royaltiesPaid += 1;
      result.totalRoyaltyAnchor += resumed.anchorAmount;
      result.contractsSettled += 1;
      continue;
    }

    // A dissolved or absorbed contractor can never pay or extract again, but
    // an active contract keeps counting against the state's contract cap and
    // reserving deposit capacity. Close it once its holder is gone.
    if (!corpById.has(contract.corporationId.toString())) {
      orphanedContractIds.push(contract._id);
      continue;
    }

    // Idempotency: a retried phase run must not double-charge. lastRoyaltyTurn
    // is stamped with every settlement outcome (paid AND missed) below.
    if (contract.lastRoyaltyTurn != null && contract.lastRoyaltyTurn >= turn) {
      continue;
    }

    const rate = contract.royaltyRatePerTurn ?? 0;
    const capKey = `${contract.stateId}|${contract.countryId}`;
    const stateCapUnits =
      capByKey.get(capKey)?.resources?.[contract.resource as ExtractableResource] ?? 0;
    const priceDoc = priceByCommodity.get(contract.resource);
    const priceAnchor =
      priceDoc?.statePrices?.[contract.stateId] ??
      priceDoc?.globalPrice ??
      priceDoc?.basePrice ??
      COMMODITY_BASE_PRICES[contract.resource as ExtractableResource] ??
      0;
    const royaltyMult =
      options?.lawLeversByCountry || options?.lawLeversByState
        ? resolveExtractionRoyaltyMult(
            options.lawLeversByCountry?.get(contract.countryId),
            options.lawLeversByState?.get(contract.stateId)
          )
        : 1;
    const dueAnchor =
      rate <= 0
        ? 0
        : royaltyDueAnchor(rate, contract.share, stateCapUnits, priceAnchor, royaltyMult);
    const claimLegacyNational = !fundedNational && contract.grantedByLevel === "national";
    if (dueAnchor <= 0 && !claimLegacyNational) {
      if (fundedNational) {
        pendingContractWrites.push({
          updateOne: {
            filter: stampFilter(contract),
            update: { $set: { lastRoyaltyTurn: turn, updatedAt: now } },
          },
        });
      }
      result.contractsSettled += 1;
      continue;
    }

    // Financial outcomes use the live payer balance in contract order.
    await flushContractWrites();
    if (claimLegacyNational) {
      const settlementClaim = await contractsCol.updateOne(
        {
          _id: contract._id,
          status: "active",
          revokedTurn: { $exists: false },
          $or: [{ lastRoyaltyTurn: { $lt: turn } }, { lastRoyaltyTurn: { $exists: false } }],
        },
        { $set: { lastRoyaltyTurn: turn, updatedAt: now } }
      );
      if (settlementClaim.matchedCount === 0) continue;
    }
    if (dueAnchor <= 0) {
      result.contractsSettled += 1;
      continue;
    }

    const corp = corpById.get(contract.corporationId.toString());
    if (!corp) continue;

    const corpCode = resolveCorpLiquidCurrencyCode(corp);
    const corpFxRate = corpCode
      ? treasuryCashLedgerEnabled
        ? treasuryAnchorValuation({
            countryId: corp.countryId ?? contract.countryId,
            currencyCode: corpCode,
            preset: treasuryCashContext!.preset,
            observedRate: fxByCurrency.get(corpCode),
          }).anchorRate
        : (fxByCurrency.get(corpCode) ?? 1)
      : 1;
    const amountCorp = anchorToCorpLiquidCapital(dueAnchor, corp, corpFxRate);

    if (!fundedNational && contract.grantedByLevel === "state") {
      const paid = await withTurnValueSettlement(
        db,
        "regional-extraction-royalty",
        turn,
        async (tx) => {
          const fresh = await (
            await getExtractionContractsCollection(tx)
          ).findOne({ _id: contract._id, status: "active", revokedTurn: { $exists: false } });
          if (!fresh || (fresh.lastRoyaltyTurn ?? -1) >= turn) return null;
          const debit = await corporationsCollection(tx).updateOne(
            {
              _id: corp._id,
              liquidCapital: { $gte: amountCorp },
              liquidCurrencyCode: corp.liquidCurrencyCode ?? { $exists: false },
            },
            {
              $inc: { liquidCapital: -amountCorp },
              $set: { updatedAt: now },
            }
          );
          if (!debit.modifiedCount) {
            const missed = (fresh.missedPayments ?? 0) + 1;
            const defaulted = missed >= CONTRACT_DEFAULT_MISSED_PAYMENTS;
            await (
              await getExtractionContractsCollection(tx)
            ).updateOne(
              { _id: fresh._id },
              {
                $set: {
                  lastRoyaltyTurn: turn,
                  missedPayments: missed,
                  updatedAt: now,
                  ...(defaulted ? { status: "defaulted", revokedTurn: turn } : {}),
                },
              }
            );
            return { paid: false, defaulted, anchor: 0 };
          }
          const currency = COUNTRY_CURRENCY_MAP[contract.countryId as CountryId] ?? "USD";
          const issuerRate =
            fxByCurrency.get(currency) ??
            (!treasuryCashLedgerEnabled && currency === "USD" ? 1 : undefined);
          if (!(issuerRate && Number.isFinite(issuerRate) && issuerRate > 0))
            throw new Error("Regional royalty currency quote is unavailable");
          const local = dueAnchor * issuerRate;
          const regional = await creditRegionalExtractionReceipt(
            tx,
            fresh.stateId,
            fresh.countryId,
            local
          );
          if (!regional) await creditTreasury(tx, fresh.countryId as CountryId, local);
          await (
            await getExtractionContractsCollection(tx)
          ).updateOne(
            { _id: fresh._id },
            { $set: { lastRoyaltyTurn: turn, missedPayments: 0, updatedAt: now } }
          );
          await emitTxBulk(
            tx,
            [
              {
                type: "contract_royalty_payment",
                turn,
                createdAt: now,
                subjectType: "corporation",
                subjectId: corp._id,
                subjectName: corp.name ?? "Corporation",
                amount: -amountCorp,
                currencyCode: corpCode ?? "USD",
                anchorAmount: -dueAnchor,
                meta: {
                  contractId: String(fresh._id),
                  stateId: fresh.stateId,
                  resource: fresh.resource,
                  grantedByLevel: "state",
                },
              },
              ...(!regional
                ? [
                    {
                      type: "govt_royalty_receipt" as const,
                      turn,
                      createdAt: now,
                      subjectType: "government" as const,
                      countryId: fresh.countryId as CountryId,
                      subjectName: `${fresh.countryId} Government`,
                      amount: local,
                      currencyCode: currency,
                      anchorAmount: dueAnchor,
                      meta: { contractId: String(fresh._id), stateId: fresh.stateId },
                    },
                  ]
                : []),
            ],
            thresholds
          );
          return { paid: true, defaulted: false, anchor: dueAnchor };
        },
        { sourceKey: `${turn}:${contract._id}` }
      );
      if (paid) {
        result.contractsSettled++;
        if (paid.paid) {
          result.royaltiesPaid++;
          result.totalRoyaltyAnchor += paid.anchor;
        } else {
          result.paymentsMissed++;
          if (paid.defaulted) result.contractsDefaulted++;
        }
      }
      continue;
    }

    if (fundedNational) {
      const countryId = contract.countryId as CountryId;
      const countryCurrency =
        treasuryCashContext!.treasuryCurrencies.get(countryId) ??
        (COUNTRY_CURRENCY_MAP[countryId] as CurrencyCode | undefined);
      if (!countryCurrency) throw new Error(`Missing Treasury currency for ${countryId}`);
      const treasuryRate = treasuryAnchorValuation({
        countryId,
        currencyCode: countryCurrency,
        preset: treasuryCashContext!.preset,
        observedRate: treasuryCashContext!.rates.get(countryCurrency),
      }).anchorRate;
      const amountTreasury = dueAnchor * treasuryRate;
      const sourceCurrency = (corpCode ?? "USD") as CurrencyCode;
      const sourceRate = corpCode ? corpFxRate : 1;
      const receiptKey = `extraction-royalty:${contract._id.toString()}:${turn}`;

      if ((corp.liquidCapital ?? 0) < amountCorp) {
        const missed = (contract.missedPayments ?? 0) + 1;
        const defaulted = missed >= CONTRACT_DEFAULT_MISSED_PAYMENTS;
        const recordedMiss = await contractsCol.updateOne(
          {
            _id: contract._id,
            status: "active",
            revokedTurn: { $exists: false },
            $or: [{ lastRoyaltyTurn: { $lt: turn } }, { lastRoyaltyTurn: { $exists: false } }],
          },
          {
            $set: {
              missedPayments: missed,
              lastRoyaltyTurn: turn,
              updatedAt: now,
              ...(defaulted ? { status: "defaulted", revokedTurn: turn } : {}),
            },
          }
        );
        if (recordedMiss.matchedCount > 0) {
          result.paymentsMissed += 1;
          if (corp.userId) {
            notifications.push(
              contractNotification(
                contract,
                corp.userId,
                defaulted ? "contract_defaulted" : "contract_royalty_missed",
                { missedPayments: missed }
              )
            );
          }
          if (defaulted) result.contractsDefaulted += 1;
          result.contractsSettled += 1;
        }
        continue;
      }

      const treasuryTarget = cashCreditLegTarget(
        treasuryCashContext?.resetTreasuryTargets,
        countryId,
        { countryId }
      );
      const transition: BankingTransition = {
        key: receiptKey,
        kind: "extraction_contract_royalty",
        turn,
        currency: sourceCurrency,
        legs: [
          {
            kind: "debit",
            amount: amountCorp,
            valuation: { currencyCode: sourceCurrency, localPerAnchor: sourceRate },
            collection: "corporations",
            filter: {
              _id: oid(corp._id.toString()),
              liquidCapital: { $gte: amountCorp },
            },
            path: "liquidCapital",
            note: "Debit the royalty from actual corporation cash",
          },
          {
            kind: "credit",
            amount: amountTreasury,
            valuation: { currencyCode: countryCurrency, localPerAnchor: treasuryRate },
            collection: treasuryTarget.collection,
            filter: treasuryTarget.filter,
            path: treasuryTarget.path,
            note: "Credit payer-funded national royalty to spendable Treasury cash",
          },
        ],
        projections: [
          {
            collection: "federalBudget",
            filter: { countryId },
            update: { $inc: { treasuryBalance: amountTreasury }, $set: { updatedAt: now } },
            note: "Record funded royalty in signed fiscal-position analytics",
          },
          {
            collection: "extractionContracts",
            filter: {
              _id: oid(contract._id.toString()),
              status: "active",
              revokedTurn: { $exists: false },
            },
            update: {
              $set: {
                lastRoyaltyTurn: turn,
                missedPayments: 0,
                updatedAt: now,
              },
            },
            note: "Stamp the contract only after its funded national royalty is delivered",
          },
        ],
        event: {
          kind: "monetary.executed",
          command: "turn.extractionContract.royalty",
          subjectType: "corporation",
          subjectId: corp._id.toString(),
          amount: amountCorp,
          meta: {
            contractId: contract._id.toString(),
            stateId: contract.stateId,
            resource: contract.resource,
            grantedByLevel: contract.grantedByLevel,
            anchorAmount: dueAnchor,
            amountCorp,
            sourceCurrency,
            sourceLocalPerAnchor: sourceRate,
            amountTreasury,
            treasuryCurrency: countryCurrency,
            treasuryLocalPerAnchor: treasuryRate,
          },
        },
      };
      const settled = await settleTransition(db, transition);
      let settledQuote: FrozenRoyaltyQuote;
      if (isCompletedSettlement(settled)) {
        if (settled.status === "replayed") {
          const receipt = await loadFundedRoyaltyReceipt(db, receiptKey);
          if (!receipt)
            throw new Error(`National royalty receipt ${receiptKey} is missing after replay`);
          settledQuote = parseFrozenRoyaltyQuote(receipt);
        } else {
          settledQuote = {
            turn,
            anchorAmount: dueAnchor,
            amountCorp,
            sourceCurrency,
            sourceLocalPerAnchor: sourceRate,
            amountTreasury,
            treasuryCurrency: countryCurrency,
            treasuryLocalPerAnchor: treasuryRate,
            metadata: {
              contractId: contract._id.toString(),
              stateId: contract.stateId,
              resource: contract.resource,
              grantedByLevel: contract.grantedByLevel,
            },
          };
        }
      } else if (isValuedQuoteConflict(settled)) {
        settledQuote = await resumeFrozenRoyaltyReceipt(db, receiptKey);
      } else {
        throw new Error(settled.error ?? `National royalty receipt ${receiptKey} is incomplete`);
      }

      await emitFundedRoyaltyLogs(db, thresholds, contract, corp, now, receiptKey, settledQuote);
      result.royaltiesPaid += 1;
      result.totalRoyaltyAnchor += settledQuote.anchorAmount;
      result.contractsSettled += 1;
      continue;
    }

    // Atomic guarded debit: only succeeds if the corp can cover the payment.
    const debit = await corporationsCollection(db).updateOne(
      { _id: corp._id, liquidCapital: { $gte: amountCorp } },
      { $inc: { liquidCapital: -amountCorp }, $set: { updatedAt: now } }
    );

    if (debit.modifiedCount === 0) {
      // Insufficient funds → missed payment; default at the threshold.
      const missed = (contract.missedPayments ?? 0) + 1;
      const defaulted = missed >= CONTRACT_DEFAULT_MISSED_PAYMENTS;
      await contractsCol.updateOne(
        { _id: contract._id },
        {
          $set: {
            missedPayments: missed,
            lastRoyaltyTurn: turn,
            updatedAt: now,
            ...(defaulted ? { status: "defaulted", revokedTurn: turn } : {}),
          },
        }
      );
      result.paymentsMissed += 1;
      if (corp.userId) {
        notifications.push(
          contractNotification(
            contract,
            corp.userId,
            defaulted ? "contract_defaulted" : "contract_royalty_missed",
            { missedPayments: missed }
          )
        );
      }
      if (defaulted) result.contractsDefaulted += 1;
      result.contractsSettled += 1;
      continue;
    }

    // The marker was claimed before the debit. Reset the missed-payment counter
    // after a successful payment.
    await contractsCol.updateOne(
      { _id: contract._id, lastRoyaltyTurn: turn },
      {
        $set: {
          updatedAt: now,
          ...((contract.missedPayments ?? 0) > 0 ? { missedPayments: 0 } : {}),
        },
      }
    );

    // Credit the issuer in its local currency. Compensation on failure (same
    // pattern as acceptContractOffer): the corp is already debited and the
    // idempotency stamp already set, so a throw here must refund the corp and
    // roll the contract back to its prior settlement state — otherwise the
    // money vanishes AND the same-turn retry would skip the contract.
    const countryId = contract.countryId as CountryId;
    const countryCode = COUNTRY_CURRENCY_MAP[countryId] as CurrencyCode | undefined;
    const countryFxRate = countryCode ? (fxByCurrency.get(countryCode) ?? 1) : 1;
    const amountLocal = dueAnchor * countryFxRate;

    try {
      let creditedNationalTreasury = false;
      if (contract.grantedByLevel === "national") {
        await creditTreasury(db, countryId, amountLocal);
        creditedNationalTreasury = true;
      } else {
        // State issuer → persistent state-budget royalty revenue line. $inc both
        // the dedicated field and total; calculateStateRevenue preserves + refolds
        // resourceRoyalties on the annual recompute so this survives.
        const stateCredit = await stateBudgetsCollection(db).updateOne(
          { _id: contract.stateId, countryId },
          {
            $inc: { "revenue.resourceRoyalties": amountLocal, "revenue.total": amountLocal },
            $set: { updatedAt: now },
          }
        );
        if (stateCredit.matchedCount === 0) {
          // Money conservation: the corp has already been debited but the state
          // budget doc is missing (never blind-upsert — StateBudget has a
          // required fiscal shape the recompute depends on). Route the royalty
          // to the national treasury as custodian so the money does not vanish.
          await creditTreasury(db, countryId, amountLocal);
          creditedNationalTreasury = true;
        }
      }

      txEntries.push({
        type: "contract_royalty_payment",
        turn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: corp._id,
        subjectName: corp.name ?? "Corporation",
        amount: -amountCorp,
        currencyCode: (corpCode ?? "USD") as CurrencyCode,
        anchorAmount: -dueAnchor,
        meta: {
          contractId: contract._id.toString(),
          stateId: contract.stateId,
          resource: contract.resource,
          grantedByLevel: contract.grantedByLevel,
        },
      });
      // Paired government receipt — ONLY when the national treasury was credited
      // (federalBudget.treasuryBalance is the sole ledger-backed government
      // balance; state-budget credits stay single-sided). Same convention as
      // corp_tax_paid ↔ gov_tax_revenue, netted under the shared
      // "extraction_royalty" reason in deriveFromTx.
      if (creditedNationalTreasury) {
        txEntries.push({
          type: "govt_royalty_receipt",
          turn,
          createdAt: now,
          subjectType: "government",
          countryId,
          subjectName: `${countryId} Government`,
          amount: amountLocal,
          currencyCode: (countryCode ?? "USD") as CurrencyCode,
          anchorAmount: dueAnchor,
          meta: {
            contractId: contract._id.toString(),
            stateId: contract.stateId,
            resource: contract.resource,
            grantedByLevel: contract.grantedByLevel,
          },
        });
      }
    } catch (error) {
      // Refund the corp (additive $inc, no guard needed) and restore the
      // contract's prior settlement state so the retry re-charges: prior
      // lastRoyaltyTurn (or $unset when it was absent) and prior missedPayments
      // when the stamp reset it. Then keep the phase alive for the remaining
      // contracts — one issuer failure must not kill the whole settlement run.
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $inc: { liquidCapital: amountCorp }, $set: { updatedAt: now } }
      );
      await contractsCol.updateOne(
        { _id: contract._id },
        {
          $set: {
            updatedAt: now,
            ...(contract.lastRoyaltyTurn != null
              ? { lastRoyaltyTurn: contract.lastRoyaltyTurn }
              : {}),
            ...((contract.missedPayments ?? 0) > 0
              ? { missedPayments: contract.missedPayments }
              : {}),
          },
          ...(contract.lastRoyaltyTurn == null ? { $unset: { lastRoyaltyTurn: "" } } : {}),
        }
      );
      console.error(
        `[contractSettlement] issuer credit failed for contract ${contract._id.toString()}; corp refunded + stamp rolled back`,
        error
      );
      result.errors += 1;
      continue;
    }

    result.royaltiesPaid += 1;
    result.totalRoyaltyAnchor += dueAnchor;
    result.contractsSettled += 1;
  }

  await flushContractWrites();
  if (orphanedContractIds.length > 0) {
    const closed = await contractsCol.updateMany(
      { _id: { $in: orphanedContractIds }, revokedTurn: { $exists: false } },
      { $set: { status: "expired", revokedTurn: turn, updatedAt: now } }
    );
    result.contractsExpired += closed.modifiedCount;
  }

  if (txEntries.length > 0) await emitTxBulk(db, txEntries, thresholds);
  if (notifications.length > 0) await createNotifications(notifications);

  return result;
}

type ContractNotifType = "contract_royalty_missed" | "contract_defaulted" | "contract_expired";

function contractNotification(
  contract: ExtractionContract,
  userId: ObjectId,
  type: ContractNotifType,
  extra: Record<string, unknown> = {}
): NotificationInput {
  const metadata = {
    contractId: contract._id.toString(),
    stateId: contract.stateId,
    resource: contract.resource,
    ...extra,
  };
  const resource = COMMODITY_LABELS[contract.resource] ?? contract.resource;
  const where = getStateDisplayName(contract.countryId, contract.stateId);
  const copy: Record<ContractNotifType, { title: string; message: string }> = {
    contract_royalty_missed: {
      title: "Missed Extraction Royalty",
      message: `Your company could not cover the royalty on its ${resource} contract in ${where}. Add funds before the contract defaults.`,
    },
    contract_defaulted: {
      title: "Extraction Contract Defaulted",
      message: `Your ${resource} extraction contract in ${where} defaulted after too many missed royalty payments and has been terminated.`,
    },
    contract_expired: {
      title: "Extraction Contract Expired",
      message: `Your ${resource} extraction contract in ${where} reached the end of its term.`,
    },
  };
  return { userId, type, title: copy[type].title, message: copy[type].message, metadata };
}
