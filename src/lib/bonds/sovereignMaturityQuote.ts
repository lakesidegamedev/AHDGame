import type { Db, Filter } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getBankId, resolveDefaultPrimeRate } from "@/lib/centralBank/helpers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { sovereignCredibilitySpread } from "@/lib/centralBank/marketEffects";
import { sovereignCreditSpreadPp } from "@/lib/bonds/rules/sovereignCreditSpread";
import { currentSovereignCreditRating } from "@/lib/budget/rules/sovereignRate";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { FORCED_ROLLOVER_MATURITY } from "./forcedSovereignRollover";
import type { SovereignMaturityCashLeg } from "./sovereignMaturityPayoutTargets";
import { getSovereignCouponRate, loadDemocraticSovereignSpread } from "./sovereignDebtHelpers";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import type { SovereignMaturityWave } from "./sovereignMaturityWave";

type MaturityClaim = NonNullable<Bond["sovereignMaturityClaim"]>;

export interface MaturityQuoteInput {
  bond: Bond;
  dueTurn: number;
  currencyCode: CurrencyCode;
  treasuryLocalPerAnchor: number;
  nonBankRepaymentLocal: number;
  holderLegs: readonly SovereignMaturityCashLeg[];
  now: Date;
}

/** Coupon a fresh sovereign bond would carry now: prime, term, rating, credibility, democracy. */
export function marketSovereignRolloverCoupon(
  db: Db,
  countryId: CountryId,
  wave: SovereignMaturityWave | undefined,
  turn: number
): Promise<number> {
  const cached = wave?.rolloverCouponByCountry.get(countryId);
  if (cached) return cached;
  const coupon = loadMarketSovereignRolloverCoupon(db, countryId, turn);
  wave?.rolloverCouponByCountry.set(countryId, coupon);
  return coupon;
}

async function loadMarketSovereignRolloverCoupon(
  db: Db,
  countryId: CountryId,
  turn: number
): Promise<number> {
  const preset = await getGameStatePresetOrDefault(db);
  const [budget, centralBank, democraticSpreadPp] = await Promise.all([
    federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(countryId) },
      {
        projection: {
          creditRating: 1,
          debtToGdpRatio: 1,
          sovereignCrisisState: 1,
          lastDefaultTurn: 1,
          crisisChoice: 1,
          lawLevers: 1,
        },
      }
    ),
    centralBanksCollection(db).findOne(
      { _id: getBankId(countryId, preset) },
      { projection: { primeRate: 1, chairInfamy: 1 } }
    ),
    loadDemocraticSovereignSpread(db, countryId),
  ]);
  const primeRate = centralBank?.primeRate ?? resolveDefaultPrimeRate(countryId, preset);
  return getSovereignCouponRate(
    primeRate,
    FORCED_ROLLOVER_MATURITY,
    (centralBank ? sovereignCredibilitySpread(centralBank.chairInfamy ?? 0) : 0) +
      democraticSpreadPp,
    sovereignCreditSpreadPp(budget && currentSovereignCreditRating(budget, turn)),
    lawLever(budget?.lawLevers, "bondSpreadPp")
  );
}

/** Build the due-turn quote and its compare-and-set filter. */
export function buildSovereignMaturityQuoteFreeze(
  input: MaturityQuoteInput
): { claim: MaturityClaim; filter?: Filter<Bond> } | null {
  const { bond, dueTurn, currencyCode, treasuryLocalPerAnchor, nonBankRepaymentLocal, holderLegs } =
    input;
  if (!Number.isSafeInteger(dueTurn) || dueTurn !== bond.maturityTurn)
    throw new Error("Funded sovereign maturity requires its frozen due turn");
  if (
    !Number.isFinite(nonBankRepaymentLocal) ||
    nonBankRepaymentLocal < 0 ||
    !Number.isFinite(treasuryLocalPerAnchor) ||
    treasuryLocalPerAnchor <= 0
  )
    throw new Error("Funded sovereign maturity requires finite cash and valuation");
  if (holderLegs.some((leg) => !Number.isFinite(leg.amount) || leg.amount < 0))
    throw new Error("Funded sovereign maturity holder legs must be finite and nonnegative");

  const claimId = `sovereign-maturity:${bond._id.toHexString()}:${dueTurn}`;
  if (bond.sovereignMaturityClaim) {
    const claim = bond.sovereignMaturityClaim;
    if (claim.id !== claimId || claim.dueTurn !== dueTurn)
      throw new Error("Sovereign maturity quote changed after it was frozen");
    return { claim };
  }
  if (!bond.countryId) return null;
  if (bond.currencyCode && bond.currencyCode !== currencyCode)
    throw new Error("Sovereign maturity currency differs from its treasury");
  return {
    claim: {
      id: claimId,
      dueTurn,
      currencyCode,
      treasuryLocalPerAnchor,
      amountLocal: nonBankRepaymentLocal,
      escrowLocal: 0,
      sourceHolders: bond.holders ?? [],
      sourcePublicFloat: bond.publicFloat,
      sourceCentralBankHoldings: bond.centralBankHoldings,
      holderLegs: holderLegs.map((leg) => ({ ...leg })),
    },
    filter: {
      _id: bond._id,
      issuerType: "sovereign",
      countryId: bond.countryId,
      maturityTurn: dueTurn,
      matured: false,
      defaulted: false,
      holders: bond.holders,
      publicFloat: bond.publicFloat,
      ...(bond.centralBankHoldings === undefined
        ? { centralBankHoldings: { $exists: false } }
        : { centralBankHoldings: bond.centralBankHoldings }),
      sovereignMaturityClaim: { $exists: false },
    },
  };
}
