import { moneyMoveTargetsCollection } from "@/lib/db/repositories/moneyMoveTargets";
import { ObjectId, type Db, type Document } from "mongodb";
import type { MoneyMoveLeg } from "./moneyMove";
import { cashDeltaIsRepresented } from "./rules/representedCashDelta";

type CashTarget = Document & { _id: string | number | ObjectId };
interface CashGroup {
  ids: Map<string, string | number | ObjectId>;
  paths: Set<string>;
  legs: MoneyMoveLeg[];
}

const idKey = (id: unknown) => `${typeof id}:${String(id)}`;
function balanceAt(row: Document, path: string): number {
  const value = path
    .split(".")
    .reduce<unknown>(
      (value, part) => (value && typeof value === "object" ? (value as Document)[part] : undefined),
      row
    );
  return value == null ? 0 : typeof value === "number" ? value : NaN;
}

export type PreflightTargetRows<T extends Document = CashTarget> = Map<string, Map<string, T>>;

/** Batch only balance fields; never repeat an expression for every payout recipient. */
export async function preflightCashPrecision(
  db: Db,
  legs: readonly MoneyMoveLeg[]
): Promise<boolean> {
  const { valid } = await preflightCashPrecisionWithTargets(db, legs);
  return valid;
}

/** Same cohort read, optionally projecting extra receipt/revision fields for reuse by batch delivery. */
export async function preflightCashPrecisionWithTargets<T extends Document = CashTarget>(
  db: Db,
  legs: readonly MoneyMoveLeg[],
  extraFields: readonly string[] = []
): Promise<{ valid: boolean; rows: PreflightTargetRows<T> }> {
  const groups = new Map<string, CashGroup>();
  for (const leg of legs) {
    if (
      (leg.kind !== "debit" && leg.kind !== "credit") ||
      !leg.amount ||
      !leg.collection ||
      !leg.path ||
      leg.filter?._id === undefined
    )
      continue;
    const id = leg.filter._id;
    if (typeof id !== "string" && typeof id !== "number" && !(id instanceof ObjectId)) continue;
    const group: CashGroup = groups.get(leg.collection) ?? {
      ids: new Map(),
      paths: new Set(),
      legs: [],
    };
    group.ids.set(idKey(id), id);
    group.paths.add(leg.path);
    group.legs.push(leg);
    groups.set(leg.collection, group);
  }
  const rows: PreflightTargetRows<T> = new Map();
  const results = await Promise.all(
    [...groups].map(async ([name, group]) => {
      const cohort = await checkCollectionCash<T>(db, name, group, extraFields);
      rows.set(name, cohort.byId);
      return cohort.valid;
    })
  );
  return { valid: results.every(Boolean), rows };
}

/** One projected query for a collection cohort, independent of its recipient count. */
async function checkCollectionCash<T extends Document = CashTarget>(
  db: Db,
  name: string,
  group: CashGroup,
  extraFields: readonly string[]
): Promise<{ valid: boolean; byId: Map<string, T> }> {
  const paths = [...group.paths].filter(
    (path) => ![...group.paths].some((parent) => path.startsWith(`${parent}.`))
  );
  const rows = await moneyMoveTargetsCollection<T & { _id: string | number | ObjectId }>(db, name)
    .find(
      { _id: { $in: [...group.ids.values()] } },
      { projection: Object.fromEntries(["_id", ...paths, ...extraFields].map((path) => [path, 1])) }
    )
    .toArray();
  const byId = new Map(rows.map((row) => [idKey(row._id), row]));
  const valid = group.legs.every((leg) => {
    const row = byId.get(idKey(leg.filter!._id));
    // Missing targets keep the journal's existing explicit recovery behavior.
    return (
      !row ||
      cashDeltaIsRepresented(
        balanceAt(row, leg.path!),
        (leg.kind === "debit" ? -1 : 1) * leg.amount
      )
    );
  });
  return { valid, byId };
}
