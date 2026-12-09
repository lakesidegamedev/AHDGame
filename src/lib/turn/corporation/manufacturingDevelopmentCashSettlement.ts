/**
 * Product development cash is paid after corporate operating results land.
 * Its guarded receipt and the resulting live treasury balance refresh the
 * cash and credit values used by this turn's share-price snapshot.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Bond, Corporation, CorporateSector } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  computeCorporateCreditAtTurn,
  corporateCashArrearsAnchor,
  sumCorporateSectorConstructionInProgress,
} from "@/lib/bonds/corporateCredit";
import { ceoOwnershipFraction } from "@/lib/corporations/ceoOwnership";
import { indexFundOwnershipFraction } from "@/lib/corporations/indexOwnership";
import {
  settleMediaProductAdvertisingObligations,
  settleProductAdvertisingObligations,
} from "@/lib/products/mediaProductAdvertisingSettlement";
import {
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  anchorToCorpCapital,
} from "@/lib/currency/corporationCapital";
import type { CorpSnapshot } from "./types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { developmentCashWitness } from "./developmentCashLedger";
import { KeyedQueue } from "@/lib/turn/settlementLanes";
import {
  ADVERTISING_FAMILY,
  clearProductAdvertisingPayables,
} from "@/lib/products/productAdvertisingClearing";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { applyJournaledOps, type JournalContext } from "./resume/journal";

interface DevelopmentCashRow {
  _id: ObjectId;
  liquidCapital?: number;
  manufacturingProductDevelopmentPaidTurnV2?: number;
  manufacturingProductDevelopmentReceiptV2?: {
    projectId: string;
    turn: number;
    amountAnchor: number;
  };
  mediaProductDevelopmentPaidTurnV1?: number;
  mediaProductDevelopmentReceiptV1?: { projectId: string; turn: number; amountAnchor: number };
}

export interface ManufacturingDevelopmentCashSettlementArgs {
  db: Db;
  operations: AnyBulkWriteOperation<Corporation>[];
  turn: number;
  corporations: readonly Corporation[];
  corpById?: ReadonlyMap<string, Corporation>;
  mediaAdvertisingPushedBuyerIds?: readonly string[];
  manufacturingAdvertisingPushedBuyerIds?: readonly string[];
  snapshots: CorpSnapshot[];
  exchangeRatesByCurrency: Map<CurrencyCode, number>;
  bondsByCorpId: Map<string, Bond[]>;
  sectorsByCorp: Map<string, CorporateSector[]>;
  /** Bank construction-loan principal per corporation (anchor), from the honest-balance-sheets stage. */
  corporateLoanDebtByCorpId?: ReadonlyMap<string, number>;
  /** Feature gate; disabled turns do not read or settle title advertising obligations. */
  mediaProductSlatesEnabled?: boolean;
  productLinesV2Enabled?: boolean;
  /** Set when corporation rows include the advertising obligation and receipt fields. */
  advertisingFieldsProjected?: boolean;
  /** Turn resume journal; absent or below stage 2 writes directly. */
  journal?: JournalContext;
}

export interface OperatingThenDevelopmentCashArgs extends ManufacturingDevelopmentCashSettlementArgs {
  /** Settles net operating P&L and other ordinary corp cash writes first. */
  applyOperatingCashWrites: () => Promise<void>;
}

