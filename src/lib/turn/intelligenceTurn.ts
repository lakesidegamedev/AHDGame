import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { withSessionDb } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isDuplicateKeyError } from "@/lib/api/errors";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { getColdWarTension } from "@/lib/coldwar/tension";
import { getAllCountryAccess } from "@/lib/countryAccess";
import {
  getIntelligenceAgenciesCollection,
  getIntelligenceNetworksCollection,
} from "@/lib/db/collections/intelligence";
import type { CountryId } from "@/lib/constants/countries";
import type { IntelligenceAgency, IntelligenceNetwork } from "@/lib/db/types/intelligence";
import type { FederalBudget } from "@/lib/db/types/federalBudget";
import { OP_SLOTS_PER_TURN, TRADECRAFT_DEFAULT } from "@/lib/intelligence/config";
import {
  intelligenceAccrualPerTurn,
  resolveIntelligenceLineFrom,
} from "@/lib/intelligence/appropriationLine";
import { networkUpkeep } from "@/lib/intelligence/cost";
import { deriveCounterIntel } from "@/lib/intelligence/counterIntel";
import { stepNetwork } from "@/lib/intelligence/network";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";

export interface IntelligenceTurnResult {
  networksStepped: number;
  posturesRefreshed: number;
  /** Countries whose appropriation was settled this turn (accrual minus upkeep). */
  countriesAccrued: number;
  /** Networks the appropriation could not pay for, which made no progress. */
  networksStalled: number;
}

