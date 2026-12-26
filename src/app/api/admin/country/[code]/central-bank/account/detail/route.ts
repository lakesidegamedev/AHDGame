// GET /api/admin/country/[code]/central-bank/account/detail — Admin deposit or LOC detail for one character at this CB
// Auth: requireAdmin
// Errors: 400, 403, 404

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, FOREX_ACTIVE_COUNTRIES } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { isLineOfCreditEnabled } from "@/lib/lineOfCredit/featureFlag";
import {
  getLifetimeInterestEarnedInCurrency,
  getPersonalBalance,
  getSavingsBalance,
} from "@/lib/currency/characterFunds";
import { fetchSavingsLedgerForCharacter } from "@/lib/savings/ledger";
import { fetchLocLedgerForCharacter } from "@/lib/lineOfCredit/ledger";
import { buildLocSnapshot } from "@/lib/lineOfCredit/buildSnapshot";
import {
  estimateSavingsAccrualFromApy,
  savingsApyPercent,
  turnsUntilSavingsCredit,
} from "@/lib/currency/rules/savingsInterest";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadCentralBankPricingAdjustment } from "@/lib/monetaryPolicy/centralBankPricing";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";

interface RouteContext {
  params: Promise<{ code: string }>;
}

const DEFAULT_PRIME = 2.5;

export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId])
      return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    if (!FOREX_ACTIVE_COUNTRIES.includes(countryId)) {
      return errorResponse(404, "This central bank page does not support forex accounts.");
    }

    const { searchParams } = new URL(request.url);
    const characterId = searchParams.get("characterId");
    const type = searchParams.get("type");
    if (!characterId || !ObjectId.isValid(characterId)) {
      return errorResponse(400, "characterId is required");
    }
    if (type !== "deposit" && type !== "loan") {
      return errorResponse(400, "type must be deposit or loan");
    }

    const db = await getDb();
    const nationalCurrency = COUNTRY_CURRENCY_MAP[countryId] as CurrencyCode;

    const character = await charactersCollection(db).findOne({
      _id: new ObjectId(characterId),
    });
    if (!character || !character.userId) {
      return errorResponse(404, "Character not found");
    }

    const bankId = getBankId(countryId);
    const bank = await centralBanksCollection(db).findOne({ _id: bankId });
    const borderMap = await fetchBordersByUserIds(db, [character.userId]);
    const primeRate = bank?.primeRate ?? DEFAULT_PRIME;
    const inflationRate = bank?.inflationHistory?.at(-1)?.rate ?? 0;
    const gameState = await getCachedGameStateCore();
    const centralBankPricing = await loadCentralBankPricingAdjustment(
      db,
      gameState?.currentTurn ?? 0
    );
    const apyPercent =
      Math.round(
        savingsApyPercent(primeRate, inflationRate, centralBankPricing.depositBonusPercentPoints) *
          100
      ) / 100;

    const forexEnabled = await isForexEnabled();
    if (!forexEnabled) {
      return errorResponse(404, "Forex is not enabled.");
    }

    const charSummary = (() => {
      const border = borderMap.get(character.userId.toString());
      return {
        characterId: character._id.toHexString(),
        sequentialId: character.sequentialId,
        name: character.name,
        avatarUrl: character.avatarUrl,
        borderKey: border?.borderKey ?? null,
        tintColor: border?.tintColor ?? null,
      };
    })();

    if (type === "deposit") {
      const ledger = await fetchSavingsLedgerForCharacter(db, character._id, nationalCurrency, 100);
      const savingsBalance = getSavingsBalance(character, nationalCurrency, true);
      const liquidBalance = getPersonalBalance(character, nationalCurrency, true);
      const lifetimeInterestEarned = getLifetimeInterestEarnedInCurrency(
        character,
        nationalCurrency,
        true
      );
      const pendingInterest =
        character.currencyBalances?.pendingSavingsInterest?.[nationalCurrency] ?? 0;
      const accountOpened = character.savingsAccountsOpened?.[nationalCurrency] === true;

      const turnsUntilCredit = turnsUntilSavingsCredit(gameState?.currentTurn ?? 0);
      const estimatedAccrualThisTurn =
        savingsBalance > 0
          ? estimateSavingsAccrualFromApy(savingsBalance, apyPercent, nationalCurrency)
          : 0;

      return NextResponse.json({
        kind: "deposit" as const,
        countryId,
        currencyCode: nationalCurrency,
        primeRate,
        apyPercent,
        character: charSummary,
        savingsBalance,
        liquidBalance,
        lifetimeInterestEarned,
        pendingInterest,
        estimatedAccrualThisTurn,
        turnsUntilCredit,
        accountOpened,
        ledger,
      });
    }

    const locEnabled = await isLineOfCreditEnabled();
    if (!locEnabled) {
      return errorResponse(404, "Line of credit is not enabled.");
    }

    const loc = character.lineOfCredit;
    const principalFace = loc?.balances?.[nationalCurrency] ?? 0;
    const arrearsFace = loc?.arrears?.[nationalCurrency] ?? 0;
    if (principalFace <= 0 && arrearsFace <= 0) {
      return errorResponse(404, "No line-of-credit balance in this currency for this character.");
    }

    const snapshot = await buildLocSnapshot(db, character);
    const ledger = await fetchLocLedgerForCharacter(db, character._id, 100, nationalCurrency);

    const spread = snapshot?.spreadPercentPoints ?? 0;
    const effectiveRatePercent =
      primeRate + spread + (snapshot?.policySpreadAdjustmentPercentPoints ?? 0);

    return NextResponse.json({
      kind: "loan" as const,
      countryId,
      currencyCode: nationalCurrency,
      primeRate,
      character: charSummary,
      snapshot,
      principalFace,
      arrearsFace,
      drawFrozen: loc?.drawFrozen === true,
      effectiveRatePercent,
      ledger,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
