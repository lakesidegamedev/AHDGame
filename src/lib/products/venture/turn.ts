/**
 * Per-turn venture processing. Runs after operating cash has landed so the
 * funding guard sees the corporation's final balance for the turn.
 *
 * Money: each development turn debits liquidCapital with a guarded update that
 * also writes a receipt keyed by venture id. A crash between the debit and the
 * venture write replays from the receipt and never charges twice. The money is
 * a sink, like other product development spend.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
} from "@/lib/currency/corporationCapital";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import {
  advanceBoost,
  advanceDevelopment,
  getVentureEvent,
  liftCapRatio,
  stackedBoostMultiplier,
} from "./engine";
import { liftedSectorIds, getVentureLine, type VentureSector } from "./lines";
import { sectorTurnRevenueAnchor } from "./revenue";
import { refundVentureReceipt } from "./refund";
import { ventureDocument } from "./store";
import type { ProductVenture, VentureDomain } from "./types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { productVenturesCollection } from "@/lib/db/repositories/productVentures";

export type VentureNotifier = (inputs: NotificationInput[]) => Promise<void>;

export function ventureSector(sector: CorporateSector): VentureSector {
  return {
    sectorId: sector._id.toString(),
    sectorType: sector.sectorType,
    strategyId: sector.strategyId,
    capitalStock: sector.capitalStock,
    plantCount: sector.plantCount,
    mothballed: sector.mothballed,
  };
}

/** Multiplier per sector id from hits whose boost is running this turn. */
export async function loadVentureBoostBySectorId(
  db: Db,
  input: {
    turn: number;
    sectorsByCorp: ReadonlyMap<string, readonly CorporateSector[]>;
    enabled: Record<VentureDomain, boolean>;
    released?: readonly Pick<
      ProductVenture,
      "domain" | "lineId" | "corporationId" | "releasedTurn" | "boostFraction"
    >[];
  }
): Promise<Map<string, number>> {
  const released = input.released ?? (await loadReleasedVentureBoosts(db, input.turn));
  const boostsBySector = new Map<string, number[]>();
  for (const venture of released) {
    if (!input.enabled[venture.domain]) continue;
    if ((venture.releasedTurn ?? Infinity) >= input.turn) continue;
    const sectors = input.sectorsByCorp.get(venture.corporationId) ?? [];
    const ids = liftedSectorIds({
      domain: venture.domain,
      lineId: venture.lineId,
      corporationId: venture.corporationId,
      sectors: sectors.map(ventureSector),
    });
    for (const id of ids) {
      const list = boostsBySector.get(id) ?? [];
      list.push(venture.boostFraction ?? 0);
      boostsBySector.set(id, list);
    }
  }
  return new Map([...boostsBySector].map(([id, boosts]) => [id, stackedBoostMultiplier(boosts)]));
}

export async function loadReleasedVentureBoosts(db: Db, turn: number) {
  return productVenturesCollection<ProductVenture>(db)
    .find(
      { stage: "released", boostEndsTurn: { $gte: turn } },
      { projection: { domain: 1, lineId: 1, corporationId: 1, releasedTurn: 1, boostFraction: 1 } }
    )
    .toArray();
}

interface FreshCorp {
  _id: ObjectId;
  liquidCapital?: number;
  liquidCurrencyCode?: string;
  countryId?: string;
  productVentureDebitsV1?: Corporation["productVentureDebitsV1"];
}

export interface ProcessVenturesArgs {
  db: Db;
  turn: number;
  corporations: readonly Corporation[];
  sectorsByCorp: ReadonlyMap<string, readonly CorporateSector[]>;
  exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  enabled: Record<VentureDomain, boolean>;
  notify?: VentureNotifier;
}

export interface ProcessVenturesResult {
  developed: number;
  released: number;
  flopped: number;
  paidAnchor: number;
  boosted: number;
}

const RESULT_TITLES = {
  hit: (name: string) => `${name} is a hit`,
  flop: (name: string) => `${name} flopped`,
};

/** Player copy for a hit's lift, naming the cap when the business outgrew the product. */
export function hitLiftSentence(boostFraction: number, capRatio: number): string {
  const percent = boostFraction * 100;
  const shown =
    percent >= 1
      ? `${Math.round(percent)}%`
      : percent >= 0.1
        ? `${percent.toFixed(1)}%`
        : "less than 0.1%";
  const base = `Revenue across your matching sectors rises ${shown} for the next three days.`;
  return capRatio < 1
    ? `${base} The lift covers the business size the product was developed for, not the growth since.`
    : base;
}

