import { effectiveInterventionPolicy } from "@/lib/currency/intervention/rules";
import { euroCurrencyRate } from "@/lib/currency/euro/rules";
import { loadEuroMonetaryUnion } from "@/lib/currency/euro/service";
import { clampForexSpreadStrength } from "@/lib/constants/currencies";
import { NextResponse } from "next/server";
import { publicBandStatus } from "@/lib/currency/interventionBandStatus";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { resolveMonetaryRegime, type MonetaryRegime } from "@/lib/monetary/brettonWoods";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

// GET /api/forex/rates — Returns current exchange rates as a simple map (local currency per 1 internal unit)
// Auth: public
// Errors: 403 (forex disabled), 500
export async function GET() {
  try {
    const [db, forexActive] = await Promise.all([getDb(), isForexEnabled()]);
    if (!forexActive) {
      return errorResponse(403, "Forex not enabled");
    }

    const [rateRows, union] = await Promise.all([
      exchangeRatesCollection(db).find({}).toArray(),
      loadEuroMonetaryUnion(db),
    ]);
    const spreadStrengths: Partial<Record<CurrencyCode, number>> = {};

    const rates: Partial<Record<CurrencyCode, number>> = {};
    const baseRates: Partial<Record<CurrencyCode, number>> = {};
    /** Stored Bretton Woods regime per currency (absent = the pegged legacy default). */
    const regimes: Partial<Record<CurrencyCode, MonetaryRegime>> = {};
    /** Public intervention band info per currency — no reserve numbers. */
    const interventionBands: Partial<
      Record<
        CurrencyCode,
        {
          floor: number;
          ceiling: number;
          setAtTurn: number | null;
          defending: boolean;
          turnsToReach: number;
          unreachable: boolean;
          gapPct: number;
        }
      >
    > = {};
    for (const row of rateRows) {
      rates[row.currencyCode] = row.rate;
      spreadStrengths[row.currencyCode] = clampForexSpreadStrength(row.forexSpreadStrength);
      baseRates[row.currencyCode] = row.baseRate;
      regimes[row.currencyCode] = resolveMonetaryRegime(row.monetaryRegime);
      const p = effectiveInterventionPolicy(row);
      if (p) {
        interventionBands[row.currencyCode] = {
          floor: p.floor,
          ceiling: p.ceiling,
          setAtTurn: p.setAtTurn,
          ...publicBandStatus(row.rate, p.floor, p.ceiling),
        };
      }
    }

    if (union) {
      const rawRates = { ...rates };
      for (const member of Object.values(union.members)) {
        if (!member) continue;
        const rate = euroCurrencyRate(union, member.ledgerCurrency, rawRates);
        if (rate == null) delete rates[member.ledgerCurrency];
        else rates[member.ledgerCurrency] = rate;
        spreadStrengths[member.ledgerCurrency] = spreadStrengths[union.anchorCurrency] ?? 1;
      }
    }

    return NextResponse.json(
      { rates, baseRates, interventionBands, regimes, spreadStrengths },
      {
        headers: {
          "Cache-Control":
            "public, max-age=15, s-maxage=30, stale-while-revalidate=60, no-transform",
        },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
