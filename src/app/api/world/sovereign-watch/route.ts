// GET /api/world/sovereign-watch — Per-country sovereign-debt early-warning dashboard.
// Auth: requireAuth.
//
// Returns each configured country's current crisis state, demand ratio, DSA
// score, failed-auction streak, and turns-since-last-default. Powers the
// "Sovereign Debt Watch" panel on /world/crises.

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { loadCountrySovereignSnapshot } from "@/lib/sovereignDefault/snapshotLoader";
import { computeMarketDemand } from "@/lib/sovereignDefault/marketDemand";
import { computeDsa, type DsaResult } from "@/lib/sovereignDefault/debtSustainability";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { GameState } from "@/lib/db/types/gameState";
import { loadNationalGdpGrowth } from "@/lib/country/nationalGdpGrowth";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

interface SovereignWatchRow {
  countryCode: CountryId;
  countryName: string;
  crisisState: string;
  demandRatio: number | null;
  dsa: DsaResult | null;
  failedAuctionConsecutiveCount: number;
  turnsSinceLastDefault: number | null;
}

const SOVEREIGN_WATCH_TTL_MS = 60_000;
const sovereignWatchCache = new Map<
  string,
  { expiresAt: number; payload: { currentTurn: number; rows: SovereignWatchRow[] } }
>();
const sovereignWatchInflight = new Map<
  string,
  Promise<{ currentTurn: number; rows: SovereignWatchRow[] }>
>();

/** Test / admin seam: drop cached sovereign watch responses. */
export function invalidateSovereignWatchCache(): void {
  sovereignWatchCache.clear();
  sovereignWatchInflight.clear();
}

async function loadSovereignWatch(
  db: Awaited<ReturnType<typeof getDb>>
): Promise<{ currentTurn: number; rows: SovereignWatchRow[] }> {
  const [currentTurn, gameStateForGrowth] = await Promise.all([
    getCurrentTurn(db),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
  ]);
  const codes: CountryId[] = COUNTRY_ORDER;

  const rows = await Promise.all(
    codes.map(async (code): Promise<SovereignWatchRow> => {
      const cfg = COUNTRY_CONFIGS[code];
      const [snapshot, budget, liveGdpGrowth] = await Promise.all([
        loadCountrySovereignSnapshot(db, code, currentTurn),
        federalBudgetCollection(db).findOne({ _id: getNationalBudgetId(code) }),
        loadNationalGdpGrowth(db, code, gameStateForGrowth?.currentYear),
      ]);
      if (!snapshot || !budget) {
        return {
          countryCode: code,
          countryName: cfg.name,
          crisisState: budget?.sovereignCrisisState ?? "normal",
          demandRatio: null,
          dsa: null,
          failedAuctionConsecutiveCount: budget?.failedAuctionConsecutiveCount ?? 0,
          turnsSinceLastDefault:
            typeof budget?.lastDefaultTurn === "number"
              ? currentTurn - budget.lastDefaultTurn
              : null,
        };
      }

      const demand = computeMarketDemand(snapshot);
      const dsa = computeDsa({
        debtToGdp: snapshot.debtToGdp,
        primarySurplusToGdp:
          resolveRatioGdp(budget) > 0 ? federalSurplus(budget) / resolveRatioGdp(budget) : 0,
        fxDepreciation10t: snapshot.fxDepreciationRate10t ?? 0,
        annualGdpGrowth: (liveGdpGrowth ?? budget.economicFactors?.gdpGrowth ?? 0) / 100,
      });

      return {
        countryCode: code,
        countryName: cfg.name,
        crisisState: budget.sovereignCrisisState ?? "normal",
        demandRatio: demand.demandRatio,
        dsa,
        failedAuctionConsecutiveCount: budget.failedAuctionConsecutiveCount ?? 0,
        turnsSinceLastDefault:
          typeof budget.lastDefaultTurn === "number" ? currentTurn - budget.lastDefaultTurn : null,
      };
    })
  );

  return { currentTurn, rows };
}

export async function GET() {
  const auth = await requireAuth();
  if (!auth.ok) return auth.response;

  const db = await getDb();
  if (typeof db.databaseName !== "string" || db.databaseName.length === 0) {
    return NextResponse.json(await loadSovereignWatch(db));
  }
  const key = db.databaseName;
  const now = Date.now();
  const cached = sovereignWatchCache.get(key);
  if (cached && now < cached.expiresAt) {
    return NextResponse.json(cached.payload);
  }
  let inflight = sovereignWatchInflight.get(key);
  if (!inflight) {
    inflight = loadSovereignWatch(db)
      .then((payload) => {
        sovereignWatchCache.set(key, { expiresAt: Date.now() + SOVEREIGN_WATCH_TTL_MS, payload });
        return payload;
      })
      .finally(() => {
        sovereignWatchInflight.delete(key);
      });
    sovereignWatchInflight.set(key, inflight);
  }

  return NextResponse.json(await inflight);
}