export async function processProductVentures(
  args: ProcessVenturesArgs
): Promise<ProcessVenturesResult> {
  const result: ProcessVenturesResult = {
    developed: 0,
    released: 0,
    flopped: 0,
    paidAnchor: 0,
    boosted: 0,
  };
  const collection = productVenturesCollection<ProductVenture>(args.db);
  const ventures = await collection
    .find({
      stage: { $in: ["development", "released"] },
      lastProcessedTurn: { $lt: args.turn },
    })
    .toArray();
  const live = ventures.filter((venture) => args.enabled[venture.domain]);
  if (live.length === 0) return result;

  const corpById = new Map(args.corporations.map((corp) => [corp._id.toString(), corp]));
  const notify = args.notify ?? createNotifications;
  const notifications: NotificationInput[] = [];

  const developing = live.filter((venture) => venture.stage === "development");
  const fresh = developing.length
    ? await corporationsCollection(args.db)
        .find<FreshCorp>(
          {
            _id: {
              $in: [...new Set(developing.map((v) => v.corporationId))].map(
                (id) => new ObjectId(id)
              ),
            },
          },
          {
            projection: {
              liquidCapital: 1,
              liquidCurrencyCode: 1,
              countryId: 1,
              productVentureDebitsV1: 1,
            },
          }
        )
        .toArray()
    : [];
  const freshById = new Map(fresh.map((row) => [row._id.toString(), row]));

  const receiptUnsetOps: AnyBulkWriteOperation<Corporation>[] = [];

  for (const venture of developing) {
    const corp = corpById.get(venture.corporationId);
    const row = freshById.get(venture.corporationId);
    if (!corp || !row) continue;
    const fx = fxRateForCorpFromMap(row, args.exchangeRatesByCurrency);
    const receiptKey = `productVentureDebitsV1.${venture._id}`;
    const stored = row.productVentureDebitsV1?.[venture._id];
    let investmentAnchor = 0;
    let chargeAnchor = 0;

    if (stored?.turn === args.turn) {
      investmentAnchor = stored.investmentAnchor;
      chargeAnchor = stored.chargeAnchor;
    } else {
      const liquidAnchor = corpLiquidCapitalToAnchor(Math.max(0, row.liquidCapital ?? 0), row, fx);
      const chargeWanted = Math.min(venture.pendingChargeAnchor, liquidAnchor);
      const investmentWanted = Math.min(
        venture.fundingPerTurnAnchor,
        Math.max(0, liquidAnchor - chargeWanted)
      );
      const total = chargeWanted + investmentWanted;
      if (total > 0) {
        const local = anchorToCorpLiquidCapital(total, row, fx);
        const debit = await corporationsCollection(args.db).updateOne(
          {
            _id: row._id,
            [`${receiptKey}.turn`]: { $ne: args.turn },
            $expr: { $gte: [{ $ifNull: ["$liquidCapital", 0] }, local] },
          },
          {
            $inc: { liquidCapital: -local },
            $set: {
              [receiptKey]: {
                turn: args.turn,
                amountAnchor: total,
                investmentAnchor: investmentWanted,
                chargeAnchor: chargeWanted,
                localAmount: local,
              },
            },
          } as never
        );
        if (debit.matchedCount === 1) {
          investmentAnchor = investmentWanted;
          chargeAnchor = chargeWanted;
          result.paidAnchor += total;
        }
      }
    }

    const corpSectors = args.sectorsByCorp.get(venture.corporationId) ?? [];
    const liftedNow = new Set(
      liftedSectorIds({
        domain: venture.domain,
        lineId: venture.lineId,
        corporationId: venture.corporationId,
        sectors: corpSectors.map(ventureSector),
      })
    );
    const liftedRevenueAnchor = corpSectors
      .filter((sector) => liftedNow.has(sector._id.toString()))
      .reduce(
        (sum, sector) => sum + sectorTurnRevenueAnchor(sector, corp, args.exchangeRatesByCurrency),
        0
      );

    let step: ReturnType<typeof advanceDevelopment> = null;
    let current: ProductVenture | null = venture;
    for (let attempt = 0; attempt < 3 && current; attempt++) {
      const candidate = advanceDevelopment(current, {
        turn: args.turn,
        investmentPaidAnchor: investmentAnchor,
        chargePaidAnchor: chargeAnchor,
        averageQuality: corp.averageQuality,
        liftedRevenueAnchor,
      });
      if (!candidate) break;
      const write = await collection.replaceOne(
        { _id: current._id, rev: current.rev ?? 0, stage: "development" },
        ventureDocument({ ...candidate.venture, rev: (current.rev ?? 0) + 1 }) as ProductVenture
      );
      if (write.matchedCount === 1) {
        step = candidate;
        break;
      }
      // The CEO changed funding or answered a decision mid-turn: reload and
      // apply the same settled cash to the fresh document.
      current = await collection.findOne({ _id: venture._id });
    }
    if (!step) {
      // Cancelled (or otherwise closed) after the debit: hand the money back.
      // The receipt is the idempotency key, so a replay cannot refund twice.
      const closed = current === null || current.stage !== "development";
      const paid = investmentAnchor + chargeAnchor;
      if (closed && paid > 0) {
        const refunded = await refundVentureReceipt(args.db, row._id, venture._id, args.turn);
        if (refunded) result.paidAnchor -= paid;
      }
      continue;
    }
    result.developed += 1;
    if (step.completed) {
      receiptUnsetOps.push({
        updateOne: {
          filter: { _id: row._id },
          update: { $unset: { [receiptKey]: "" } } as never,
        },
      });
    }

    const humanOwner = corp.ceoType !== "npp" && corp.userId;
    if (humanOwner) {
      const base = { corporationId: venture.corporationId, ventureId: venture._id };
      for (const eventId of step.offered) {
        const def = getVentureEvent(eventId);
        if (!def || step.completed) continue;
        notifications.push({
          userId: corp.userId,
          type: "corp_product_event",
          title: `${venture.name}: ${def.title}`,
          message: `${def.body} Choose a response in the Product Studio. If you do not answer within a day, the default applies.`,
          metadata: { ...base, eventId },
        });
      }
      if (step.completed) {
        const hit = step.venture.outcome === "hit";
        const line = getVentureLine(venture.domain, venture.lineId);
        notifications.push({
          userId: corp.userId,
          type: "corp_product_result",
          title: (hit ? RESULT_TITLES.hit : RESULT_TITLES.flop)(venture.name),
          message: hit
            ? `${venture.name} (${line?.label ?? "product"}) is out at quality ${step.venture.finalQuality}. ${hitLiftSentence(step.venture.boostFraction ?? 0, liftCapRatio(step.venture.targetAnchor, liftedRevenueAnchor))}`
            : `${venture.name} (${line?.label ?? "product"}) did not find an audience at quality ${step.venture.finalQuality}. The money spent is not recovered and there is no ongoing penalty.`,
          metadata: { ...base, outcome: step.venture.outcome },
        });
      }
    }
    if (step.completed) {
      if (step.venture.outcome === "hit") result.released += 1;
      else result.flopped += 1;
    }
  }

  if (receiptUnsetOps.length > 0) {
    await corporationsCollection(args.db).bulkWrite(receiptUnsetOps);
  }

  const boostOps: AnyBulkWriteOperation<ProductVenture>[] = [];
  for (const venture of live.filter((v) => v.stage === "released")) {
    const corp = corpById.get(venture.corporationId);
    if (!corp) continue;
    const sectors = args.sectorsByCorp.get(venture.corporationId) ?? [];
    const lifted = new Set(
      liftedSectorIds({
        domain: venture.domain,
        lineId: venture.lineId,
        corporationId: venture.corporationId,
        sectors: sectors.map(ventureSector),
      })
    );
    const peers = ventures.filter(
      (peer) =>
        peer.corporationId === venture.corporationId &&
        peer.stage === "released" &&
        (peer.releasedTurn ?? Infinity) <= args.turn - 2 &&
        (peer.boostEndsTurn ?? 0) >= args.turn - 1
    );
    let uplift = 0;
    for (const sector of sectors) {
      if (!lifted.has(sector._id.toString())) continue;
      const priorBoosts = peers
        .filter(
          (peer) =>
            liftedSectorIds({
              domain: peer.domain,
              lineId: peer.lineId,
              corporationId: peer.corporationId,
              sectors: [ventureSector(sector)],
            }).length > 0
        )
        .map((peer) => peer.boostFraction ?? 0);
      const base =
        sectorTurnRevenueAnchor(sector, corp, args.exchangeRatesByCurrency) /
        stackedBoostMultiplier(priorBoosts);
      uplift += base * (venture.boostFraction ?? 0);
    }
    const next = advanceBoost(venture, { turn: args.turn, upliftAnchor: uplift });
    if (!next) continue;
    boostOps.push({
      replaceOne: {
        filter: { _id: venture._id, rev: venture.rev ?? 0, stage: "released" },
        replacement: ventureDocument({ ...next, rev: (venture.rev ?? 0) + 1 }) as ProductVenture,
      },
    });
  }
  if (boostOps.length > 0) {
    const write = await collection.bulkWrite(boostOps);
    result.boosted += write.matchedCount;
  }

  await notify(notifications);
  return result;
}
