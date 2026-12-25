import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { buildNationalBillCountryScopeFilter } from "@/lib/legislature/nationalBillScope";
import { getBankId } from "@/lib/centralBank/helpers";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { isColdWarPrincipal, type OverviewCounts } from "@/lib/country/overviewCounts";
import { getColdWarDials } from "@/lib/coldwar/dials";
import { commandEconomyOffices } from "@/lib/constants/commandEconomyOffices";
import { DUAL_TRACK_CEILING } from "@/lib/constants/commandEconomyTables";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { billsCollection } from "@/lib/db/repositories/bills";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { referendumsCollection } from "@/lib/db/repositories/referendums";

export type { OverviewCounts } from "@/lib/country/overviewCounts";

/**
 * Bill statuses that are final — anything else is still before the
 * legislature (proposed/active/passed_origin/active_other/enrolled/
 * cabinet_review/override flows all count as in-flight).
 */
const FINAL_BILL_STATUSES = [
  "signed",
  "enacted",
  "failed",
  "override_failed",
  "withdrawn",
  "vetoed",
];

/** Each figure degrades to null independently — a failed count never 500s the route. */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

async function countPoliticians(db: Db, countryId: CountryId): Promise<number> {
  // Mirrors fetchPoliticians: players excluding banned users, plus active NPPs —
  // keeps the directory figure equal to the Politicians page count.
  const [playerRows, nppCount] = await Promise.all([
    charactersCollection(db)
      .aggregate<{ count: number }>([
        { $match: { countryId } },
        {
          $lookup: {
            from: "users",
            // Typed equality join (userId and users._id are both ObjectIds) so
            // the _id index is used. The previous $expr compared $toString(_id)
            // to the raw ObjectId, which never matched and skipped the index.
            localField: "userId",
            foreignField: "_id",
            pipeline: [{ $project: { isBanned: 1 } }],
            as: "_user",
          },
        },
        { $addFields: { _userDoc: { $arrayElemAt: ["$_user", 0] } } },
        { $match: { $or: [{ "_userDoc.isBanned": { $ne: true } }, { _userDoc: null }] } },
        { $count: "count" },
      ])
      .toArray(),
    nppsCollection<Document>(db).countDocuments({ retiredAt: null, countryId }),
  ]);
  return (playerRows[0]?.count ?? 0) + nppCount;
}

/**
 * True when the country runs a flag-on planned economy right now, so the
 * Explore directory should surface the Command Economy dashboard link. Only
 * multi-SOE command countries do any work here; everyone else short-circuits.
 */
const OVERVIEW_COUNTS_TTL_MS = 30_000;
const overviewCountsCache = new Map<string, { expiresAt: number; data: OverviewCounts }>();
const overviewCountsInflight = new Map<string, Promise<OverviewCounts>>();

/** Test / admin seam: drop cached overview counts. */
export function invalidateOverviewCountsCache(): void {
  overviewCountsCache.clear();
  overviewCountsInflight.clear();
}

async function resolveCommandEconomyActive(
  db: Db,
  countryId: CountryId,
  sharedBudget: { economicFactors?: { marketizationLevel?: number } } | null | undefined
): Promise<boolean> {
  if (!commandEconomyOffices(countryId)) return false;
  const [config, state] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1 } }
    ),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
  ]);
  const enabled = config?.commandEconomyEnabled === true;
  if (!enabled) return false;
  const currentYear = state?.currentYear ?? null;
  const persisted = sharedBudget?.economicFactors?.marketizationLevel;
  const level =
    typeof persisted === "number" && Number.isFinite(persisted)
      ? persisted
      : scheduledMarketizationLevel(countryId, currentYear);
  return level < DUAL_TRACK_CEILING;
}

/**
 * National GDP (millions) and the budget balance as a share of GDP, on the same
 * bases the Budget and Economy pages use so the country directory cannot report
 * a third set of figures:
 *
 *   - the GDP LEVEL is the live sum of regional `state.gdp` (the A1 SSOT), not
 *     `budget.gdp`, which is only refreshed at fiscal close;
 *   - the balance is DERIVED from revenue and spending, not read from the
 *     `surplus` cache, which drifts intra-year;
 *   - the RATIO divides by `gdpSmoothed`, matching the stored `debtToGdpRatio`.
 *
 * Both stay null when the budget document is missing rather than falling to
 * zero, so the directory shows a chevron instead of asserting a balanced budget
 * for a country whose budget has not been created yet.
 */
async function resolveFiscalFigures(
  db: Db,
  countryId: CountryId,
  budget: {
    gdp?: number;
    gdpSmoothed?: number;
    revenue?: { total: number };
    spending?: { total: number };
  } | null
): Promise<{ gdpMillions: number | null; budgetBalancePctGdp: number | null }> {
  if (!budget) return { gdpMillions: null, budgetBalancePctGdp: null };

  const gdpAgg = await statesCollection(db)
    .aggregate<{ _id: null; gdpMillions: number }>([
      { $match: { countryId } },
      { $group: { _id: null, gdpMillions: { $sum: "$gdp" } } },
    ])
    .toArray();

  const summedMillions = gdpAgg[0]?.gdpMillions;
  const liveMillions =
    typeof summedMillions === "number" && Number.isFinite(summedMillions) && summedMillions > 0
      ? summedMillions
      : null;
  // Fall back to the budget snapshot only when the country has no regional GDP
  // to sum (pre-reconciliation worlds), mirroring fiscalYear.ts.
  const gdpMillions =
    liveMillions ??
    (typeof budget.gdp === "number" && Number.isFinite(budget.gdp) && budget.gdp > 0
      ? budget.gdp / 1_000_000
      : null);

  const ratioGdp = resolveRatioGdp(budget);
  const balance = federalSurplus(budget);

  return {
    gdpMillions,
    budgetBalancePctGdp: ratioGdp > 0 ? (balance / ratioGdp) * 100 : null,
  };
}

