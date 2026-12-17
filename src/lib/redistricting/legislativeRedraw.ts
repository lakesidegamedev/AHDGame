import type { Db, ObjectId } from "mongodb";
import { conflict } from "@/lib/api/errors";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { redistrictLedgerCollection } from "@/lib/db/repositories/redistrictLedger";
import type { CongressionalDistrict, DistrictSquares } from "@/lib/db/types/congressionalDistrict";
import type { RedistrictLedgerEntry } from "@/lib/db/types/redistrictLedger";
import type { RedistrictVoteOutcome, StateBill } from "@/lib/db/types/stateBill";
import { getGameState } from "@/lib/gameState";
import { effectiveRedistrictCaps } from "./autoMap";
import { computeRedistrictCaps } from "./caps";
import { validateRedistrictMap } from "./legality";

type MapScope = Pick<CongressionalDistrict, "countryId" | "stateId">;
type MapRow = Pick<
  CongressionalDistrict,
  "_id" | "index" | "squares" | "lastRedrawnCensus" | "updatedAt" | "pendingRedistrictBillId"
>;
type Redraw = Pick<
  RedistrictLedgerEntry,
  "censusYear" | "actorCharacterId" | "actorParty" | "after" | "lawSnapshot" | "createdAt"
>;

export function readDistrictMap(db: Db, scope: MapScope): Promise<MapRow[]> {
  return congressionalDistrictsCollection(db)
    .find(scope, {
      projection: {
        index: 1,
        squares: 1,
        lastRedrawnCensus: 1,
        updatedAt: 1,
        pendingRedistrictBillId: 1,
      },
    })
    .sort({ index: 1 })
    .toArray();
}

export async function districtMapLimits(db: Db, scope: MapScope, rows: MapRow[]) {
  const budget = { left: 0, right: 0, grey: 0 };
  for (const { squares } of rows) {
    budget.left += squares.left;
    budget.right += squares.right;
    budget.grey += squares.grey;
  }
  const caps = effectiveRedistrictCaps(
    budget,
    await computeRedistrictCaps(db, scope.countryId, scope.stateId, rows.length || 1)
  );
  return { budget, caps };
}

/** Called under the same transaction as the bill outcome or staff override. */
export async function applyDistrictRedraw(
  db: Db,
  scope: MapScope,
  rows: MapRow[],
  id: ObjectId,
  redraw: Redraw
) {
  const updated = await congressionalDistrictsCollection(db).bulkWrite(
    rows.map((row, i) => {
      const squares = redraw.after[i];
      return {
        updateOne: {
          filter: {
            ...scope,
            _id: row._id,
            index: row.index,
            "squares.left": row.squares.left,
            "squares.right": row.squares.right,
            "squares.grey": row.squares.grey,
            lastRedrawnCensus: row.lastRedrawnCensus ?? null,
            updatedAt: row.updatedAt ?? { $exists: false },
          },
          update: {
            $set: {
              squares,
              netLean: squares.right - squares.left,
              greyShare: squares.grey / 16,
              source: "redraw" as const,
              lastRedrawnCensus: redraw.censusYear,
              updatedAt: redraw.createdAt,
            },
            $unset: { pendingRedistrictBillId: "" },
          },
        },
      };
    }),
    { ordered: true }
  );
  if (updated.matchedCount !== rows.length) throw conflict("The district map changed.");
  await redistrictLedgerCollection(db).insertOne({
    ...scope,
    ...redraw,
    _id: id,
    before: rows.map((row) => row.squares),
  });
}

const sameSquares = (a: DistrictSquares, b: DistrictSquares) =>
  a.left === b.left && a.right === b.right && a.grey === b.grey;

export async function resolveLegislativeRedraw(
  db: Db,
  bill: StateBill,
  approved: boolean,
  now: Date
): Promise<RedistrictVoteOutcome> {
  const proposal = bill.redistricting;
  if (!proposal || !bill.sponsorId || bill.countryId !== COUNTRY_CONFIGS.US.id)
    return "map_changed";
  const scope = { countryId: bill.countryId, stateId: bill.stateId } as const;
  const release = async (outcome: "rejected" | "map_changed" | "map_illegal") => {
    await congressionalDistrictsCollection(db).updateOne(
      { ...scope, _id: proposal.firstDistrictId, pendingRedistrictBillId: bill._id },
      { $unset: { pendingRedistrictBillId: "" } }
    );
    return outcome;
  };
  if (!approved) return release("rejected");

  const [game, rows] = await Promise.all([getGameState(db), readDistrictMap(db, scope)]);
  if (
    game?.lastCensusYear !== proposal.censusYear ||
    rows.length !== proposal.before.length ||
    rows.length !== proposal.proposed.length ||
    rows[0]?._id !== proposal.firstDistrictId ||
    !rows[0].pendingRedistrictBillId?.equals(bill._id) ||
    rows.some(
      (row, i) =>
        row.lastRedrawnCensus === proposal.censusYear ||
        !sameSquares(row.squares, proposal.before[i])
    )
  ) {
    return release("map_changed");
  }

  const { budget, caps } = await districtMapLimits(db, scope, rows);
  if (!validateRedistrictMap(proposal.proposed, budget, caps).legal) return release("map_illegal");

  await applyDistrictRedraw(db, scope, rows, bill._id, {
    censusYear: proposal.censusYear,
    actorCharacterId: bill.sponsorId,
    actorParty: bill.sponsorParty ?? "",
    after: proposal.proposed,
    lawSnapshot: caps,
    createdAt: now,
  });
  return "enacted";
}
