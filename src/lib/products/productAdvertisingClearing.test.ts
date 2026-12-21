import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { settleTransition } from "@/lib/banking/settlementJournal";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  legacyProductAdvertisingTransition,
  settleProductAdvertisingObligations,
} from "./mediaProductAdvertisingSettlement";
import {
  PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION,
  PRODUCT_ADVERTISING_CLEARING_COLLECTION,
  PRODUCT_ADVERTISING_PAYABLES_COLLECTION,
  clearProductAdvertisingPayables,
  partitionClearingPayables,
  productAdvertisingClearingTransition,
  resolveProductAdvertisingPayables,
  type ProductAdvertisingPayable,
} from "./productAdvertisingClearing";
import {
  productAdvertisingDenominationWitness,
  quoteFundedProductAdvertising,
  type ProductAdvertisingObligation,
} from "./rules/productAdvertising";

const COUNTRY: Record<string, string> = { USD: "US", EUR: "DE", GBP: "GB", CAD: "CA" };

interface Corp {
  _id: ObjectId;
  currency: CurrencyCode;
  rate: number;
}

function corp(currency: CurrencyCode, rate: number): Corp {
  return { _id: new ObjectId(), currency, rate };
}

function witness(c: Corp) {
  return productAdvertisingDenominationWitness({
    liquidCurrencyCode: c.currency,
    countryId: COUNTRY[c.currency],
  });
}

function order(
  buyer: Corp,
  sellers: readonly Corp[],
  amountAnchor: number,
  turn: number,
  projectId: string,
  buyerRate = buyer.rate,
  sellerRates: readonly number[] = sellers.map((seller) => seller.rate)
): ProductAdvertisingObligation {
  const quote = quoteFundedProductAdvertising({
    amountAnchor,
    buyer: {
      corporationId: buyer._id.toHexString(),
      currencyCode: buyer.currency,
      localPerAnchor: buyerRate,
      ...witness(buyer),
    },
    sellers: sellers.map((seller, index) => ({
      corporationId: seller._id.toHexString(),
      currencyCode: seller.currency,
      localPerAnchor: sellerRates[index],
      deliveredValueAnchor: 1 + ((index * 7919) % 97),
      ...witness(seller),
    })),
  });
  if (!quote) throw new Error("quote failed");
  return { projectId, turn, ...quote };
}

function seedWorld(
  db: InMemoryDb,
  buyers: ReadonlyArray<{ buyer: Corp; obligations: ProductAdvertisingObligation[] }>,
  sellers: readonly Corp[],
  family: "media" | "manufacturing" = "media"
) {
  const field =
    family === "media"
      ? "mediaProductAdvertisingObligationsV1"
      : "manufacturingProductAdvertisingObligationsV2";
  db.seed("corporations", [
    ...buyers.map(({ buyer, obligations }) => ({
      _id: buyer._id,
      liquidCurrencyCode: buyer.currency,
      countryId: COUNTRY[buyer.currency],
      liquidCapital: 1_000_000,
      [field]: obligations,
    })),
    ...sellers.map((seller) => ({
      _id: seller._id,
      liquidCurrencyCode: seller.currency,
      countryId: COUNTRY[seller.currency],
      liquidCapital: 0,
    })),
  ]);
}

async function cash(db: InMemoryDb, id: ObjectId): Promise<number> {
  return ((await db.collection("corporations").findOne({ _id: id }))?.liquidCapital as number) ?? 0;
}

async function poolTotal(db: InMemoryDb): Promise<number> {
  const pools = await db.collection(PRODUCT_ADVERTISING_CLEARING_COLLECTION).find({}).toArray();
  return pools.reduce((sum, pool) => sum + Math.abs((pool.cashLocal as number) ?? 0), 0);
}

/** What the old one-transition-per-order path paid each seller. */
function expectedSellerTotals(obligations: readonly ProductAdvertisingObligation[]) {
  const totals = new Map<string, number>();
  for (const obligation of obligations)
    for (const seller of obligation.sellerAllocations)
      totals.set(
        seller.corporationId,
        (totals.get(seller.corporationId) ?? 0) + seller.amountLocal
      );
  return totals;
}

async function journalRecords(db: InMemoryDb, kind: string) {
  return (await db.collection("bankMoneyMoves").find({ kind }).toArray()) as Array<{
    _id: string;
    status?: string;
    legs: Array<{ kind: string; applied?: boolean }>;
  }>;
}