/** Keep development debit ordering explicit so its live guard sees final P&L cash. */
export async function applyOperatingCashThenDevelopmentCash(
  args: OperatingThenDevelopmentCashArgs
): Promise<{ paidReceipts: number; paidAmountAnchor: number }> {
  await args.applyOperatingCashWrites();
  if (!args.mediaProductSlatesEnabled && !args.productLinesV2Enabled)
    return settleManufacturingDevelopmentCash(args);
  const missingMedia =
    args.mediaProductSlatesEnabled &&
    !args.advertisingFieldsProjected &&
    args.corporations.some(
      (corp) =>
        corp.mediaProductAdvertisingObligationsV1 === undefined ||
        corp.mediaProductAdvertisingReceiptV1 === undefined
    );
  const missingManufacturing =
    args.productLinesV2Enabled &&
    !args.advertisingFieldsProjected &&
    args.corporations.some(
      (corp) =>
        corp.manufacturingProductAdvertisingObligationsV2 === undefined ||
        corp.manufacturingProductAdvertisingReceiptV2 === undefined
    );
  const fallbackRows =
    missingMedia || missingManufacturing
      ? await corporationsCollection(args.db)
          .find(
            {
              $or: [
                ...(missingMedia
                  ? [
                      { "mediaProductAdvertisingObligationsV1.0": { $exists: true } },
                      { "mediaProductAdvertisingReceiptV1.turn": args.turn },
                    ]
                  : []),
                ...(missingManufacturing
                  ? [
                      { "manufacturingProductAdvertisingObligationsV2.0": { $exists: true } },
                      { "manufacturingProductAdvertisingReceiptV2.turn": args.turn },
                    ]
                  : []),
              ],
            },
            {
              projection: {
                _id: 1,
                mediaProductAdvertisingObligationsV1: 1,
                mediaProductAdvertisingReceiptV1: 1,
                manufacturingProductAdvertisingObligationsV2: 1,
                manufacturingProductAdvertisingReceiptV2: 1,
              },
            }
          )
          .toArray()
      : [];
  const fallbackById = new Map(fallbackRows.map((row) => [row._id.toString(), row]));
  const mediaCorporationIds = args.mediaProductSlatesEnabled
    ? [
        ...new Map(
          [
            ...args.corporations
              .filter((corp) => {
                const row = fallbackById.get(corp._id.toString()) ?? corp;
                return (
                  (row.mediaProductAdvertisingObligationsV1?.length ?? 0) > 0 ||
                  row.mediaProductAdvertisingReceiptV1?.turn === args.turn
                );
              })
              .map((corp) => corp._id),
            ...(args.mediaAdvertisingPushedBuyerIds ?? []).map((id) => new ObjectId(id)),
          ].map((id) => [id.toString(), id])
        ).values(),
      ]
    : [];
  const manufacturingCorporationIds = args.productLinesV2Enabled
    ? [
        ...new Map(
          [
            ...args.corporations
              .filter((corp) => {
                const row = fallbackById.get(corp._id.toString()) ?? corp;
                return (
                  (row.manufacturingProductAdvertisingObligationsV2?.length ?? 0) > 0 ||
                  row.manufacturingProductAdvertisingReceiptV2?.turn === args.turn
                );
              })
              .map((corp) => corp._id),
            ...(args.manufacturingAdvertisingPushedBuyerIds ?? []).map((id) => new ObjectId(id)),
          ].map((id) => [id.toString(), id])
        ).values(),
      ]
    : [];
  if (!mediaCorporationIds.length && !manufacturingCorporationIds.length)
    return settleManufacturingDevelopmentCash(args);
  const settlementQueue = new KeyedQueue();
  const options = { exchangeRatesByCurrency: args.exchangeRatesByCurrency, settlementQueue };
  const settleMedia = (skipClearing: boolean) =>
    mediaCorporationIds.length
      ? settleMediaProductAdvertisingObligations(args.db, mediaCorporationIds, args.turn, {
          ...options,
          skipClearing,
        })
      : Promise.resolve([]);
  const settleManufacturing = (ids: ObjectId[], skipClearing: boolean) =>
    ids.length
      ? settleProductAdvertisingObligations(args.db, ids, args.turn, "manufacturing", {
          ...options,
          skipClearing,
        })
      : Promise.resolve([]);
  const mediaBuyers = new Set(mediaCorporationIds.map((id) => id.toHexString()));
  const sharedBuyers = manufacturingCorporationIds.filter((id) =>
    mediaBuyers.has(id.toHexString())
  );
  const independentBuyers = manufacturingCorporationIds.filter(
    (id) => !mediaBuyers.has(id.toHexString())
  );
  const overlap = mediaCorporationIds.length > 0 && manufacturingCorporationIds.length > 0;
  // A fresh pool chunk must not evict stamps needed by an unfinished order
  // on a shared buyer awaiting the media pass.
  const resumeManufacturingTogether =
    sharedBuyers.length > 0 &&
    (await bankMoneyMovesCollection<{ _id: string }>(args.db).findOne(
      { kind: ADVERTISING_FAMILY.manufacturing.kind, status: "partial" },
      { projection: { _id: 1 } }
    )) !== null;
  const [mediaResult, manufacturingResult] = await Promise.allSettled([
    settleMedia(overlap),
    settleManufacturing(resumeManufacturingTogether ? [] : independentBuyers, overlap),
  ]);
  if (mediaResult.status === "rejected") throw mediaResult.reason;
  if (manufacturingResult.status === "rejected") throw manufacturingResult.reason;
  const mediaAdvertisingIds = mediaResult.value;
  const manufacturingAdvertisingIds = manufacturingResult.value;
  if (overlap) {
    // Clear seller credits before pricing another order on a shared buyer.
    mediaAdvertisingIds.push(
      ...(await clearProductAdvertisingPayables(
        args.db,
        "media",
        args.turn,
        args.exchangeRatesByCurrency
      ))
    );
    manufacturingAdvertisingIds.push(
      ...(await settleManufacturing(
        resumeManufacturingTogether ? manufacturingCorporationIds : sharedBuyers,
        true
      ))
    );
    manufacturingAdvertisingIds.push(
      ...(await clearProductAdvertisingPayables(
        args.db,
        "manufacturing",
        args.turn,
        args.exchangeRatesByCurrency
      ))
    );
  }
  return settleManufacturingDevelopmentCash(args, [
    ...mediaAdvertisingIds,
    ...manufacturingAdvertisingIds,
  ]);
}

