import type { AnyBulkWriteOperation, Collection, ObjectId } from "mongodb";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import {
  mergeRegionFiscalStocks,
  mergeNumericStocks,
  mergedRegionCapital,
  mergeConflictCapacityApplied,
} from "./rules/mergeRegionStocks";
/**
 * Fuse one region into another INSIDE the same country, then remove the source.
 *
 * NOT `transferRegion`. That moves a region ACROSS a border and assumes both
 * countries survive; this assumes the source region does not survive at all.
 * Expressing this as a transfer would leave a region that owns nothing but is
 * still enumerated.
 *
 * RUNS AFTER THE COUNTRY MERGE, NOT BEFORE. Both regions must already belong
 * to the same country; otherwise this would be a cross-border fuse, which this
 * function does not do and callers must not ask of it.
 *
 * Written for East Berlin joining Berlin on reunification, but nothing here
 * names Berlin.
 */
import type { Db } from "mongodb";

import type { CountryId } from "@/lib/constants/countries";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { REGION_SCOPED_COLLECTIONS } from "@/lib/referendum/transfer/regionScopedCollections";
import { REGION_PARTY_COLLECTIONS } from "@/lib/referendum/transfer/evacuateRegionPolitics";
import { rescaleRegionDelegations } from "./apportionChamber";
import { statePartyOrgIdFor } from "@/lib/db/partyLookup";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

/** A unique index that constrains `field`, as the fuse needs to see it. */
interface UniqueIndexOverField {
  /** The indexed key names, in order. */
  keys: string[];
  /**
   * The index's `partialFilterExpression`, or null when it constrains every row.
   * A PARTIAL index only constrains rows matching this, so two rows sharing a key
   * are only in conflict when BOTH match it.
   */
  partial: Record<string, unknown> | null;
}

/**
 * The UNIQUE indexes on `collection` that include `field`.
 *
 * Fails OPEN — a collection that does not exist yet, or a driver that will not
 * report indexes, answers "none" and takes the ordinary re-point path. That is
 * what this did before the check existed, so an introspection problem cannot make
 * a merge worse than it already was.
 */
async function uniqueIndexesOver(
  db: Db,
  collection: string,
  field: string
): Promise<UniqueIndexOverField[]> {
  try {
    const indexes = await db.collection(collection).indexes();
    return indexes
      .filter((index) => index.unique === true && (index.key as Record<string, unknown>)?.[field])
      .map((index) => ({
        keys: Object.keys(index.key as Record<string, unknown>),
        partial: (index.partialFilterExpression as Record<string, unknown> | undefined) ?? null,
      }));
  } catch {
    return [];
  }
}

/**
 * Re-point one region-keyed collection onto the surviving region, for a FUSE.
 *
 * A transfer can always re-point: the region keeps its identity under a new
 * owner. A FUSE cannot, because two regions become one and any UNIQUE index
 * over the region field then has two rows competing for a single key.
 * `stateResourceCapacity` (unique on `stateId`) threw mid-merge on a live
 * reunification.
 *
 * Only rows a unique index ACTUALLY constrains are considered: a partial index
 * binds the rows matching its filter and no others.
 *
 * WHERE THE TWO ROWS COLLIDE, THE SURVIVOR'S STANDS and the absorbed region's
 * is dropped: fusing them would mean merging their CONTENTS, and the survivor
 * already has its own. Rows that do NOT collide still cross.
 */
