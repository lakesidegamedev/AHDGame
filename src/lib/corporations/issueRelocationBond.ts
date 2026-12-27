import { ObjectId, type ClientSession, type Db } from "mongodb";

import type { Bond } from "@/lib/db/types/bond";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { BondMaturityTurns } from "@/lib/db/types/bond";
import {
  BOND_ISSUANCE_COOLDOWN_TURNS,
  MAX_BOND_ISSUANCE_FRACTION,
  MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION,
  calculateCreditScore,
  getBondCouponRate,
} from "@/lib/constants/bonds";
import { loadCorpExitEquityAnchor } from "@/lib/bonds/corpExitEquity";
import { loadCountryExpectedInflationForBonds } from "@/lib/bonds/expectedInflationSpread";
import {
  sumCorporateSectorNpv,
  corporateBondMaturityLiquidity,
  sumCorporateSectorConstructionInProgress,
} from "@/lib/bonds/corporateCredit";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import {
  buildPrimeRateByCountry,
  getBankId,
  resolveDefaultPrimeRate,
} from "@/lib/centralBank/helpers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { isBondDefaultCreditPenaltyActive } from "@/lib/bonds/corporateBondDefault";
import { sumBondPrincipalAnchor, sumBondAnnualInterestAnchor } from "@/lib/bonds/bondPrincipalSum";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpCapital,
  corpLiquidCapitalToAnchor,
  fillAuthoredEraRates,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { errorResponse } from "@/lib/api/errors";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import type { Document } from "mongodb";

/** Relocation bond uses the longest corporate tenor (7yr = 336 turns). */
export const RELOCATION_BOND_MATURITY_TURNS: BondMaturityTurns = 336;

/** The bank fields used to quote relocation credit. */
export type RelocationPrimeBank = Pick<CentralBank, "_id" | "countryId" | "primeRate">;

export interface RelocationBondPreflight {
  /** True when both cooldown and leverage cap allow issuance of this bond */
  ok: boolean;
  /** Turns remaining on bond issuance cooldown, or null if cooldown is clear */
  cooldownTurnsRemaining: number | null;
  /** Max additional debt issuable under the leverage cap, in anchor ₳ */
  availableBondCapacity: number;
  /** Computed credit rating letter for the hypothetical new bond */
  creditRating?: string;
  /** Computed coupon rate (%) for the hypothetical new bond */
  couponRate?: number;
  /** Total existing debt across all outstanding bonds, in anchor ₳ */
  existingDebt: number;
  /** Total equity (liquidCapital + sector NPV), in anchor ₳ */
  totalEquity: number;
}

/**
 * Validate whether the corp can issue a bond for `relocationCostAnchor` this turn.
 * Pure read — does not mutate.
 *
 * All monetary inputs/outputs here are ₳. `corporation.liquidCapital` and
 * `bond.totalIssued` are in the corp's/bond's home currency post-v0.2.6, so
 * they are anchor-normalized before being fed to the credit scorer. Pre-fix
 * this helper summed cross-currency LOCAL totals and compared them against
 * ₳ equity, producing wildly wrong credit scores for non-USD corps.
 */
