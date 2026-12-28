import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { listPrimaryUnderwritingBanks } from "@/lib/banking/underwritingOffer";
import { COUNTRY_CURRENCY_MAP, getSeedCurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  computeCorporateEthicsScore,
  evaluateLeveragedBuyout,
  isLicenseBlockingEntry,
} from "@/lib/corporations/governanceInsights";

/** Same-currency eligible banks for founding an IPO; flag-off does not read bank corporations. */
export async function GET(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const countryId = new URL(request.url).searchParams.get("countryId")?.toUpperCase();
    if (!countryId || !(countryId in COUNTRY_CURRENCY_MAP)) {
      return errorResponse(400, "Invalid country");
    }
    const db = await getDb();
    const policy = await loadBankingPolicy(db);
    if (!policy.primaryUnderwriting) {
      return NextResponse.json({ enabled: false, banks: [] });
    }
    const [forexEnabled, gameState] = await Promise.all([
      isForexEnabled(),
      gameStateCollection<{ _id: string; preset?: string }>(db).findOne(
        { _id: "current" },
        { projection: { preset: 1 } }
      ),
    ]);
    const currencyCode = forexEnabled
      ? getSeedCurrencyCode(countryId as CountryId, gameState?.preset ?? DEFAULT_SEED_PRESET)
      : "USD";
    const banks = await listPrimaryUnderwritingBanks(db, policy, currencyCode);
    const params = new URL(request.url).searchParams;
    const purchasePrice = Number(params.get("purchasePrice"));
    const lboDecision =
      Number.isFinite(purchasePrice) && purchasePrice > 0
        ? evaluateLeveragedBuyout({
            purchasePrice,
            buyerEquityCash: Number(params.get("buyerEquityCash") ?? 0),
            buyerAnnualEbitda: Number(params.get("buyerAnnualEbitda") ?? 0),
            targetAnnualEbitda: Number(params.get("targetAnnualEbitda") ?? 0),
            existingBuyerDebt: Number(params.get("existingBuyerDebt") ?? 0),
            existingTargetDebt: Number(params.get("existingTargetDebt") ?? 0),
            annualInterestRate: Number(params.get("annualInterestRate") ?? 0.08),
          })
        : null;
    const enrichedBanks = banks.map((bank) => ({
      ...bank,
      ethics: computeCorporateEthicsScore({
        corporationId: bank.corporationId,
        name: bank.name,
      }),
      licenseClear: !isLicenseBlockingEntry({ status: "active", conditions: {} }, 0),
    }));
    return NextResponse.json({
      enabled: true,
      currencyCode,
      banks: enrichedBanks,
      ...(lboDecision ? { lboDecision } : {}),
    });
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/corporations/underwriting-banks" });
  }
}
