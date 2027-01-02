import { ObjectId, type Db } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { CountryId } from "@/lib/constants/countries";
import { billsCollection } from "@/lib/db/repositories/bills";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { LEGISLATIVE_EMBARGO_DURATION_TURNS } from "@/lib/trade/constants";

type EmbargoBill = Pick<Bill, "_id" | "countryId" | "sponsorId" | "provisions">;

const key = (source: string, target: string, commodity: string, direction: string) =>
  `${source}|${target}|${commodity}|${direction}`;
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const MAX_RECONCILED_SCOPES = 64;
const reconciledBills = createDbScopedCache(
  () => new BoundedLruMap<string, string>(MAX_RECONCILED_SCOPES)
);

type Restriction = Omit<TradeEmbargo, "_id">;
type EmbargoScope = Pick<Restriction, "targetCountry" | "commodity" | "direction">;

/** Lift every restriction the repeal covers. Lifting one way of a two-way embargo keeps the other. */
function repeal(active: Map<string, Restriction>, source: CountryId, lifted: EmbargoScope) {
  for (const [k, entry] of [...active]) {
    if (entry.sourceCountry !== source || entry.targetCountry !== lifted.targetCountry) continue;
    if (lifted.commodity !== "all" && lifted.commodity !== entry.commodity) continue;
    if (lifted.direction === "both" || lifted.direction === entry.direction) active.delete(k);
    else if (entry.direction === "both") {
      const direction = lifted.direction === "import" ? "export" : "import";
      const remaining = key(source, entry.targetCountry, entry.commodity, direction);
      active.delete(k);
      if (!active.has(remaining)) active.set(remaining, { ...entry, direction });
    }
  }
}

/** A two-way embargo already cut to one direction is stored that way and keeps its expiry. */
function narrowedExpiry(
  stored: ReadonlyMap<string, number> | undefined,
  billId: string,
  source: CountryId,
  scope: EmbargoScope
) {
  if (scope.direction !== "both") return undefined;
  const at = (direction: "import" | "export") =>
    stored?.get(`${billId}|${key(source, scope.targetCountry, scope.commodity, direction)}`);
  return at("import") ?? at("export");
}

/**
 * Replay signed embargo / end_embargo provisions (in enactment order) into the
 * final set of durable, legislation-origin embargoes. `embargo` adds (or
 * overwrites) a directed restriction; `end_embargo` repeals every one it covers.
 * Pure — the DB wrapper below persists the result.
 */
export function resolveLegislatedEmbargoes(
  bills: EmbargoBill[],
  currentTurn: number,
  existingExpiryByKey?: ReadonlyMap<string, number>
): Omit<TradeEmbargo, "_id">[] {
  const active = new Map<string, Omit<TradeEmbargo, "_id">>();
  for (const bill of bills) {
    const source = bill.countryId;
    if (!source) continue;
    const createdBy = bill.sponsorId ?? bill._id;
    for (const p of bill.provisions ?? []) {
      if (p.type === "embargo") {
        const k = key(source, p.targetCountry, p.commodity, p.direction);
        const billKey = `${String(bill._id)}|${k}`;
        const expiresTurn =
          existingExpiryByKey?.get(billKey) ??
          existingExpiryByKey?.get(k) ??
          narrowedExpiry(existingExpiryByKey, String(bill._id), source, p) ??
          currentTurn + LEGISLATIVE_EMBARGO_DURATION_TURNS;
        active.set(k, {
          sourceCountry: source,
          targetCountry: p.targetCountry,
          commodity: p.commodity,
          direction: p.direction,
          mode: p.mode,
          ...(p.mode === "cap" && p.cap !== undefined ? { cap: p.cap } : {}),
          origin: "legislation",
          createdTurn: currentTurn,
          expiresTurn,
          createdBy,
          sourceBillId: bill._id,
        });
      } else if (p.type === "end_embargo") {
        repeal(active, source, p);
      }
    }
  }
  return [...active.values()].filter(
    (entry) => entry.expiresTurn === undefined || entry.expiresTurn > currentTurn
  );
}

/**
 * Rebuild legislation-origin embargoes from signed embargo bills. Full rebuild
 * (delete + reinsert) so repeals and overwrites land exactly; minister-origin
 * embargoes are untouched. Idempotent. Mirrors `reconcileSignedTariffBills`.
 */
export async function reconcileSignedEmbargoBills(
  db: Db,
  currentTurn: number,
  countryId?: CountryId
): Promise<void> {
  const query: Record<string, unknown> = {
    status: "signed",
    provisions: { $elemMatch: { type: { $in: ["embargo", "end_embargo"] } } },
  };
  if (countryId) query.countryId = countryId;

  const scope = countryId ?? "world";
  const previous = reconciledBills.peek(db)?.get(scope);
  if (previous !== undefined) {
    const billStamps = await billsCollection(db)
      .find(query, { projection: { updatedAt: 1 } })
      .sort({ enactedAt: 1, updatedAt: 1, _id: 1 })
      .toArray();
    if (billStamps.map((bill) => `${bill._id}:${bill.updatedAt ?? ""}`).join("|") === previous)
      return;
  }

  const signedBills = await billsCollection(db)
    .find(query, { projection: { countryId: 1, sponsorId: 1, provisions: 1 } })
    .sort({ enactedAt: 1, updatedAt: 1, _id: 1 })
    .toArray();
  const watermark = signedBills.map((bill) => `${bill._id}:${bill.updatedAt ?? ""}`).join("|");

  const embargoCol = tradeEmbargoesCollection(db);
  const existingFilter: Record<string, unknown> = { origin: "legislation" };
  if (countryId) existingFilter.sourceCountry = countryId;
  const existingDocs = await embargoCol
    .find(existingFilter, {
      projection: {
        sourceCountry: 1,
        targetCountry: 1,
        commodity: 1,
        direction: 1,
        sourceBillId: 1,
        expiresTurn: 1,
      },
    })
    .toArray();
  const existingExpiryByKey = new Map<string, number>();
  for (const doc of existingDocs) {
    if (typeof doc.expiresTurn === "number" && Number.isFinite(doc.expiresTurn)) {
      const k = key(doc.sourceCountry, doc.targetCountry, doc.commodity, doc.direction);
      const mapKey = doc.sourceBillId ? `${String(doc.sourceBillId)}|${k}` : k;
      const prior = existingExpiryByKey.get(mapKey);
      // Keep the earliest expiry per bill so an expired bill cannot resurrect on re-sync.
      if (prior === undefined || doc.expiresTurn < prior) {
        existingExpiryByKey.set(mapKey, doc.expiresTurn);
      }
    }
  }

  const resolved = resolveLegislatedEmbargoes(signedBills, currentTurn, existingExpiryByKey).filter(
    (e) => !countryId || e.sourceCountry === countryId
  );

  // Retain already-expired rows as tombstones so later watermarks/restarts cannot recreate them,
  // while a new renewal bill (new _id) still gets a fresh sunset window.
  const deleteFilter: Record<string, unknown> = {
    origin: "legislation",
    $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: currentTurn } }],
  };
  if (countryId) deleteFilter.sourceCountry = countryId;
  await embargoCol.deleteMany(deleteFilter);
  if (resolved.length > 0) {
    await embargoCol.insertMany(
      resolved.map((e) => ({ ...e, _id: new ObjectId() }) as TradeEmbargo)
    );
  }
  reconciledBills.get(db).set(scope, watermark);
}