export async function previewRelocationBond(
  db: Db,
  corporation: Corporation,
  relocationCostAnchor: number,
  currentTurn: number,
  /** Pre-loaded FX map — reused when the caller already has one (e.g. HQ relocate route). Omit to load fresh. */
  fxByCurrencyOverride?: ReadonlyMap<CurrencyCode, number>,
  /** Turn-local bank rates. Omit for a fresh quote outside the turn. */
  bankRatesOverride?: ReadonlyArray<RelocationPrimeBank>
): Promise<RelocationBondPreflight> {
  const latestBond = await bondsCollection(db).findOne(
    { corporationId: corporation._id },
    { sort: { issuedAtTurn: -1 } }
  );
  let cooldownTurnsRemaining: number | null = null;
  if (latestBond) {
    const cooldownEnd = latestBond.issuedAtTurn + BOND_ISSUANCE_COOLDOWN_TURNS;
    if (currentTurn < cooldownEnd) {
      cooldownTurnsRemaining = cooldownEnd - currentTurn;
    }
  }

  const existingBonds = await bondsCollection(db)
    .find({ corporationId: corporation._id, matured: false })
    .toArray();
  const fxByCurrency = fxByCurrencyOverride
    ? await fillAuthoredEraRates(db, fxByCurrencyOverride)
    : await loadValuationFxRates(db);
  const existingDebt = sumBondPrincipalAnchor(existingBonds, fxByCurrency);

  const sectors = await corporateSectorsCollection(db)
    .find({ corporationId: corporation._id })
    .toArray();
  const centralBanks =
    bankRatesOverride ??
    (await centralBanksCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1, primeRate: 1 } })
      .toArray());
  // Member-aware: shared-bank members (IE → ECB) must resolve the shared doc.
  const primeRateByCountry = buildPrimeRateByCountry(centralBanks);
  // Same equity identity as the ordinary bond-issuance route (plants-aware NPV
  // + capitalized build spend), so a relocation bond and a normal bond quote
  // the same headroom for the same corp on the same turn.
  const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  const sectorNPV = sumCorporateSectorNpv(
    sectors,
    corporation._id,
    primeRateByCountry,
    corporation,
    fxByCurrency,
    plantsEnabled
  );
  const corpFxRate = fxByCurrency.get(resolveCorpLiquidCurrencyCode(corporation) ?? "USD") ?? 1;
  const liquidCapitalAnchor = corpLiquidCapitalToAnchor(
    corporation.liquidCapital,
    corporation,
    corpFxRate
  );
  const totalEquity =
    liquidCapitalAnchor +
    sectorNPV +
    sumCorporateSectorConstructionInProgress(sectors, corporation._id, currentTurn);
  // A relocation bond is new borrowing, so it is subject to the same
  // exit-equity ceiling as an ordinary issuance.
  const { exitEquityAnchor } = await loadCorpExitEquityAnchor(db, {
    liquidCapitalAnchor,
    sectors,
    corporationId: corporation._id,
    corp: corporation,
    fxByCurrency,
    primeRateByCountry,
    plantsEnabled,
    currentTurn,
  });
  const availableBondCapacity = Math.max(
    0,
    Math.min(
      totalEquity * MAX_BOND_ISSUANCE_FRACTION - existingDebt,
      exitEquityAnchor * MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION - existingDebt
    )
  );

  const latestHistory = await corporationHistoryCollection<Document>(db).findOne(
    { corporationId: corporation._id },
    { sort: { turn: -1 } }
  );
  // corporationHistory.income is denominated in the corp's home currency
  // post-v0.2.6; normalize to ₳ before feeding the scorer.
  const incomeLocal = ((latestHistory?.income as number) ?? 0) * TURNS_PER_YEAR;
  const annualIncome = corpLiquidCapitalToAnchor(incomeLocal, corporation, corpFxRate);
  const annualInterest = sumBondAnnualInterestAnchor(existingBonds, fxByCurrency);
  const penaltyActive = isBondDefaultCreditPenaltyActive(corporation, currentTurn);
  const creditResult = calculateCreditScore(
    liquidCapitalAnchor,
    existingDebt + relocationCostAnchor,
    annualIncome,
    annualInterest,
    totalEquity,
    {
      bondDefaultCreditPenaltyActive: penaltyActive,
      nearTermLiquidityScore:
        corporateBondMaturityLiquidity({
          bonds: existingBonds,
          liquidCapitalAnchor,
          incomePerTurn: annualIncome / TURNS_PER_YEAR,
          annualCouponObligations: annualInterest,
          currentTurn,
          fxByCurrency,
        }).liquidityScore ?? undefined,
    }
  );
  const preset = await getGameStatePresetOrDefault(db);
  const bankId = getBankId(corporation.countryId, preset);
  const centralBank = centralBanks.find((bank) => String(bank._id) === bankId);
  const primeRate =
    centralBank?.primeRate ?? resolveDefaultPrimeRate(corporation.countryId, preset);
  const expectedInflation = await loadCountryExpectedInflationForBonds(db, corporation.countryId);
  const couponRate = getBondCouponRate(
    primeRate,
    creditResult.rating,
    RELOCATION_BOND_MATURITY_TURNS,
    expectedInflation
  );

  const withinLeverage =
    existingDebt + relocationCostAnchor <= totalEquity * MAX_BOND_ISSUANCE_FRACTION &&
    existingDebt + relocationCostAnchor <=
      exitEquityAnchor * MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION;
  const ok = cooldownTurnsRemaining === null && withinLeverage;

  return {
    ok,
    cooldownTurnsRemaining,
    availableBondCapacity,
    creditRating: creditResult.rating,
    couponRate,
    existingDebt,
    totalEquity,
  };
}

export interface IssueRelocationBondResult {
  /** Actual bond face value in ₳ (post-unit rounding). */
  bondFaceValue: number;
  /** Actual bond face value in the corp's home currency (what `bond.totalIssued` stores). */
  bondFaceValueLocal: number;
  couponRate: number;
  creditRating: string;
  totalUnits: number;
}

/**
 * Insert the relocation bond. Caller is responsible for updating liquidCapital
 * with the netted delta (bondFaceValueLocal - relocationCostLocal) in corp currency.
 *
 * `relocationCostAnchor` is in ₳; the bond's `totalIssued` is stored in the
 * corp's home currency (Task-18B contract) and `currencyCode` is stamped.
 * Returns an error response on validation failure.
 */
