import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, badRequest } from "@/lib/api/errors";
import {
  getCountryIdForCurrency,
  ZOD_CURRENCY_ENUM,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { isChairOfCurrencyBank } from "@/lib/banking/charter";
import {
  getReserveRequirement,
  RESERVE_REQUIREMENT_MIN,
  RESERVE_REQUIREMENT_MAX,
} from "@/lib/banking/reserves";
import { getInsuredCap } from "@/lib/banking/insurance";
import { getRateCorridors } from "@/lib/banking/regulationQ";
import { getCashReserves } from "@/lib/banking/rules/balanceSheet";
import { bandFor, buildRiskReadout } from "@/lib/banking/rules/riskReadout";
import {
  effectiveDiscountWindowRate,
  resolveDiscountWindowSpreadPp,
  resolveIorbRatePercent,
} from "@/lib/banking/rules/standingFacilities";
import { getBankId } from "@/lib/centralBank/helpers";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { depositInsuranceFundsCollection } from "@/lib/db/repositories/depositInsuranceFunds";

interface RouteParams {
  params: Promise<{ currency: string }>;
}

const STANDING_RANK: Record<string, number> = {
  undercapitalized: 0,
  stressed: 1,
  adequate: 2,
};
const BAND_RANK: Record<string, number> = {
  red: 0,
  amber: 1,
  green: 2,
};

// GET /api/banking/currency/[currency] - Supervisory snapshot for a currency:
// reserve requirement, deposit insurance fund, corridors, and chartered bank health.
// Auth: requireAuth
// Errors: 400, 401, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { currency: raw } = await params;
    const code = raw.toUpperCase();
    if (!(ZOD_CURRENCY_ENUM as readonly string[]).includes(code)) {
      throw badRequest("Invalid currency");
    }
    const currency = code as CurrencyCode;
    const anchorCountry = getCountryIdForCurrency(currency);

    const db = await getDb();
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          privateBankingEnabled: 1,
          bankPropTradingEnabled: 1,
          bankContagionEnabled: 1,
        },
      }
    );
    const privateEnabled = await isPrivateBankingEnabled(config);

    // Reserve + insurance + chartered bank supervision surfaces stay readable even when frozen.
    const [reserveRatio, insuredCap, fund, corridors, centralBankDoc, bankCorps] =
      await Promise.all([
        getReserveRequirement(db, currency),
        getInsuredCap(db, currency),
        depositInsuranceFundsCollection(db).findOne({ _id: currency }),
        getRateCorridors(db, anchorCountry),
        centralBanksCollection(db).findOne(
          { _id: getBankId(anchorCountry) },
          { projection: { primeRate: 1, iorbRate: 1, discountWindowSpreadPp: 1 } }
        ),
        corporationsCollection(db)
          .find(
            {
              "bankCharter.currency": currency,
              "bankCharter.status": { $in: ["active", "failed", "revoked"] },
            },
            {
              projection: {
                _id: 1,
                sequentialId: 1,
                name: 1,
                bankCharter: 1,
              },
            }
          )
          .toArray(),
      ]);

    const primeRate =
      typeof centralBankDoc?.primeRate === "number" && Number.isFinite(centralBankDoc.primeRate)
        ? centralBankDoc.primeRate
        : 4;

    const isAdmin = auth.user.isAdmin === true;
    let isChair = false;
    if (auth.user.character) {
      isChair = await isChairOfCurrencyBank(db, auth.user.character._id, currency);
    }

    const banks = bankCorps
      .filter((corp) => corp.bankCharter != null)
      .map((corp) => {
        const charter = corp.bankCharter!;
        const cashReserves = getCashReserves(charter);
        const liquidSecurities = charter.sovereignTreasuryMarkValue ?? 0;
        const npcDeposits = charter.npcDeposits ?? 0;
        const playerDeposits = charter.playerDeposits ?? 0;
        const deposits = charter.totalDeposits ?? npcDeposits + playerDeposits;
        const cashBackedDeposits =
          npcDeposits + playerDeposits > 0 ? npcDeposits + playerDeposits : deposits;
        const loans = charter.totalLoans ?? 0;
        const confidence = charter.confidence ?? 1;
        const warningBand = charter.warningBand ?? bandFor(confidence);
        const risk = buildRiskReadout({
          cashReserves,
          liquidSecurities,
          cashBackedDeposits,
          totalLoans: loans,
          reserveRatioRequired: reserveRatio,
          confidence,
          band: warningBand,
        });
        const capitalStanding = charter.capitalStanding ?? "adequate";
        const discountWindowDebt = charter.discountWindowDebt ?? 0;
        const reserveRatioActual =
          cashBackedDeposits > 0 ? (cashReserves + liquidSecurities) / cashBackedDeposits : null;

        return {
          id: corp._id.toString(),
          sequentialId: corp.sequentialId ?? null,
          name: corp.name,
          charterType: charter.type,
          status: charter.status,
          deposits,
          loans,
          cashReserves,
          liquidSecurities,
          postedCapital: charter.postedCapital ?? 0,
          requiredReserves: risk.requiredReserves,
          reserveCoverRatio: risk.reserveCoverRatio,
          reserveRatioActual,
          capitalStanding,
          capitalRatio: typeof charter.capitalRatio === "number" ? charter.capitalRatio : null,
          stressedCapitalRatio:
            typeof charter.stressedCapitalRatio === "number" ? charter.stressedCapitalRatio : null,
          undercapitalizedSinceTurn: charter.undercapitalizedSinceTurn ?? null,
          confidence,
          warningBand,
          panicTurns: charter.panicTurns ?? 0,
          discountWindowDebt,
          depositRate: Math.max(0, primeRate + (charter.depositOffset ?? 0)),
          lendingRate: Math.max(0, primeRate + (charter.lendingOffset ?? 0)),
          lastBankingIorbIncome: charter.lastBankingIorbIncome ?? 0,
          supervisoryOrder: charter.supervisoryOrder ?? null,
          verdict: risk.verdict,
        };
      })
      .sort((a, b) => {
        const aActive = a.status === "active" ? 0 : 1;
        const bActive = b.status === "active" ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const bandDiff = (BAND_RANK[a.warningBand] ?? 2) - (BAND_RANK[b.warningBand] ?? 2);
        if (bandDiff !== 0) return bandDiff;
        const capDiff =
          (STANDING_RANK[a.capitalStanding] ?? 2) - (STANDING_RANK[b.capitalStanding] ?? 2);
        if (capDiff !== 0) return capDiff;
        return b.deposits - a.deposits;
      });

    const activeBanks = banks.filter((b) => b.status === "active");
    const totalDeposits = activeBanks.reduce((sum, b) => sum + b.deposits, 0);
    const totalLoans = activeBanks.reduce((sum, b) => sum + b.loans, 0);
    const totalCashReserves = activeBanks.reduce(
      (sum, b) => sum + b.cashReserves + b.liquidSecurities,
      0
    );
    const totalDiscountWindowDebt = activeBanks.reduce((sum, b) => sum + b.discountWindowDebt, 0);
    const atRiskBanks = activeBanks.filter(
      (b) => b.warningBand !== "green" || b.capitalStanding !== "adequate" || b.panicTurns > 0
    ).length;
    const stressedBanks = activeBanks.filter((b) => b.capitalStanding === "stressed").length;
    const undercapitalizedBanks = activeBanks.filter(
      (b) => b.capitalStanding === "undercapitalized"
    ).length;
    const fundBalance = fund?.balance ?? 0;

    return NextResponse.json({
      privateBankingEnabled: privateEnabled,
      currency,
      reserveRatio,
      reserveMin: RESERVE_REQUIREMENT_MIN,
      reserveMax: RESERVE_REQUIREMENT_MAX,
      canEditReserve: privateEnabled && (isAdmin || isChair),
      isAdmin,
      isChair,
      insuredCap: fund?.insuredCap ?? insuredCap,
      insuranceFund: fund
        ? {
            balance: fund.balance,
            insuredCap: fund.insuredCap,
            premiumsCollectedLifetime: fund.premiumsCollectedLifetime,
            payoutsLifetime: fund.payoutsLifetime,
            treasuryBackstopLifetime: fund.treasuryBackstopLifetime,
          }
        : {
            balance: 0,
            insuredCap,
            premiumsCollectedLifetime: 0,
            payoutsLifetime: 0,
            treasuryBackstopLifetime: 0,
          },
      policyCorridors: {
        primeRate,
        iorbRate: resolveIorbRatePercent(centralBankDoc?.iorbRate, primeRate),
        discountWindowRate: effectiveDiscountWindowRate(
          primeRate,
          centralBankDoc?.discountWindowSpreadPp
        ),
        discountWindowSpreadPp: resolveDiscountWindowSpreadPp(
          centralBankDoc?.discountWindowSpreadPp
        ),
        depositCorridor: corridors.deposit,
        lendingCorridor: corridors.lending,
      },
      systemSummary: {
        activeBanks: activeBanks.length,
        inactiveBanks: banks.length - activeBanks.length,
        totalDeposits,
        totalLoans,
        totalCashReserves,
        totalDiscountWindowDebt,
        aggregateReserveRatio: totalDeposits > 0 ? totalCashReserves / totalDeposits : null,
        atRiskBanks,
        stressedBanks,
        undercapitalizedBanks,
        insuranceCoverageRatio: totalDeposits > 0 ? fundBalance / totalDeposits : null,
      },
      banks,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