/** Cold War readiness for a principal, or null. */
async function resolveColdWarDefcon(db: Db, countryId: CountryId): Promise<number | null> {
  if (!isColdWarPrincipal(countryId)) return null;
  return (await getColdWarDials(db)).defcon;
}

async function assembleOverviewCounts(db: Db, countryId: CountryId): Promise<OverviewCounts> {
  // Fetch the national budget once and share it across command-economy and fiscal checks.
  const budgetPromise = orNull(
    federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(countryId) } as { _id: "federal" },
      {
        projection: {
          gdp: 1,
          gdpSmoothed: 1,
          "revenue.total": 1,
          "spending.total": 1,
          "economicFactors.marketizationLevel": 1,
        },
      }
    )
  );
  const [
    parties,
    politicians,
    activeElections,
    upcomingElections,
    bills,
    regions,
    primeRate,
    commandEconomy,
    unions,
    activeReferendums,
    totalReferendums,
    fiscal,
    coldWarDefcon,
    navairFormations,
  ] = await Promise.all([
    orNull(
      politicalPartiesCollection<Document>(db).countDocuments({
        countryId,
        isDefunct: { $ne: true },
      })
    ),
    orNull(countPoliticians(db, countryId)),
    orNull(electionsCollection<Document>(db).countDocuments({ countryId, status: "active" })),
    orNull(electionsCollection<Document>(db).countDocuments({ countryId, status: "upcoming" })),
    orNull(
      billsCollection<Document>(db).countDocuments({
        ...buildNationalBillCountryScopeFilter(countryId),
        status: { $nin: FINAL_BILL_STATUSES },
      })
    ),
    orNull(statesCollection<Document>(db).countDocuments({ countryId })),
    orNull(
      centralBanksCollection(db)
        .findOne({ _id: getBankId(countryId) }, { projection: { primeRate: 1 } })
        .then((bank) => bank?.primeRate ?? null)
    ),
    orNull(budgetPromise.then((b) => resolveCommandEconomyActive(db, countryId, b))).then(
      (v) => v ?? false
    ),
    orNull(unionsCollection<Document>(db).countDocuments({ countryId })),
    orNull(
      referendumsCollection<Document>(db).countDocuments({ countryId, status: "campaigning" })
    ),
    orNull(referendumsCollection<Document>(db).countDocuments({ countryId })),
    orNull(budgetPromise.then((b) => resolveFiscalFigures(db, countryId, b as never))),
    orNull(resolveColdWarDefcon(db, countryId)),
    // Hulls and wings this nation owns. Gates the command link: no fleet, no row.
    orNull(
      militaryUnitsCollection<Document>(db).countDocuments({
        countryId,
        domain: { $in: ["naval", "air"] },
      })
    ),
  ]);
  return {
    parties,
    politicians,
    activeElections,
    upcomingElections,
    bills,
    regions,
    primeRate,
    commandEconomy,
    unions,
    activeReferendums,
    totalReferendums,
    gdpMillions: fiscal?.gdpMillions ?? null,
    budgetBalancePctGdp: fiscal?.budgetBalancePctGdp ?? null,
    coldWarDefcon,
    navairFormations,
  };
}

// GET /api/country/[code]/overview-counts - Batched live figures for the
// country lander's Explore directory. Every field is nullable; the UI
// degrades a row to a plain chevron when its figure is missing.
// Auth: public
// Errors: 400
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const db = await getDb();
    let counts: OverviewCounts;
    if (typeof db.databaseName !== "string" || db.databaseName.length === 0) {
      counts = await assembleOverviewCounts(db, countryId);
    } else {
      const cacheKey = `${db.databaseName}:${countryId}`;
      const now = Date.now();
      const cached = overviewCountsCache.get(cacheKey);
      if (cached && now < cached.expiresAt) {
        counts = cached.data;
      } else {
        let inflight = overviewCountsInflight.get(cacheKey);
        if (!inflight) {
          inflight = assembleOverviewCounts(db, countryId)
            .then((data) => {
              overviewCountsCache.set(cacheKey, {
                expiresAt: Date.now() + OVERVIEW_COUNTS_TTL_MS,
                data,
              });
              return data;
            })
            .finally(() => {
              overviewCountsInflight.delete(cacheKey);
            });
          overviewCountsInflight.set(cacheKey, inflight);
        }
        counts = await inflight;
      }
    }
    return NextResponse.json(counts, {
      headers: { "Cache-Control": "no-store, max-age=0, no-transform" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