export async function issueRelocationBond(
  db: Db,
  corporation: Corporation,
  relocationCostAnchor: number,
  currentTurn: number,
  preflight: RelocationBondPreflight,
  /** Pre-loaded FX map — reused when the caller already has one. Omit to load fresh. */
  fxByCurrencyOverride?: ReadonlyMap<CurrencyCode, number>,
  session?: ClientSession,
  bondId?: ObjectId
): Promise<{ ok: true; data: IssueRelocationBondResult } | { ok: false; response: Response }> {
  if (preflight.cooldownTurnsRemaining != null) {
    return {
      ok: false,
      response: errorResponse(
        400,
        `Bond issuance on cooldown. ${preflight.cooldownTurnsRemaining} turns remaining.`
      ),
    };
  }
  if (!preflight.ok) {
    return {
      ok: false,
      response: errorResponse(
        400,
        `Bond issuance would exceed this corporation's debt capacity (the lower of ${MAX_BOND_ISSUANCE_FRACTION}x equity and what it could realize by selling up). Current debt: $${Math.round(
          preflight.existingDebt
        ).toLocaleString()}, remaining capacity: $${Math.round(
          preflight.availableBondCapacity
        ).toLocaleString()}.`
      ),
    };
  }

  // Translate ₳ cost → LOCAL face value, round down to whole bond units, then
  // mirror back to ₳ for wire + response payload.
  const fxByCurrency = fxByCurrencyOverride
    ? await fillAuthoredEraRates(db, fxByCurrencyOverride)
    : await loadValuationFxRates(db);
  const corpCurrencyCode = resolveCorpLiquidCurrencyCode(corporation);
  const corpFxRate = fxByCurrency.get(corpCurrencyCode ?? "USD") ?? 1;
  const relocationCostLocal = anchorToCorpCapital(
    relocationCostAnchor,
    corpCurrencyCode,
    corpFxRate
  );
  const totalUnits = Math.floor(relocationCostLocal / BOND_UNIT_FACE_VALUE);
  if (totalUnits <= 0) {
    return {
      ok: false,
      response: errorResponse(400, "Relocation cost too low for bond issuance"),
    };
  }
  const actualFaceValueLocal = totalUnits * BOND_UNIT_FACE_VALUE;
  const actualFaceValueAnchor = corpLiquidCapitalToAnchor(
    actualFaceValueLocal,
    corporation,
    corpFxRate
  );

  const now = new Date();
  const bondDoc: Omit<Bond, "_id"> = {
    corporationId: corporation._id,
    faceValue: BOND_UNIT_FACE_VALUE,
    couponRate: preflight.couponRate!,
    maturityTurns: RELOCATION_BOND_MATURITY_TURNS,
    issuedAtTurn: currentTurn,
    maturityTurn: currentTurn + RELOCATION_BOND_MATURITY_TURNS,
    marketPrice: 1.0,
    totalIssued: actualFaceValueLocal,
    publicFloat: totalUnits,
    holders: [],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    restructureHaircutPercent: null,
    restructureExtendedMaturityTurn: null,
    originalMaturityTurn: null,
    originalTotalIssued: null,
    // Corporate bonds denominate in the issuing corp's home currency.
    currencyCode: corpCurrencyCode,
    createdAt: now,
    updatedAt: now,
  };
  const bonds = bondsCollection(db);
  if (bondId) {
    const existing = await bonds.findOne({ _id: bondId }, session ? { session } : {});
    if (existing) {
      if (
        !existing.corporationId.equals(corporation._id) ||
        existing.issuedAtTurn !== currentTurn ||
        existing.currencyCode !== corpCurrencyCode ||
        existing.totalIssued !== actualFaceValueLocal ||
        existing.couponRate !== preflight.couponRate
      ) {
        return {
          ok: false,
          response: errorResponse(
            409,
            "The frozen relocation bond identity is already used by another issue"
          ),
        };
      }
    } else {
      try {
        await bonds.insertOne({ ...bondDoc, _id: bondId }, session ? { session } : {});
      } catch (error) {
        if (!error || typeof error !== "object" || (error as { code?: unknown }).code !== 11000) {
          throw error;
        }
        const raced = await bonds.findOne({ _id: bondId }, session ? { session } : {});
        if (
          !raced ||
          !raced.corporationId.equals(corporation._id) ||
          raced.issuedAtTurn !== currentTurn ||
          raced.currencyCode !== corpCurrencyCode ||
          raced.totalIssued !== actualFaceValueLocal ||
          raced.couponRate !== preflight.couponRate
        ) {
          return {
            ok: false,
            response: errorResponse(
              409,
              "The frozen relocation bond identity is already used by another issue"
            ),
          };
        }
      }
    }
  } else {
    await bonds.insertOne({ ...bondDoc, _id: new ObjectId() }, session ? { session } : {});
  }

  return {
    ok: true,
    data: {
      bondFaceValue: actualFaceValueAnchor,
      bondFaceValueLocal: actualFaceValueLocal,
      couponRate: preflight.couponRate!,
      creditRating: preflight.creditRating!,
      totalUnits,
    },
  };
}
