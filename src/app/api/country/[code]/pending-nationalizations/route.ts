// GET /api/country/[code]/pending-nationalizations
// Pending (notice-window) nationalizations for the country (spec §14): the
// public takings dashboard with countdown + cited/curable conditions. Read-only;
// resolution happens in the corp turn (processPendingNationalizations).
// Auth: public read
// Errors: 400
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { NationalizationTrigger } from "@/lib/nationalization/eligibility";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  loadResetTreasuryCashTargetsFromGameState,
  spendableTreasuryCashLocal,
} from "@/lib/resetFinance/treasuryTarget";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { pendingNationalizationsCollection } from "@/lib/db/repositories/pendingNationalizations";

const CURABLE: ReadonlySet<NationalizationTrigger> = new Set(["strategic", "monopoly"]);

interface RouteParams {
  params: Promise<{ code: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const db = await getDb();
    const [state, config, fb] = await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            preset: 1,
            resetWorldId: 1,
            metricsSystemVersion: 1,
            cabinetSystemVersion: 1,
            resetVersionSeeds: 1,
          },
        }
      ),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { treasuryCashLedgerEnabled: 1 } }
      ),
      federalBudgetCollection(db).findOne(
        { countryId },
        {
          projection: {
            treasuryBalance: 1,
            "debt.principal": 1,
            treasuryCashLocal: 1,
            currencyCode: 1,
          },
        }
      ),
    ]);
    const currentTurn = state?.currentTurn ?? 0;
    const treasuryReserve = fb?.treasuryBalance ?? -(fb?.debt?.principal ?? 0);
    const currencyCode = COUNTRY_CURRENCY_MAP[countryId] ?? "USD";
    const treasuryCashCurrencyCode =
      resolveCountryCurrencyCode({ countryId, currencyCode: fb?.currencyCode }) ?? currencyCode;
    let treasuryCashLocal: number | null = null;
    if (fb && config?.treasuryCashLedgerEnabled) {
      const targets = await loadResetTreasuryCashTargetsFromGameState(db, state, [countryId]);
      treasuryCashLocal = spendableTreasuryCashLocal(
        targets.get(countryId)?.cashLocal ?? fb.treasuryCashLocal
      );
    }

    const rows = await pendingNationalizationsCollection(db)
      .find({ countryId, status: "pending" })
      .toArray();

    // Resolve display names: gather corp ids (direct + via sector).
    const sectorIds = rows.map((r) => r.targetSectorId).filter(Boolean) as ObjectId[];
    const sectorById = new Map<string, CorporateSector>();
    if (sectorIds.length > 0) {
      const sectors = await corporateSectorsCollection(db)
        .find({ _id: { $in: sectorIds } })
        .project<CorporateSector>({ _id: 1, corporationId: 1, sectorType: 1 })
        .toArray();
      for (const s of sectors) sectorById.set(String(s._id), s);
    }

    const corpIds = new Set<string>();
    for (const r of rows) {
      if (r.targetCorporationId) corpIds.add(String(r.targetCorporationId));
      if (r.targetSectorId) {
        const s = sectorById.get(String(r.targetSectorId));
        if (s) corpIds.add(String(s.corporationId));
      }
    }
    const corpNames = new Map<string, string>();
    if (corpIds.size > 0) {
      const corps = await corporationsCollection(db)
        .find({ _id: { $in: Array.from(corpIds).map((id) => new ObjectId(id)) } })
        .project<{ _id: Corporation["_id"]; name: string }>({ _id: 1, name: 1 })
        .toArray();
      for (const c of corps) corpNames.set(String(c._id), c.name);
    }

    const pending = rows
      .map((r) => {
        let targetName = "Unknown asset";
        let isSector = false;
        if (r.targetCorporationId) {
          targetName = corpNames.get(String(r.targetCorporationId)) ?? "Corporation";
        } else if (r.targetSectorId) {
          isSector = true;
          const s = sectorById.get(String(r.targetSectorId));
          const owner = s ? corpNames.get(String(s.corporationId)) : null;
          targetName = s ? `${owner ?? "Corporation"} · ${s.sectorType}` : "Sector";
        }
        return {
          id: String(r._id),
          targetName,
          isSector,
          tier: r.tier,
          method: r.method,
          triggers: r.triggers,
          // Legislative takings complete regardless of the cited cause (a passed
          // bill is not curable), so they expose no curable triggers to the UI.
          curableTriggers:
            r.method === "legislative" ? [] : r.triggers.filter((t) => CURABLE.has(t)),
          noticeDeadlineTurn: r.noticeDeadlineTurn,
          postedAtTurn: r.postedAtTurn,
        };
      })
      .sort((a, b) => a.noticeDeadlineTurn - b.noticeDeadlineTurn);

    return NextResponse.json({
      currentTurn,
      treasuryReserve,
      currencyCode,
      treasuryCashLocal,
      treasuryCashCurrencyCode,
      pending,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