async function fuseRegionKeyedCollection(
  db: Db,
  collection: string,
  field: string,
  fromRegionId: string,
  toRegionId: string,
  now: Date
): Promise<number> {
  const coll = db.collection<Record<string, unknown>>(collection);
  const mergedStocks = new Map<string, { id: unknown; fields: Record<string, unknown> }>();
  const keySignature = (values: readonly unknown[]): string =>
    JSON.stringify(
      values.map((v) => {
        if (v == null) return null;
        if (typeof v === "object" && "toHexString" in v && typeof v.toHexString === "function") {
          return { $oid: v.toHexString() };
        }
        return v;
      })
    );
  const deleteIds: unknown[] = [];
  for (const { keys, partial } of await uniqueIndexesOver(db, collection, field)) {
    const others = keys.filter((key) => key !== field);
    // A PARTIAL index only constrains rows matching its filter, so only those
    // can collide. The server must evaluate the filter to match what the index
    // sees for expressions like `{ status: "active", partyId: { $exists: true } }`.
    // Otherwise the check deletes non-conflicting rows: `statePartyCandidates` is
    // unique only while `status` is "active", so a withdrawn candidacy on the
    // target key would take a LIVE one with it.
    // FILTER FIRST, REGION SECOND: a partial expression can constrain the region
    // field itself, and spreading it last would scope the scan to every region.
    const bothRows = await coll
      .find({ ...(partial ?? {}), [field]: { $in: [fromRegionId, toRegionId] } })
      .toArray();
    const sourceRows = bothRows.filter((row) => row[field] === fromRegionId);
    const targetRows = bothRows.filter((row) => row[field] === toRegionId);
    const targetByKey = new Map<string, Record<string, unknown>>();
    for (const target of targetRows) {
      const sig = keySignature(others.map((key) => target[key] ?? null));
      if (!targetByKey.has(sig)) targetByKey.set(sig, target);
    }
    for (const row of sourceRows) {
      // What this row would become once re-pointed. An explicit null matches a
      // missing field too, so a row that omits one of the key parts is compared
      // the same way the index compares it.
      const existing = targetByKey.get(keySignature(others.map((key) => row[key] ?? null)));
      if (existing) {
        if (collection === "stateResourceCapacity") {
          const prior = mergedStocks.get(String(existing._id))?.fields ?? existing;
          const stocks: Record<string, unknown> = {};
          for (const property of ["resources", "extractedUnits", "extractionOpeningUnits"])
            if (row[property])
              stocks[property] = mergeNumericStocks(
                prior[property] as Record<string, number> | undefined,
                row[property] as Record<string, number>
              );
          mergedStocks.set(String(existing._id), {
            id: existing._id,
            fields: { ...prior, ...stocks },
          });
        } else if (
          [
            "energyPlants",
            "infraProjects",
            "extractionContracts",
            "corporateSectors",
            "subsidies",
            "prospectingSurveys",
            "characterStateOrg",
          ].includes(collection)
        ) {
          throw new Error(`Region fusion requires an explicit collision plan for ${collection}`);
        }
        deleteIds.push(row._id);
      }
    }
  }
  if (deleteIds.length > 0) {
    await coll.deleteMany({ _id: { $in: deleteIds } } as Record<string, unknown>);
  }
  if (mergedStocks.size)
    await coll.bulkWrite(
      [...mergedStocks.values()].map(({ id, fields }) => {
        const { _id, ...stocks } = fields;
        return {
          updateOne: {
            filter: { _id: id } as Record<string, unknown>,
            update: { $set: { ...stocks, updatedAt: now } },
          },
        };
      })
    );
  const res = await coll.updateMany(
    { [field]: fromRegionId },
    { $set: { [field]: toRegionId, updatedAt: now } }
  );
  return res?.modifiedCount ?? 0;
}

export interface MergeRegionArgs {
  fromRegionId: string;
  toRegionId: string;
  currentTurn: number;
}

export interface MergeRegionResult {
  ok: boolean;
  error?: string;
  retired: boolean;
  documentsMoved: number;
}

/**
 * Fields that ADD when two regions become one.
 *
 * Everything else on the states doc is a rate, a label or a derived figure.
 * Rates are deliberately NOT averaged here: a population-weighted mean of two
 * regions' unemployment is not the merged region's unemployment, and
 * `computeNationalMetrics` recomputes the derived figures from the merged
 * population anyway.
 */
const ADDITIVE_STATE_FIELDS = ["population", "gdp", "houseDistricts", "stateSenateSeats"] as const;

