import { withTurnValueSettlement } from "./withTurnValueSettlement";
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

/**
 * Per-turn intelligence upkeep: settle appropriation, step funded networks,
 * refresh NPP counter-intelligence posture.
 *
 * Money lives here because this pass already loads every network and agency,
 * and funding status decides whether a network advances. A separate phase
 * would need the same reads and stay adjacent to this one.
 *
 * Deliberately NOT here: coverage decay (derived on read from
 * `lastCollectedTurn`; writing every row each turn is wasteful) and player
 * operations (resolve on request, not on the tick).
 *
 * NPP posture is refreshed regardless of the NPP OPERATIONS switch: the
 * switch decides whether an NPP country ACTS, never whether it RESISTS.
 * Otherwise most of the world would defend at a constant default forever.
 */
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
  const networks = await networksCollection.find({}).toArray();
  const { agencies, access, tension } = preloaded;

  // ── Money first ───────────────────────────────────────────────────────────
  //
  // Whether a network was paid for is exactly what decides whether it advances, so
  // the settlement has to happen before the stepping below, in the same pass.
  // Every country with a LINE, plus every country that owns a network.
  //
  // Not just network owners: a service that has just been funded owns nothing yet, and
  // gating accrual on owning a network would deadlock it — no network means no money,
  // and no money means it can never run the operation that would build one. Not just
  // countries with a line either: a service whose line has since lapsed to zero still
  // owns networks, and their upkeep must still be charged against what it has left.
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
    .filter((budget) => !budget.intelligenceAppropriation)
    .map((budget) => ({
      updateOne: {
        filter: { countryId: budget.countryId, intelligenceAppropriation: { $exists: false } },
        update: { $set: { intelligenceAppropriation: { balance: 0, accruedThroughTurn: 0 } } },
      },
    }));
  if (seedOps.length > 0) {
    await (await getFederalBudgetCollection(db)).bulkWrite(seedOps, { ordered: false });
  }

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
  if (budgetOps.length) {
    const settled = await (
      await getFederalBudgetCollection(db)
    ).bulkWrite(budgetOps, { ordered: false });
    if (settled.matchedCount !== budgetOps.length)
      throw new Error("Intelligence appropriation changed during settlement");
    countriesAccrued = settled.modifiedCount;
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
  // opens an NPP country's console — so walking existing rows would refresh the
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
  turn: number
): Promise<IntelligenceTurnResult> {
  const [access, tension, agenciesCollection] = await Promise.all([
    getAllCountryAccess(db),
    getColdWarTension(db),
    getIntelligenceAgenciesCollection(db),
  ]);
  const agencies = await agenciesCollection.find({}).toArray();
  const preloaded = { access, tension, agencies };
  // bounded-cas-retry(maxAttempts=3): A concurrent console GET may create the same unique agency row.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await withTurnValueSettlement(db, "intelligence-upkeep", turn, (db) =>
        processIntelligenceTurnInTransaction(db, turn, preloaded)
      );
    } catch (error) {
      if (!isDuplicateKeyError(error) || attempt === 2) throw error;
    }
  }
  throw new Error("Intelligence settlement could not be retried");
}