/** Settle appropriation and step funded networks before refreshing counter-intelligence. */
async function processIntelligenceTurnInTransaction(
  db: Db,
  turn: number,
  preloaded: {
    agencies: IntelligenceAgency[];
    access: Awaited<ReturnType<typeof getAllCountryAccess>>;
    tension: Awaited<ReturnType<typeof getColdWarTension>>;
  }
): Promise<IntelligenceTurnResult> {
  const networksCollection = await getIntelligenceNetworksCollection(db);
  const agenciesCollection = await getIntelligenceAgenciesCollection(db);
  const networks = await networksCollection
    .find(
      {},
      {
        projection: {
          _id: 1,
          ownerCountryId: 1,
          targetCountryId: 1,
          level: 1,
          funding: 1,
          progress: 1,
          suspicion: 1,
          status: 1,
          cooledUntilTurn: 1,
          lastOpTurn: 1,
        },
      }
    )
    .toArray();
  const { agencies, access, tension } = preloaded;

  // Funded countries accrue even before building their first network.
  const networkOwners = new Set(networks.map((n) => String(n.ownerCountryId)));
  const budgetDocs = await (
    await getFederalBudgetCollection(db)
  )
    .find(
      {
        $or: [
          { "spending.byCategory.intelligence": { $gt: 0 } },
          { countryId: { $in: [...networkOwners] } },
        ],
      },
      {
        projection: {
          countryId: 1,
          gdp: 1,
          "spending.byCategory.intelligence": 1,
          intelligenceAppropriation: 1,
        },
      }
    )
    .toArray();
  const budgetByCountry = new Map(budgetDocs.map((b) => [b.countryId, b]));
  const owners = [...new Set([...budgetByCountry.keys(), ...networkOwners])];
  const seedOps: AnyBulkWriteOperation<FederalBudget>[] = budgetDocs
    .filter((budget) => budget.intelligenceAppropriation === undefined)
    .map((budget) => ({
      updateOne: {
        filter: { countryId: budget.countryId, intelligenceAppropriation: { $exists: false } },
        update: { $set: { intelligenceAppropriation: { balance: 0, accruedThroughTurn: 0 } } },
      },
    }));

  const fundedNetworkIds = new Set<string>();
  let countriesAccrued = 0;
  let networksStalled = 0;
  const budgetOps: AnyBulkWriteOperation<FederalBudget>[] = [];

  for (const owner of owners) {
    const budget = budgetByCountry.get(owner) ?? null;
    const gdp = budget?.gdp ?? 0;
    const accrual = intelligenceAccrualPerTurn(resolveIntelligenceLineFrom(budget));

    const pot = budget?.intelligenceAppropriation ?? { balance: 0, accruedThroughTurn: 0 };
    // Cheap pre-check; the authoritative guard is the `$lt: turn` filter on the write.
    if (pot.accruedThroughTurn >= turn) continue;

    // Descending level, then target id: a director protects the assets they have
    // already built, and the tie-break keeps the order deterministic across passes.
    const mine = networks
      .filter((n) => String(n.ownerCountryId) === owner)
      .sort(
        (a, b) =>
          b.level - a.level || String(a.targetCountryId).localeCompare(String(b.targetCountryId))
      );

    let available = pot.balance + accrual;
    let upkeepPaid = 0;
    for (const net of mine) {
      const due = networkUpkeep(net.funding, gdp);
      if (due <= 0) {
        // `none` costs nothing and earns nothing. Counting it funded keeps the flag
        // meaning "the turn paid whatever this network asked for".
        fundedNetworkIds.add(String(net._id));
        continue;
      }
      if (available >= due) {
        available -= due;
        upkeepPaid += due;
        fundedNetworkIds.add(String(net._id));
      } else {
        networksStalled += 1;
      }
    }

    // ONE guarded write for accrual and upkeep together. Splitting them would leave
    // the upkeep leg unguarded, and a replayed turn would charge it twice.
    if (!budget) continue;
    budgetOps.push({
      updateOne: {
        filter: {
          countryId: owner as CountryId,
          "intelligenceAppropriation.accruedThroughTurn": { $lt: turn },
        },
        update: {
          $inc: { "intelligenceAppropriation.balance": Math.round(accrual - upkeepPaid) },
          $set: { "intelligenceAppropriation.accruedThroughTurn": turn },
        },
      },
    });
  }
  if (seedOps.length || budgetOps.length) {
    // The guarded accrual for an uninitialized budget must see its seed.
    const settled = await (
      await getFederalBudgetCollection(db)
    ).bulkWrite([...seedOps, ...budgetOps], { ordered: true });
    if (budgetOps.length) {
      if (settled.matchedCount !== seedOps.length + budgetOps.length)
        throw new Error("Intelligence appropriation changed during settlement");
      countriesAccrued = settled.modifiedCount - seedOps.length;
    }
  }

  const networkOps: AnyBulkWriteOperation<IntelligenceNetwork>[] = [];
  for (const net of networks) {
    const stepped = stepNetwork(net, turn, fundedNetworkIds.has(String(net._id)));
    if (
      stepped.level === net.level &&
      stepped.progress === net.progress &&
      stepped.suspicion === net.suspicion &&
      stepped.status === net.status &&
      stepped.cooledUntilTurn === net.cooledUntilTurn
    )
      continue;
    networkOps.push({
      updateOne: {
        filter: { _id: net._id },
        update: {
          $set: {
            level: stepped.level,
            progress: stepped.progress,
            suspicion: stepped.suspicion,
            status: stepped.status,
            cooledUntilTurn: stepped.cooledUntilTurn,
            updatedAt: stepped.updatedAt,
          },
        },
      },
    });
  }

  const counterIntel = deriveCounterIntel({
    atWar: false,
    alignedShare: 0,
    tensionValue: tension.value,
    securityEstateCount: 0,
  });
  const byCountry = new Map(agencies.map((a) => [String(a.countryId), a]));

  // Iterate the COUNTRY LIST, not the existing agency rows.
  //
  // Agencies are created lazily when someone opens the console, and nobody ever
  // opens an NPP country's console - so walking existing rows would refresh the
  // posture of exactly the countries that already had a player and leave every
  // NPP country at zero forever. That would make "defence needs no order" inert
  // and every unplayed country a free target. Upsert instead, so the row exists
  // the first time anything needs to read it.
  const agencyOps: AnyBulkWriteOperation<IntelligenceAgency>[] = [];
  for (const [countryId, entry] of Object.entries(access)) {
    // `enabledForPlayers` and NOT `nppGoverned`, matching offensiveOptIns: a
    // predicate that also demands the autonomy ladder would leave most of the
    // world defending at a default in any world with autonomy switched off.
    if (entry.enabledForPlayers) continue;
    const existing = byCountry.get(countryId);
    if (existing && existing.counterIntel === counterIntel) continue;
    agencyOps.push({
      updateOne: {
        filter: { countryId: countryId as CountryId },
        update: {
          $set: { counterIntel, updatedAt: new Date() },
          $setOnInsert: {
            directorCharacterId: null,
            tradecraft: TRADECRAFT_DEFAULT,
            opSlots: { turn, remaining: OP_SLOTS_PER_TURN },
            foundedTurn: turn,
          },
        },
        upsert: true,
      },
    });
  }

  if (networkOps.length > 0) await networksCollection.bulkWrite(networkOps, { ordered: false });
  if (agencyOps.length > 0) await agenciesCollection.bulkWrite(agencyOps, { ordered: false });

  return {
    networksStepped: networks.length,
    posturesRefreshed: agencyOps.length,
    countriesAccrued,
    networksStalled,
  };
}

/** Money, funded progress and the phase proof commit together. */
export async function processIntelligenceTurn(
  db: Db,
  turn: number,
  expectedWorldId?: string
): Promise<IntelligenceTurnResult> {
  const [access, tension, agenciesCollection] = await Promise.all([
    getAllCountryAccess(db),
    getColdWarTension(db),
    getIntelligenceAgenciesCollection(db),
  ]);
  const agencies = await agenciesCollection.find({}).toArray();
  const preloaded = { access, tension, agencies };
  const settle = (settlementDb: Db) =>
    withTurnValueSettlement(settlementDb, "intelligence-upkeep", turn, (txDb) =>
      processIntelligenceTurnInTransaction(txDb, turn, preloaded)
    );
  const settleExpectedWorld = () =>
    withSessionDb(db, async (txDb) => {
      const world = await gameStateCollection(txDb).findOne(
        { _id: "current", worldEpochId: expectedWorldId },
        { projection: { _id: 1 } }
      );
      if (!world) throw new Error("World changed before intelligence upkeep");
      return settle(txDb);
    });
  // bounded-cas-retry(maxAttempts=3): A concurrent console GET may create the same unique agency row.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await (expectedWorldId === undefined ? settle(db) : settleExpectedWorld());
    } catch (error) {
      if (!isDuplicateKeyError(error) || attempt === 2) throw error;
    }
  }
  throw new Error("Intelligence settlement could not be retried");
}
