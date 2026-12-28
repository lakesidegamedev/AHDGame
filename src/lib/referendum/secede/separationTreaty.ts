import { ObjectId, type Db, type Document } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { BLOC_DESIGNATED_ORG_IDS } from "@/lib/constants/orgCategory";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { referendumsCollection } from "@/lib/db/repositories/referendums";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import type { ExitTerms } from "@/lib/referendum/rules/exitNegotiation";
import { sovereigntyRegionIn } from "@/lib/referendum/rules/sovereigntyRegions";

/**
 * The terms that outlive independence day. A customs union means one tariff wall,
 * so the new country starts with its parent's tariffs. A joint command keeps it
 * inside its parent's military alliance.
 */
export async function applySeparationTreaty(
  db: Db,
  args: {
    fromCountryId: CountryId;
    toCountryId: CountryId;
    currentTurn: number;
    terms?: ExitTerms;
  }
): Promise<void> {
  const { fromCountryId, toCountryId, currentTurn, terms } = args;
  const now = new Date();
  if (terms?.tradeRegime === "customs_union") {
    const tariffs = await tariffsCollection(db)
      .find({ countryId: fromCountryId, rate: { $gt: 0 } })
      .toArray();
    const shared = tariffs.filter((tariff) => tariff.targetOriginCountryId !== toCountryId);
    if (shared.length > 0) {
      await tariffsCollection(db).insertMany(
        shared.map((tariff) => ({
          ...tariff,
          _id: new ObjectId(),
          countryId: toCountryId,
          createdAt: now,
          updatedAt: now,
        }))
      );
    }
  }
  if (terms?.militaryBaseLease === "joint_command") {
    const alliances = await organizationMembershipsCollection<Document>(db)
      .find({ countryId: fromCountryId, organizationId: { $in: [...BLOC_DESIGNATED_ORG_IDS] } })
      .toArray();
    if (alliances.length > 0) {
      await organizationMembershipsCollection<Document>(db).bulkWrite(
        alliances.map(({ organizationId }) => ({
          updateOne: {
            filter: { organizationId, countryId: toCountryId },
            update: {
              $setOnInsert: {
                _id: new ObjectId(),
                organizationId,
                countryId: toCountryId,
                status: "active",
                joinedAt: now,
                joinedTurn: currentTurn,
              },
            },
            upsert: true,
          },
        }))
      );
    }
  }
}

/**
 * Country pairs that trade without tariffs under their exit terms: for good under
 * a free trade deal or customs union, and through the transition under any deal.
 */
export async function loadSeparationTradePairs(
  db: Db,
  loadTurn: () => Promise<number>
): Promise<[CountryId, CountryId][]> {
  const settled = await referendumsCollection(db)
    .find(
      { kind: "independence", status: "completed", "exitNegotiation.status": "agreed" },
      { projection: { countryId: 1, regionId: 1, exitNegotiation: 1 } }
    )
    .toArray();
  if (settled.length === 0) return [];
  const turn = await loadTurn();
  return settled.flatMap(({ countryId, regionId, exitNegotiation }) => {
    const successor = sovereigntyRegionIn(countryId, regionId)?.successorCountryId;
    const effectiveTurn = exitNegotiation?.effectiveTurn;
    if (!successor || !exitNegotiation || effectiveTurn == null) return [];
    const { tradeRegime, transitionTurns } = exitNegotiation.terms;
    return tradeRegime !== "standard_border" || turn < effectiveTurn + transitionTurns
      ? [[countryId, successor] as [CountryId, CountryId]]
      : [];
  });
}