async function mergeRegionAtomic(db: Db, args: MergeRegionArgs): Promise<MergeRegionResult> {
  return withAtomicResult(db, (tx) => mergeRegion(tx, args));
}
async function mergeRegion(db: Db, args: MergeRegionArgs): Promise<MergeRegionResult> {
  const { fromRegionId, toRegionId, currentTurn } = args;
  const now = new Date();
  const empty = { retired: false, documentsMoved: 0 };

  if (fromRegionId === toRegionId) {
    return { ok: false, error: "A region cannot absorb itself.", ...empty };
  }

  const source = await statesCollection(db).findOne({ _id: fromRegionId });
  const target = await statesCollection(db).findOne({ _id: toRegionId });

  // IDEMPOTENT, and the ABSENT SOURCE is how that is detected. This ends by
  // deleting the source document, so a re-run after a partial failure finds
  // nothing left to merge -- which is success, not an error. A missing source
  // beside a live target means the work is already done; both missing means the
  // caller named regions that do not exist.
  if (!source) {
    return target
      ? { ok: true, retired: true, documentsMoved: 0 }
      : { ok: false, error: `Region ${fromRegionId} not found.`, ...empty };
  }
  if (!target) {
    return { ok: false, error: `Region ${toRegionId} not found.`, ...empty };
  }
  // Both halves must already be under one flag. A cross-border fuse would leave
  // officials seated in a region their country does not own, and is a caller
  // ordering mistake rather than a state this function should try to reconcile.
  if (source.countryId !== target.countryId) {
    return {
      ok: false,
      error: `Regions ${fromRegionId} and ${toRegionId} are in different countries.`,
      ...empty,
    };
  }

  const inc: Record<string, number> = {};
  for (const field of ADDITIVE_STATE_FIELDS) {
    const value: unknown = Reflect.get(source, field);
    if (typeof value === "number" && value !== 0) inc[field] = value;
  }
  if (Object.keys(inc).length > 0) {
    await statesCollection(db).updateOne(
      { _id: toRegionId },
      {
        $inc: inc,
        $unset: { subhourBase: "", subhourStep: "" },
        $set: {
          capitalStock: mergedRegionCapital(source, target),
          conflictCapacityApplied: mergeConflictCapacityApplied(
            source.conflictCapacityApplied,
            target.conflictCapacityApplied
          ),
          updatedAt: now,
        },
      }
    );
  }

  // Re-point every region-keyed document at the surviving region. The key
  // VARIANTS come from the shared table, so a collection registered there for the
  // cross-border transfer is covered here too.
  await mergeRegionBudgetStocks(
    stateBudgetsCollection<RegionFinancialDoc>(db),
    fromRegionId,
    toRegionId,
    now
  );
  await mergeRegionBudgetStocks(
    regionalBudgetsCollection<RegionFinancialDoc>(db),
    fromRegionId,
    toRegionId,
    now
  );
  let documentsMoved = 0;
  for (const scope of REGION_SCOPED_COLLECTIONS) {
    const field =
      scope.key === "regionIdField"
        ? "regionId"
        : scope.key === "stateIdField"
          ? "stateId"
          : scope.key === "stateField"
            ? "state"
            : scope.key === "homeStateField"
              ? "homeState"
              : null;
    // `idIsState` and `compositeCountryState` documents are keyed BY the region,
    // so there is exactly one per region and fusing them would mean merging their
    // CONTENTS rather than re-pointing a field. The target already has its own,
    // and `computeNationalMetrics` recomputes the derived figures from the merged
    // population, so the source's are DELETED rather than merged.
    //
    // Deleting matters now that the region document itself goes: these carry a
    // `countryId`, and the phases that drive regions by that field would go on
    // scoring metrics for a Land that is no longer on the map.
    if (!field) {
      const id =
        scope.key === "compositeCountryState"
          ? `${String(source.countryId)}_${fromRegionId}`
          : fromRegionId;
      const gone = await db
        .collection<Record<string, unknown>>(scope.collection)
        .deleteOne({ _id: id } as Record<string, unknown>);
      documentsMoved += gone?.deletedCount ?? 0;
      continue;
    }
    // Collision-aware, because this is a FUSE: any unique index over the region
    // field has two rows competing for one key once the two regions become one.
    // Read off the live indexes rather than a hand-kept list — the failure mode is
    // a duplicate-key throw in the middle of a merge that has already moved half a
    // country, and a list is exactly the thing that goes stale.
    documentsMoved += await fuseRegionKeyedCollection(
      db,
      scope.collection,
      field,
      fromRegionId,
      toRegionId,
      now
    );
  }

  // The region PARTY collections are also not in the table above — the transfer
  // path owns them through `evacuateRegionPolitics` — so a fuse must re-home
  // them itself, or the absorbed half's party organisations (their treasuries
  // included, freshly currency-converted by the border crossing) end up keyed
  // to a region this function is about to delete, invisible to every page that
  // enumerates orgs by the country's live regions.
  //
  // `statePartyOrg` is collision-aware: on a reunification fuse the two halves'
  // parties are disjoint (they came from different countries), but a general
  // fuse can find the SAME party organised in both halves, and two rows for one
  // (party, region) pair would break the one-org-per-party read. Treasuries add;
  // the survivor's settings stand. Everything else in the list is ledger/history
  // shaped and re-points wholesale.
  interface RegionPartyOrg {
    _id: string | ObjectId;
    partyId?: string;
    stateId?: string;
    treasury?: number;
    updatedAt?: Date;
  }
  const partyOrgs = statePartyOrgCollection<RegionPartyOrg>(db);
  const sourceOrgs = await partyOrgs.find({ stateId: fromRegionId }).toArray();
  // One read of the target's orgs up front, not a collision probe per source org.
  const targetOrgsByParty = new Map(
    sourceOrgs.length > 0
      ? (await partyOrgs.find({ stateId: toRegionId }).toArray()).map((org) => [org.partyId, org])
      : []
  );
  const partyOrgOps: AnyBulkWriteOperation<RegionPartyOrg>[] = [];
  for (const org of sourceOrgs) {
    const existing = targetOrgsByParty.get(org.partyId);
    if (existing) {
      const treasury = typeof org.treasury === "number" ? org.treasury : 0;
      partyOrgOps.push(
        {
          updateOne: {
            filter: { _id: existing._id },
            update: { $inc: { treasury }, $set: { updatedAt: now } },
          },
        },
        { deleteOne: { filter: { _id: org._id } } }
      );
    } else {
      // RE-KEYED, not `$set`. `statePartyOrg._id` is `${stateId}_${partyId}`, so
      // a row whose `_id` disagrees with its `stateId` renders one party's
      // organisation on another's page. `_id` is immutable, so this is delete +
      // insert. The target key is free by construction: this branch runs only when
      // the surviving region has no row for this party.
      const { _id: oldId, ...rest } = org;
      const newId = statePartyOrgIdFor(toRegionId, String(org.partyId));
      if (String(oldId) === newId) {
        partyOrgOps.push({
          updateOne: { filter: { _id: oldId }, update: { $set: { updatedAt: now } } },
        });
      } else {
        partyOrgOps.push(
          {
            insertOne: {
              document: {
                ...rest,
                _id: newId,
                stateId: toRegionId,
                updatedAt: now,
              },
            },
          },
          { deleteOne: { filter: { _id: oldId } } }
        );
      }
    }
    documentsMoved++;
  }
  if (partyOrgOps.length > 0) {
    await partyOrgs.bulkWrite(partyOrgOps);
  }
  for (const coll of REGION_PARTY_COLLECTIONS) {
    if (coll === "statePartyOrg") continue;
    const res = await db
      .collection(coll)
      .updateMany({ stateId: fromRegionId }, { $set: { stateId: toRegionId, updatedAt: now } });
    documentsMoved += res?.modifiedCount ?? 0;
  }

  // NPPs are NOT in the table above -- `evacuateRegionPolitics` owns them on the
  // transfer path -- so they need re-homing explicitly. Left alone they would be
  // homed in a region this function is about to delete.
  const nppMoved = await nppsCollection<Document>(db).updateMany(
    { homeState: fromRegionId },
    { $set: { homeState: toRegionId, updatedAt: now } }
  );
  documentsMoved += nppMoved?.modifiedCount ?? 0;

  // `currentOffice.state` is a nested denormalisation, not a region key, so
  // the scoped table above does not reach it. Without this fix, a holder seated
  // in the absorbed half would name a region that is about to be deleted.
  //
  // BOTH collections, because most of these seats are NPP-held.
  for (const coll of ["characters", "npps"] as const) {
    const res = await db
      .collection(coll)
      .updateMany(
        { "currentOffice.state": fromRegionId },
        { $set: { "currentOffice.state": toRegionId, updatedAt: now } }
      );
    documentsMoved += res?.modifiedCount ?? 0;
  }

  // A corporation headquartered in the absorbed region moves with it, the same
  // way one follows a region across a border.
  const corpsMoved = await corporationsCollection(db).updateMany(
    { headquartersState: fromRegionId },
    { $set: { headquartersState: toRegionId, updatedAt: now } }
  );
  documentsMoved += corpsMoved?.modifiedCount ?? 0;

  // Officeholders are NOT in the table above, deliberately: moving them needs the
  // seat arithmetic below, not a field rename. Both delegations are re-pointed at
  // the surviving region and then re-apportioned TOGETHER onto its chamber -- the
  // fused region has one chamber, so two delegations arriving with their own seat
  // counts would otherwise sum past its size.
  await electedOfficialsCollection<Document>(db).updateMany(
    { countryId: source.countryId, state: fromRegionId },
    { $set: { state: toRegionId, updatedAt: now } }
  );
  documentsMoved += await rescaleRegionDelegations(db, {
    regionId: toRegionId,
    countryId: String(source.countryId),
    now,
  });

  // FORCE THE SURVIVOR'S TAX BASE TO BE RE-DERIVED.
  //
  // `stateBudgets.taxBases` is STORED, and `computeStateRevenue` only falls back
  // to deriving it from the region's GDP and macro metrics when the field is
  // absent. The target has its own, so without this it would keep taxing the
  // half of the city it started with while holding the population, the sectors
  // and the seats of both. Unsetting it hands the next revenue pass the merged
  // region, which is the figure it should have been reading all along.
  await stateBudgetsCollection<Record<string, unknown>>(db).updateOne(
    { _id: toRegionId } as Record<string, unknown>,
    {
      $unset: { taxBases: "" },
      $set: { updatedAt: now },
    }
  );

  // FORCE THE SURVIVOR'S DERIVED-AGAINST-THE-OLD-SHAPE FIELDS TO BE RE-DERIVED,
  // for exactly the reason the tax base above is.
  //
  // The source's own `idIsState` documents were DELETED by the loop, so the
  // survivor keeps its own board -- measured before it absorbed the source's
  // regional law book. Those laws did move: `statePolicies` is re-pointed by
  // `stateId`, so the survivor's supplement grows while its residual still
  // reflects the half it started with, and the absorbed laws get counted twice
  // (once in the larger supplement, once inside the stale residual). East
  // Berlin's programmes fusing into Berlin is the live instance.
  //
  // The FIELDS come from the shared scope table rather than a list here, so a
  // collection that declares something as derived-against-its-country is
  // recalibrated on a region fuse and on a border move alike.
  for (const scope of REGION_SCOPED_COLLECTIONS) {
    if (!scope.unsetOnRescope?.length) continue;
    // Addressed by `_id`, so this only holds for the one-doc-per-region shape.
    // A `stateIdField` scope would have MANY rows per region and needs a
    // different filter; skipping is the safe half of that, and leaving the
    // recalibration undone is visible, where updating the wrong row would not be.
    if (scope.key !== "idIsState") continue;
    await db
      .collection<Record<string, unknown>>(scope.collection)
      .updateOne({ _id: toRegionId } as Record<string, unknown>, {
        $unset: Object.fromEntries(scope.unsetOnRescope.map((field) => [field, ""])),
        $set: { updatedAt: now },
      });
  }

  // DELETE THE REGION, do not merely flag it.
  //
  // ⚠️ This is the opposite of what `mergeCountry` does to a country shell, and
  // the difference is not stylistic. A retired COUNTRY works because
  // `dissolvedTurn` is filtered at both enumeration chokepoints —
  // `registeredBase` and `getRegisteredCountryIds` — so one flag removes it
  // everywhere at once. A region has no such mechanism: nothing in the codebase
  // filters `states` on `dissolvedTurn`, and the field is not even on the `State`
  // type. A "retired" region is therefore just a live region with a flag nobody
  // reads, and it would keep being counted: `getLiveLowerChamberSeats` sums
  // `houseDistricts` across `{countryId}`, so East Berlin's seats would be
  // counted once inside Berlin and again on their own, and `ensureDEElections`
  // would go on spawning races for a Land that no longer exists.
  //
  // Everything the region owned has been re-pointed at the survivor above, so
  // there is nothing left for the document to hold.
  await statesCollection(db).deleteOne({ _id: fromRegionId });

  // The map changed, so the country's history should say so — the region is gone
  // from `states` and this entry is the only record that it ever existed.
  await recordCountryEvent(db, {
    countryId: source.countryId as CountryId,
    turn: currentTurn,
    eventType: "region_transferred",
    title: `${fromRegionId} was merged into ${toRegionId}.`,
    details: { fromRegionId, toRegionId, regionMerge: true },
  }).catch((err) => console.error(`${fromRegionId} merge history failed:`, err));

  return { ok: true, retired: true, documentsMoved };
}

type RegionFinancialDoc = Record<string, unknown> & { _id: string };
async function mergeRegionBudgetStocks(
  budgets: Collection<RegionFinancialDoc>,
  fromId: string,
  toId: string,
  now: Date
): Promise<void> {
  const fromBudget = await budgets.findOne({ _id: fromId });
  if (!fromBudget) return;
  const toBudget = await budgets.findOne({ _id: toId });
  if (toBudget)
    await budgets.updateOne(
      { _id: toId },
      { $set: { ...mergeRegionFiscalStocks(fromBudget, toBudget, fromId), updatedAt: now } }
    );
  else {
    const { _id, ...body } = fromBudget;
    await budgets.insertOne({ ...body, _id: toId, updatedAt: now });
  }
}

export { mergeRegionAtomic as mergeRegion };