const CLEARING = "media.product.advertising.clearing";
const ORDER = "media.product.advertising";

describe("product advertising clearing pool", () => {
  it("pays every seller its exact frozen total across currencies and frozen rates", async () => {
    const usdBuyer = corp("USD", 1);
    const usdBuyerLater = corp("USD", 1);
    const eurBuyer = corp("EUR", 0.9);
    const sellers = [
      corp("USD", 1),
      corp("EUR", 0.9),
      corp("GBP", 0.8),
      corp("CAD", 1.35),
      corp("GBP", 0.8),
    ];
    // Same USD pool, two different frozen buyer rates; sellers frozen at
    // different rates in the two USD orders too.
    const a = order(usdBuyer, sellers, 123.457, 20, "a");
    const b = order(usdBuyerLater, sellers, 77.31, 20, "b", 1.1, [1.1, 0.95, 0.81, 1.4, 0.79]);
    const c = order(eurBuyer, sellers, 1000.01, 20, "c");
    const db = createInMemoryDb();
    seedWorld(
      db,
      [
        { buyer: usdBuyer, obligations: [a] },
        { buyer: usdBuyerLater, obligations: [b] },
        { buyer: eurBuyer, obligations: [c] },
      ],
      sellers
    );

    const touched = await settleProductAdvertisingObligations(
      db as unknown as Db,
      [usdBuyer._id, usdBuyerLater._id, eurBuyer._id],
      20
    );

    for (const [sellerId, total] of expectedSellerTotals([a, b, c])) {
      const paid = await cash(db, new ObjectId(sellerId));
      expect(Math.abs(paid - total)).toBeLessThan(1e-9);
      expect(Math.round(paid * 100)).toBe(Math.round(total * 100));
    }
    expect(await cash(db, usdBuyer._id)).toBeCloseTo(1_000_000 - a.buyerAmountLocal, 9);
    expect(await cash(db, eurBuyer._id)).toBeCloseTo(1_000_000 - c.buyerAmountLocal, 9);
    const entries = db.collection("ledgerEntries").docs;
    const primary = (id: ObjectId) =>
      entries
        .flatMap(
          (entry) =>
            entry.legs as { account: string; amount: number; role: string; anchorAmount: number }[]
        )
        .filter((leg) => leg.role === "primary" && leg.account.startsWith(`corporation:${id}:`))
        .reduce((sum, leg) => sum + leg.amount, 0);
    for (const seller of sellers)
      expect(primary(seller._id)).toBeCloseTo(await cash(db, seller._id), 9);
    expect(primary(usdBuyer._id)).toBeCloseTo(-a.buyerAmountLocal, 9);
    expect(primary(eurBuyer._id)).toBeCloseTo(-c.buyerAmountLocal, 9);
    for (const entry of entries)
      expect(
        (entry.legs as { anchorAmount: number }[]).reduce((sum, leg) => sum + leg.anchorAmount, 0)
      ).toBeCloseTo(0, 9);
    expect(await poolTotal(db)).toBeLessThan(1e-9);

    const [clearing] = await journalRecords(db, CLEARING);
    expect(clearing.status).toBe("applied");
    // One debit per pool (USD, EUR), each carrying its orders' frozen rates.
    // Credits are one per (seller, currency, frozen rate): the USD-b order
    // froze different seller rates, so each seller has two groups.
    expect(clearing.legs.filter((leg) => leg.kind === "debit")).toHaveLength(2);
    expect(clearing.legs.filter((leg) => leg.kind === "credit")).toHaveLength(10);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    for (const seller of sellers)
      expect(touched.map((id) => id.toHexString())).toContain(seller._id.toHexString());
  });

  it("pays once after a crash between stage 1 and stage 2", async () => {
    const buyer = corp("USD", 1);
    const sellers = [corp("USD", 1), corp("EUR", 0.9), corp("GBP", 0.8), corp("CAD", 1.35)];
    const first = order(buyer, sellers, 50, 30, "first");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [first] }], sellers);

    // Stage 1 only: the turn dies before clearing.
    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 30, "media", {
      skipClearing: true,
    });
    expect(await cash(db, buyer._id)).toBeCloseTo(1_000_000 - 50, 9);
    for (const seller of sellers) expect(await cash(db, seller._id)).toBe(0);
    expect(await poolTotal(db)).toBeCloseTo(50, 9);

    // The next turn clears the stranded payable, and a further run is a no-op.
    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 31);
    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 32);
    for (const [sellerId, total] of expectedSellerTotals([first]))
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 9);
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    expect(await journalRecords(db, CLEARING)).toHaveLength(1);
  });

  it("resumes a clearing that crashed mid-delivery and pays each seller once", async () => {
    const buyers = [corp("USD", 1), corp("USD", 1)];
    const sellers = Array.from({ length: 8 }, (_, i) =>
      corp((["USD", "EUR", "GBP", "CAD"] as const)[i % 4], [1, 0.9, 0.8, 1.35][i % 4])
    );
    const orders = buyers.map((buyer, i) => order(buyer, sellers, 40 + i, 40, `p${i}`));
    const db = createInMemoryDb();
    seedWorld(
      db,
      buyers.map((buyer, i) => ({ buyer, obligations: [orders[i]] })),
      sellers
    );
    const corporations = db.collection("corporations");
    const realBulkWrite = corporations.bulkWrite.bind(corporations);
    let armed = true;
    corporations.bulkWrite = async (ops) => {
      const result = await realBulkWrite(ops);
      if (armed && ops.length >= 4) {
        armed = false;
        throw new Error("process killed after the seller writes landed");
      }
      return result;
    };

    await expect(
      settleProductAdvertisingObligations(
        db as unknown as Db,
        buyers.map((buyer) => buyer._id),
        40
      )
    ).rejects.toThrow("process killed");
    const [stuck] = await journalRecords(db, CLEARING);
    expect(stuck.status).toBe("partial");

    // Same turn rerun, then a later turn: exactly one payment per seller.
    await settleProductAdvertisingObligations(
      db as unknown as Db,
      buyers.map((buyer) => buyer._id),
      40
    );
    await settleProductAdvertisingObligations(db as unknown as Db, [], 41);
    for (const [sellerId, total] of expectedSellerTotals(orders))
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 9);
    const clearings = await journalRecords(db, CLEARING);
    expect(clearings).toHaveLength(1);
    expect(clearings[0].status).toBe("applied");
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
  });

  it("keeps a deferred seller owed across turns and pays it exactly once", async () => {
    const buyer = corp("USD", 1);
    const moved = corp("EUR", 0.9);
    const steady = corp("GBP", 0.8);
    const first = order(buyer, [moved, steady], 60, 50, "first");
    const second = order(buyer, [moved, steady], 30, 51, "second");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [first, second] }], [moved, steady]);
    await db
      .collection("corporations")
      .updateOne({ _id: moved._id }, { $set: { liquidCurrencyCode: "CAD", countryId: "CA" } });
    const store = db as unknown as Db;
    const totals = expectedSellerTotals([first, second]);
    const movedShare = (o: ProductAdvertisingObligation) =>
      o.sellerAllocations.find((s) => s.corporationId === moved._id.toHexString())!;

    await settleProductAdvertisingObligations(store, [buyer._id], 50);
    expect(await cash(db, steady._id)).toBeCloseTo(
      first.sellerAllocations.find((s) => s.corporationId === steady._id.toHexString())!
        .amountLocal,
      9
    );
    expect(await cash(db, moved._id)).toBe(0);
    // The moved seller's share stays in the pool at the buyer's frozen rate.
    expect(await poolTotal(db)).toBeCloseTo(
      (movedShare(first).amountLocal / movedShare(first).localPerAnchor) *
        first.buyerLocalPerAnchor,
      9
    );

    // Consume the receipt so the second order can settle next turn.
    await db
      .collection("corporations")
      .updateOne({ _id: buyer._id }, { $unset: { mediaProductAdvertisingReceiptV1: "" } });
    await settleProductAdvertisingObligations(store, [buyer._id], 51);
    expect(await cash(db, steady._id)).toBeCloseTo(totals.get(steady._id.toHexString())!, 9);
    expect(await cash(db, moved._id)).toBe(0);

    await db
      .collection("corporations")
      .updateOne({ _id: moved._id }, { $set: { liquidCurrencyCode: "EUR", countryId: "DE" } });
    await settleProductAdvertisingObligations(store, [buyer._id], 52);
    await settleProductAdvertisingObligations(store, [buyer._id], 53);
    expect(await cash(db, moved._id)).toBeCloseTo(totals.get(moved._id.toHexString())!, 9);
    expect(await cash(db, steady._id)).toBeCloseTo(totals.get(steady._id.toHexString())!, 9);
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
  });

  it("keeps a clearing refused by a racing guard out of later clearings until it resumes", async () => {
    const buyer = corp("USD", 1);
    const laterBuyer = corp("USD", 1);
    const racer = corp("EUR", 0.9);
    const steady = corp("GBP", 0.8);
    const first = order(buyer, [racer, steady], 40, 60, "first");
    const later = order(laterBuyer, [racer, steady], 20, 61, "later");
    const db = createInMemoryDb();
    seedWorld(
      db,
      [
        { buyer, obligations: [first] },
        { buyer: laterBuyer, obligations: [later] },
      ],
      [racer, steady]
    );
    const store = db as unknown as Db;
    await settleProductAdvertisingObligations(store, [buyer._id], 60, "media", {
      skipClearing: true,
    });
    const owed = await resolveProductAdvertisingPayables(
      store,
      (await db
        .collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION)
        .find({})
        .toArray()) as unknown as ProductAdvertisingPayable[]
    );
    // The seller moves after the eligibility read: the journal guard refuses.
    await db
      .collection("corporations")
      .updateOne({ _id: racer._id }, { $set: { liquidCurrencyCode: "CAD", countryId: "CA" } });
    const raced = await settleTransition(
      store,
      productAdvertisingClearingTransition("media", 60, owed)!
    );
    expect(raced.status).toBe("partial");

    // A later turn clears only the new order; the raced one stays in flight.
    await settleProductAdvertisingObligations(store, [laterBuyer._id], 61);
    const steadyFirst = first.sellerAllocations.find(
      (s) => s.corporationId === steady._id.toHexString()
    )!.amountLocal;
    const steadyLater = later.sellerAllocations.find(
      (s) => s.corporationId === steady._id.toHexString()
    )!.amountLocal;
    // The raced clearing may or may not have reached the steady seller before
    // the refusal stopped it (leg order); either way the later clearing never
    // pays the raced order again.
    const steadyNow = await cash(db, steady._id);
    expect(
      [steadyLater, steadyFirst + steadyLater].some((v) => Math.abs(v - steadyNow) < 1e-9)
    ).toBe(true);
    // Still moved: the later order's share is deferred, the raced one is in flight.
    expect(await cash(db, racer._id)).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(2);

    await db
      .collection("corporations")
      .updateOne({ _id: racer._id }, { $set: { liquidCurrencyCode: "EUR", countryId: "DE" } });
    await settleProductAdvertisingObligations(store, [], 62);
    await settleProductAdvertisingObligations(store, [], 63);
    const totals = expectedSellerTotals([first, later]);
    expect(await cash(db, racer._id)).toBeCloseTo(totals.get(racer._id.toHexString())!, 9);
    expect(await cash(db, steady._id)).toBeCloseTo(totals.get(steady._id.toHexString())!, 9);
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    const statuses = (await journalRecords(db, CLEARING)).map((row) => row.status);
    expect(statuses.every((status) => status === "applied")).toBe(true);
  });

  it("resumes an in-flight legacy order through its own per-seller legs", async () => {
    const buyer = corp("USD", 1);
    const seller = corp("EUR", 0.9);
    const legacy = order(buyer, [seller], 25, 70, "legacy");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [legacy] }], [seller]);
    const store = db as unknown as Db;
    await db
      .collection("corporations")
      .updateOne({ _id: seller._id }, { $set: { liquidCurrencyCode: "CAD", countryId: "CA" } });
    const old = await settleTransition(
      store,
      legacyProductAdvertisingTransition(buyer._id, legacy, "media")
    );
    expect(old.status).toBe("partial");
    await db
      .collection("corporations")
      .updateOne({ _id: seller._id }, { $set: { liquidCurrencyCode: "EUR", countryId: "DE" } });

    const touched = await settleProductAdvertisingObligations(store, [buyer._id], 70);

    expect(await cash(db, seller._id)).toBeCloseTo(legacy.sellerAllocations[0].amountLocal, 9);
    expect(await cash(db, buyer._id)).toBeCloseTo(1_000_000 - 25, 9);
    const [record] = await journalRecords(db, ORDER);
    expect(record.status).toBe("applied");
    expect(record.legs).toHaveLength(2);
    expect(await journalRecords(db, CLEARING)).toHaveLength(0);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    expect(await poolTotal(db)).toBe(0);
    expect(touched.map((id) => id.toHexString())).toContain(seller._id.toHexString());
    expect(
      (await db.collection("corporations").findOne({ _id: buyer._id }))
        ?.mediaProductAdvertisingReceiptV1
    ).toMatchObject({ projectId: "legacy" });
  });

  it("acknowledges each bounded pool credit before the next chunk", async () => {
    const seller = corp("USD", 1);
    const buyers = Array.from({ length: 151 }, () => corp("USD", 1));
    const orders = buyers.map((buyer, index) => order(buyer, [seller], 10, 198, `chunk-${index}`));
    const db = createInMemoryDb();
    seedWorld(
      db,
      buyers.map((buyer, index) => ({ buyer, obligations: [orders[index]] })),
      [seller]
    );
    const events: string[] = [];
    const pool = db.collection(PRODUCT_ADVERTISING_CLEARING_COLLECTION);
    const updatePool = pool.updateOne.bind(pool);
    pool.updateOne = async (filter, update, options) => {
      const pushed = (update as { $push?: { settledKeys?: { $each?: string[] } } }).$push
        ?.settledKeys?.$each;
      if (pushed) events.push(`credit:${pushed.length}`);
      return updatePool(filter, update, options);
    };
    const journal = db.collection("bankMoneyMoves");
    const writeJournal = journal.bulkWrite.bind(journal);
    journal.bulkWrite = async (ops) => {
      if (
        ops.some(
          (op) =>
            (op as { updateOne?: { update?: { $set?: { "legs.1.applied"?: boolean } } } }).updateOne
              ?.update?.$set?.["legs.1.applied"]
        )
      )
        events.push(`ack:${ops.length}`);
      return writeJournal(ops);
    };

    await settleProductAdvertisingObligations(
      db as unknown as Db,
      buyers.map((buyer) => buyer._id),
      198,
      "media",
      { skipClearing: true }
    );

    expect(events).toEqual(["credit:150", "ack:150", "credit:1", "ack:1"]);
    expect(await journal.countDocuments({ kind: ORDER, status: "applied" })).toBe(151);
    expect(await poolTotal(db)).toBe(1510);
  });

  it("writes legs proportional to orders plus sellers, not orders times sellers", async () => {
    const ORDERS = 141;
    const SELLERS = 486;
    const currencies = [
      ["USD", 1],
      ["EUR", 0.9],
      ["GBP", 0.8],
      ["CAD", 1.35],
    ] as const;
    const sellers = Array.from({ length: SELLERS }, (_, i) =>
      corp(currencies[i % 4][0], currencies[i % 4][1])
    );
    const buyers = Array.from({ length: ORDERS }, (_, i) =>
      corp(currencies[i % 4][0], currencies[i % 4][1])
    );
    const orders = buyers.map((buyer, i) => order(buyer, sellers, 10 + (i % 13), 199, `t${i}`));
    const db = createInMemoryDb();
    seedWorld(
      db,
      buyers.map((buyer, i) => ({ buyer, obligations: [orders[i]] })),
      sellers
    );

    await settleProductAdvertisingObligations(
      db as unknown as Db,
      buyers.map((buyer) => buyer._id),
      199
    );

    const records = (await db.collection("bankMoneyMoves").find({}).toArray()) as Array<{
      _id: string;
      kind: string;
      status?: string;
      legs: Array<{ kind: string; amount: number; applied?: boolean }>;
      projections?: Array<{ projection: { insert?: Record<string, unknown> } }>;
    }>;
    const legs = records.reduce((sum, record) => sum + record.legs.length, 0);
    const legacyLegs = ORDERS * (1 + SELLERS);
    // 2 legs per order, then 4 pool debits and one credit per seller.
    expect(legs).toBe(ORDERS * 2 + currencies.length + SELLERS);
    expect(legacyLegs).toBe(68_667);
    expect(legs).toBeLessThan(legacyLegs / 50);
    for (const [sellerId, total] of expectedSellerTotals(orders)) {
      const paid = await cash(db, new ObjectId(sellerId));
      expect(Math.abs(paid - total)).toBeLessThan(1e-9);
    }
    expect(await poolTotal(db)).toBeLessThan(1e-9);

    // Every order's receipt names its full seller set, and its journal record
    // carries totals only: the per-seller table is stored once, not inside the
    // record every projection of that move reads back.
    const buyerRows = await db
      .collection("corporations")
      .find({ _id: { $in: buyers.map((buyer) => buyer._id) } })
      .toArray();
    expect(buyerRows).toHaveLength(ORDERS);
    for (const [index, row] of buyerRows.entries()) {
      expect(row.mediaProductAdvertisingReceiptV1).toMatchObject({
        projectId: orders[index].projectId,
        turn: 199,
        amountAnchor: orders[index].amountAnchor,
      });
      expect(
        (row.mediaProductAdvertisingReceiptV1 as { sellerCorporationIds?: string[] })
          .sellerCorporationIds
      ).toHaveLength(SELLERS);
    }
    const orderRecords = records.filter((record) => record.kind === ORDER);
    expect(orderRecords).toHaveLength(ORDERS);
    for (const record of orderRecords) {
      const frozen = JSON.stringify(record);
      expect(frozen).not.toContain("sellerAllocations");
      // The durable cash witness adds a fixed-size buyer receipt, not a seller table.
      expect(frozen.length).toBeLessThan(17_000);
      expect(record.status).toBe("applied");
    }
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      0
    );
  });

  it("stores one frozen seller table per order, outside the journal record", async () => {
    const buyer = corp("USD", 1);
    const sellers = [corp("USD", 1), corp("EUR", 0.9), corp("GBP", 0.8), corp("CAD", 1.35)];
    const first = order(buyer, sellers, 50, 90, "first");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [first] }], sellers);

    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 90, "media", {
      skipClearing: true,
    });

    const payable = await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).findOne({});
    const key = `media-product-advertising:90:${buyer._id.toHexString()}:first`;
    expect(payable?._id).toBe(key);
    // The payable carries the order's totals and no per-seller split.
    expect(payable).not.toHaveProperty("sellerAllocations");
    expect(payable?.poolAmountLocal).toBe(first.buyerAmountLocal);
    const table = await db
      .collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION)
      .findOne({ _id: key });
    expect(table?.turn).toBe(90);
    expect(table?.family).toBe("media");
    expect(
      (table?.sellerAllocations as Array<{ corporationId: string }>).map(
        (seller) => seller.corporationId
      )
    ).toEqual(first.sellerAllocations.map((seller) => seller.corporationId));

    // The clearing prices the payable from that table and then removes both.
    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 90);
    for (const [sellerId, total] of expectedSellerTotals([first]))
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 9);
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      0
    );
  });

  it("resumes an order whose payable insert never landed", async () => {
    const buyer = corp("USD", 1);
    const sellers = [corp("USD", 1), corp("EUR", 0.9), corp("GBP", 0.8), corp("CAD", 1.35)];
    const first = order(buyer, sellers, 90, 100, "first");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [first] }], sellers);
    const store = db as unknown as Db;
    const payables = db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION);
    const realInsertOne = payables.insertOne.bind(payables);
    let armed = true;
    payables.insertOne = async (doc) => {
      if (armed) {
        armed = false;
        throw new Error("process killed before the payable landed");
      }
      return realInsertOne(doc);
    };

    await settleProductAdvertisingObligations(store, [buyer._id], 100, "media", {
      skipClearing: true,
    });

    // The debit and the pool credit landed, nothing is owed yet, and the table
    // quoted for the order is already durable.
    expect(await cash(db, buyer._id)).toBeCloseTo(1_000_000 - 90, 9);
    for (const seller of sellers) expect(await cash(db, seller._id)).toBe(0);
    expect(await poolTotal(db)).toBeCloseTo(90, 9);
    const [stuck] = await journalRecords(db, ORDER);
    expect(stuck.status).toBe("partial");
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      1
    );

    // The next turn finishes the record from the same table and pays once.
    await settleProductAdvertisingObligations(store, [buyer._id], 101);
    for (const [sellerId, total] of expectedSellerTotals([first]))
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 9);
    expect(await cash(db, buyer._id)).toBeCloseTo(1_000_000 - 90, 9);
    expect((await journalRecords(db, ORDER)).map((record) => record.status)).toEqual(["applied"]);
    expect(await poolTotal(db)).toBeLessThan(1e-9);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      0
    );
  });

  it("settles once when the claim never happened, reusing the written table", async () => {
    const buyer = corp("USD", 1);
    const sellers = [corp("USD", 1), corp("EUR", 0.9)];
    const first = order(buyer, sellers, 40, 110, "first");
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [first] }], sellers);
    const store = db as unknown as Db;
    const journal = db.collection("bankMoneyMoves");
    const realInsertOne = journal.insertOne.bind(journal);
    let armed = true;
    journal.insertOne = async (doc) => {
      if (armed) {
        armed = false;
        throw new Error("process killed before the claim");
      }
      return realInsertOne(doc);
    };

    await expect(
      settleProductAdvertisingObligations(store, [buyer._id], 110, "media", { skipClearing: true })
    ).rejects.toThrow("process killed");
    expect(await cash(db, buyer._id)).toBe(1_000_000);
    expect(await journalRecords(db, ORDER)).toHaveLength(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      1
    );

    await settleProductAdvertisingObligations(store, [buyer._id], 110);
    for (const [sellerId, total] of expectedSellerTotals([first]))
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 9);
    expect(await cash(db, buyer._id)).toBeCloseTo(1_000_000 - 40, 9);
    expect(await journalRecords(db, ORDER)).toHaveLength(1);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      0
    );
  });

  it("drops the table of an order it discards for a missing witness", async () => {
    const buyer = corp("USD", 1);
    const seller = corp("USD", 1);
    const witnessed = order(buyer, [seller], 25, 120, "withdrawn");
    const legacy = {
      ...witnessed,
      sellerAllocations: witnessed.sellerAllocations.map(
        ({ denomination: _denomination, ...allocation }) => allocation
      ),
    };
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [] }], [seller]);
    await db
      .collection("corporations")
      .updateOne({ _id: buyer._id }, { $set: { mediaProductAdvertisingObligationsV1: [legacy] } });

    await settleProductAdvertisingObligations(db as unknown as Db, [buyer._id], 120);

    expect(await cash(db, buyer._id)).toBe(1_000_000);
    expect(await cash(db, seller._id)).toBe(0);
    expect(await db.collection(PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION).countDocuments({})).toBe(
      0
    );
    expect(
      (await db.collection("corporations").findOne({ _id: buyer._id }))
        ?.mediaProductAdvertisingObligationsV1
    ).toEqual([]);
  });

  it("defers a seller whose micro-credit is below ULP without blocking other sellers", async () => {
    const buyer = corp("USD", 1);
    const billionaire = corp("USD", 1);
    const normal = corp("EUR", 0.9);
    // Custom tiny order: billionaire gets 1e-7 USD (sub-ULP at 2e10), normal gets ~0.9 EUR.
    const smallOrder: ProductAdvertisingObligation = {
      projectId: "micro-ulp",
      turn: 130,
      amountAnchor: 1 + 1e-7,
      buyerAmountLocal: 1 + 1e-7,
      buyerCurrencyCode: "USD",
      buyerLocalPerAnchor: 1,
      buyerDenomination: witness(buyer),
      sellerAllocations: [
        {
          corporationId: billionaire._id.toHexString(),
          amountLocal: 1e-7,
          currencyCode: "USD",
          localPerAnchor: 1,
          denomination: witness(billionaire),
        },
        {
          corporationId: normal._id.toHexString(),
          amountLocal: 0.9,
          currencyCode: "EUR",
          localPerAnchor: 0.9,
          denomination: witness(normal),
        },
      ],
    };
    const db = createInMemoryDb();
    seedWorld(db, [{ buyer, obligations: [smallOrder] }], [billionaire, normal]);
    const initialBillionaireCash = 20_000_000_000;
    await db
      .collection("corporations")
      .updateOne({ _id: billionaire._id }, { $set: { liquidCapital: initialBillionaireCash } });

    const store = db as unknown as Db;
    await settleProductAdvertisingObligations(store, [buyer._id], 130);

    // Normal seller was paid, billionaire share stayed in the pool as a residual, zero rejections.
    expect(await cash(db, normal._id)).toBeCloseTo(0.9, 9);
    expect(await cash(db, billionaire._id)).toBe(initialBillionaireCash);
    expect(await poolTotal(db)).toBeCloseTo(1e-7, 12);
    const clearingsAfterFirst = await journalRecords(db, CLEARING);
    expect(clearingsAfterFirst.every((record) => record.status === "applied")).toBe(true);

    // Next turn: only the unrepresentable residual remains, so no rejected transition is created.
    await settleProductAdvertisingObligations(store, [], 131);
    const clearingsAfterSecond = await journalRecords(db, CLEARING);
    expect(clearingsAfterSecond).toHaveLength(1);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(1);

    // Once billionaire spends down so the credit is representable, the residual clears cleanly.
    await db
      .collection("corporations")
      .updateOne({ _id: billionaire._id }, { $set: { liquidCapital: 100 } });
    await clearProductAdvertisingPayables(store, "media", 132);
    expect(await cash(db, billionaire._id)).toBeCloseTo(100 + 1e-7, 12);
    expect(await poolTotal(db)).toBeLessThan(1e-12);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
  });

  it("partitions large backlogs and clears all payables across bounded batches", async () => {
    const buyers = [corp("USD", 1), corp("USD", 1)];
    const sellers = [corp("USD", 1), corp("EUR", 0.9), corp("GBP", 0.8)];
    const db = createInMemoryDb();
    const orders: ProductAdvertisingObligation[] = [];
    // Vary seller rates by order like multi-turn floating FX so distinct credit
    // groups grow across the backlog instead of merging into 3 groups.
    for (let i = 0; i < 65; i++) {
      const b = buyers[i % buyers.length];
      const step = 1 + i * 0.001;
      orders.push(
        order(
          b,
          sellers,
          10 + (i % 5),
          140 + i,
          `backlog-${i}`,
          b.rate,
          sellers.map((s) => s.rate * step)
        )
      );
    }
    seedWorld(
      db,
      buyers.map((b) => ({ buyer: b, obligations: [] })),
      sellers
    );
    const store = db as unknown as Db;

    // Stage 1 leaves 65 unpaid payables with 195 distinct (seller, rate) groups.
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      const buyerId = buyers[i % buyers.length]._id;
      await db.collection("corporations").updateOne(
        { _id: buyerId },
        {
          $set: { mediaProductAdvertisingObligationsV1: [o] },
          $unset: { mediaProductAdvertisingReceiptV1: "" },
        }
      );
      await settleProductAdvertisingObligations(store, [buyerId], o.turn, "media", {
        skipClearing: true,
      });
    }
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(
      65
    );

    const rawOwed = (await db
      .collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION)
      .find({})
      .toArray()) as unknown as ProductAdvertisingPayable[];
    const owed = await resolveProductAdvertisingPayables(store, rawOwed);
    // Custom caps verify both maxPayables and maxCreditGroups splitting.
    expect(partitionClearingPayables(owed, 50, 3500).map((b) => b.length)).toEqual([50, 15]);
    expect(partitionClearingPayables(owed, 500, 9).every((b) => b.length <= 3)).toBe(true);

    // Stage 2 clears a multi-hundred-payable backlog across bounded batches.
    const largeDue = Array.from({ length: 1_200 }, (_, i) => ({
      ...owed[0],
      _id: `synthetic-${String(i).padStart(4, "0")}`,
      sellerAllocations: owed[0].sellerAllocations.map((s, idx) => ({
        ...s,
        localPerAnchor: 1 + (i * 3 + idx) * 0.0001,
      })),
    }));
    expect(partitionClearingPayables(largeDue).map((b) => b.length)).toEqual([500, 500, 200]);

    // And the real DB backlog clears to zero cleanly across all sellers.
    await clearProductAdvertisingPayables(store, "media", 220);
    const clearings = await journalRecords(db, CLEARING);
    expect(clearings.every((record) => record.status === "applied")).toBe(true);
    for (const [sellerId, total] of expectedSellerTotals(orders)) {
      expect(await cash(db, new ObjectId(sellerId))).toBeCloseTo(total, 8);
    }
    expect(await poolTotal(db)).toBeLessThan(1e-8);
    expect(await db.collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION).countDocuments({})).toBe(0);
  });
});