/** Apply guarded product debits, then refresh affected snapshots from Mongo in one read. */
export async function settleManufacturingDevelopmentCash(
  args: ManufacturingDevelopmentCashSettlementArgs,
  additionalCorporationIds: readonly ObjectId[] = []
): Promise<{ paidReceipts: number; paidAmountAnchor: number }> {
  if (!args.operations.length && !additionalCorporationIds.length)
    return { paidReceipts: 0, paidAmountAnchor: 0 };
  const corporationIds = args.operations.flatMap((operation) => {
    if (!("updateOne" in operation)) return [];
    const id = operation.updateOne.filter._id;
    return id instanceof ObjectId ? [id] : [];
  });
  const uniqueIds = [
    ...new Map(
      [...corporationIds, ...additionalCorporationIds].map((id) => [id.toString(), id])
    ).values(),
  ];
  if (uniqueIds.length === 0) return { paidReceipts: 0, paidAmountAnchor: 0 };

  if (args.operations.length > 0) {
    // Each op already carries its own paid-turn and receipt guard, so the journal
    // stores the plan without adding a stamp.
    const write = (ops: AnyBulkWriteOperation<Corporation>[]) =>
      corporationsCollection(args.db)
        .bulkWrite(ops, { ordered: false })
        .then(() => undefined);
    if (args.journal)
      await applyJournaledOps(args.journal, "developmentCash", args.operations, write, {
        stamp: false,
        parallelById: true,
      });
    else await write(args.operations);
  }

  const rows = (await corporationsCollection(args.db)
    .find(
      { _id: { $in: uniqueIds } },
      {
        projection: {
          _id: 1,
          liquidCapital: 1,
          manufacturingProductDevelopmentPaidTurnV2: 1,
          manufacturingProductDevelopmentReceiptV2: 1,
          mediaProductDevelopmentPaidTurnV1: 1,
          mediaProductDevelopmentReceiptV1: 1,
        },
      }
    )
    .toArray()) as DevelopmentCashRow[];

  const corporationById =
    args.corpById ?? new Map(args.corporations.map((corp) => [corp._id.toString(), corp]));
  const snapshotById = new Map(
    args.snapshots.map((snapshot) => [snapshot.corpId.toString(), snapshot])
  );
  let paidReceipts = 0;
  let paidAmountAnchor = 0;
  const creditOps: AnyBulkWriteOperation<Corporation>[] = [];
  const witnesses: ReturnType<typeof developmentCashWitness>[] = [];

  for (const row of rows) {
    const corporationId = row._id.toString();
    const corp = corporationById.get(corporationId);
    const snapshot = snapshotById.get(corporationId);
    if (!corp || !snapshot) continue;

    const liquidCapital = Number.isFinite(row.liquidCapital) ? (row.liquidCapital as number) : 0;
    const currency = resolveCorpLiquidCurrencyCode(corp);
    const fxRate = fxRateForCorpFromMap(corp, args.exchangeRatesByCurrency);
    const liquidCapitalAnchor = corpCapitalToAnchor(liquidCapital, currency, fxRate);
    snapshot.liquidCapital = liquidCapital;
    snapshot.liquidCapitalAnchorAfterIncome = liquidCapitalAnchor;

    const receipt = row.manufacturingProductDevelopmentReceiptV2;
    for (const [family, paidTurn, paid] of [
      ["manufacturing", row.manufacturingProductDevelopmentPaidTurnV2, receipt],
      ["media", row.mediaProductDevelopmentPaidTurnV1, row.mediaProductDevelopmentReceiptV1],
    ] as const) {
      if (
        paidTurn !== args.turn ||
        paid?.turn !== args.turn ||
        !Number.isFinite(paid.amountAnchor) ||
        !(paid.amountAnchor > 0)
      )
        continue;
      witnesses.push(
        developmentCashWitness({
          corporation: corporationId,
          family,
          project: paid.projectId,
          turn: paid.turn,
          currency: currency ?? "USD",
          amount: anchorToCorpCapital(paid.amountAnchor, currency, fxRate),
          rate: currency ? fxRate : 1,
        })
      );
    }
    if (
      row.manufacturingProductDevelopmentPaidTurnV2 === args.turn &&
      receipt?.turn === args.turn &&
      Number.isFinite(receipt.amountAnchor) &&
      receipt.amountAnchor > 0
    ) {
      paidReceipts += 1;
      paidAmountAnchor += receipt.amountAnchor;
    }

    const creditPack = computeCorporateCreditAtTurn({
      liquidCapitalAnchor,
      incomePerTurn: snapshot.income,
      sectorNpv: snapshot.sectorNPV,
      bonds: args.bondsByCorpId.get(corporationId) ?? [],
      corporationId: corp._id,
      currentTurn: args.turn,
      bondDefaultCreditPenaltyUntilTurn: corp.bondDefaultCreditPenaltyUntilTurn,
      previousCompositeScore: corp.creditCompositeSnapshot ?? undefined,
      fxByCurrency: args.exchangeRatesByCurrency,
      ceoOwnershipFraction: ceoOwnershipFraction(corp),
      indexFundOwnershipFraction: indexFundOwnershipFraction(corp),
      isPrivate: corp.isPrivate ?? false,
      constructionInProgressAnchor: sumCorporateSectorConstructionInProgress(
        args.sectorsByCorp.get(corporationId) ?? [],
        corp._id,
        args.turn
      ),
      otherLiabilitiesAnchor:
        corporateCashArrearsAnchor({
          operatingByCurrency: corp.operatingCashArrearsByCurrency,
          federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
          fxByCurrency: args.exchangeRatesByCurrency,
        }) + (args.corporateLoanDebtByCorpId?.get(corporationId) ?? 0),
    });
    snapshot.creditComposite = creditPack.creditRating.compositeScore;
    snapshot.creditRating = creditPack.creditRating.rating;
    creditOps.push({
      updateOne: {
        filter: { _id: corp._id },
        update: {
          $set: {
            creditRatingSnapshot: creditPack.creditRating.rating,
            creditCompositeSnapshot: creditPack.creditRating.compositeScore,
            creditSnapshotTurn: args.turn,
            creditRatingComponents: creditPack.creditRating.components,
          },
        },
      },
    });
  }

  await Promise.all([
    witnesses.length > 0
      ? ledgerEntriesCollection(args.db).bulkWrite(
          witnesses.map((entry) => ({
            updateOne: {
              filter: { _id: entry._id },
              update: { $setOnInsert: entry },
              upsert: true,
            },
          })),
          { ordered: false }
        )
      : undefined,
    creditOps.length > 0
      ? corporationsCollection(args.db).bulkWrite(creditOps, { ordered: false })
      : undefined,
  ]);

  return { paidReceipts, paidAmountAnchor };
}
