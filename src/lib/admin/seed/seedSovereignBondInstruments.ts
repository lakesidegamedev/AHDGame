/**
 * Materialize outstanding federalBudget.debt.principal into tradeable sovereign
 * bond series at world bootstrap.
 *
 * Budgets seed debt as a scalar with zero Bond docs; surplus countries never
 * trigger quarterly issuance, so the scalar stays orphaned. Deficit countries
 * instrument only new borrowing, leaving opening principal uninstrumented.
 * For any budget whose principal exceeds active bond face, this issues
 * staggered reconcile-flagged tranches covering the difference. Budget
 * principal and debtInterest are untouched; the bonds retire it on maturity.
 */
import { ObjectId, type Db } from "mongodb";
import { calculateBondMarketPrice } from "@/lib/constants/bonds";
import { getOpeningPolicyRate } from "@/lib/centralBank/rules/openingPolicyRate";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { sovereignCreditSpreadPp } from "@/lib/bonds/rules/sovereignCreditSpread";
import { COUNTRY_ORDER, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getBankId } from "@/lib/centralBank/helpers";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import {
  getNationalBudgetId,
  getSovereignCouponRate,
  getSovereignIssuerName,
  SOVEREIGN_RECONCILE_DISTRIBUTION,
} from "@/lib/bonds/sovereign";
import { planOpeningSovereignMaturityCohorts } from "@/lib/bonds/rules/openingMaturity";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { openingStockCoupon } from "@/lib/bonds/rules/openingStockCoupon";

export interface SeedSovereignBondInstrumentsResult {
  countriesSeeded: number;
  bondsInserted: number;
  totalFaceIssued: number;
}

/**
 * Every country's primary national corporation in one read.
 *
 * Only the PRIMARY lookup is batched. The "any corporation" fallback stays a
 * per-country findOne (see `findAnyNationalCorporation`) because which corp it
 * returns is natural order, and a batched `$in` would be free to return a
 * different row per country — same document count, different issuerName on the
 * bonds, and nothing downstream would flag it.
 */
async function loadPrimaryNationalCorporations(
  db: Db
): Promise<Map<string, Pick<Corporation, "_id" | "name">>> {
  const rows = await corporationsCollection(db)
    .find({ countryOwnerId: { $in: [...COUNTRY_ORDER] }, isPrimaryNationalCorporation: true })
    .project<Pick<Corporation, "_id" | "name"> & { countryOwnerId: string }>({
      _id: 1,
      name: 1,
      countryOwnerId: 1,
    })
    .toArray();
  const byCountry = new Map<string, Pick<Corporation, "_id" | "name">>();
  for (const row of rows) {
    // First wins, matching what findOne returned when several rows carried the
    // primary flag.
    if (!byCountry.has(row.countryOwnerId)) {
      byCountry.set(row.countryOwnerId, { _id: row._id, name: row.name });
    }
  }
  return byCountry;
}

async function findAnyNationalCorporation(
  db: Db,
  countryId: CountryId
): Promise<Pick<Corporation, "_id" | "name"> | null> {
  return corporationsCollection(db).findOne({ countryOwnerId: countryId });
}

/**
 * Idempotent: re-running against a world whose bonds already cover principal
 * inserts nothing. Safe to call on soft re-seed and hard reset alike.
 */
export async function seedSovereignBondInstruments(
  db: Db,
  log: (msg: string) => void = console.log,
  turn: number = 0,
  now: Date = new Date()
): Promise<SeedSovereignBondInstrumentsResult> {
  let countriesSeeded = 0;
  let bondsInserted = 0;
  let totalFaceIssued = 0;
  // Every country's tranches go in as one insert at the end. Per-country logs
  // below are unchanged and still emit in COUNTRY_ORDER, which the seed
  // profiler's repeated-log-line detector parses.
  const staged: Omit<Bond, "_id">[] = [];

  // Four preloads replace four reads per country. The corporation lookup is
  // deliberately NOT fully preloaded — see loadPrimaryNationalCorporations.
  const budgetIds = COUNTRY_ORDER.map((c) => getNationalBudgetId(c));
  const [budgetRows, bankRows, bondRows, primaryCorporations] = await Promise.all([
    federalBudgetCollection(db)
      .find({ _id: { $in: budgetIds } } as Record<string, unknown>)
      .toArray(),
    centralBanksCollection(db)
      .find({ _id: { $in: COUNTRY_ORDER.map((c) => getBankId(c)) } } as Record<string, unknown>)
      .toArray(),
    bondsCollection(db)
      .find({
        issuerType: "sovereign",
        countryId: { $in: [...COUNTRY_ORDER] },
        matured: false,
        defaulted: false,
      })
      .toArray(),
    loadPrimaryNationalCorporations(db),
  ]);
  const budgetsById = new Map(budgetRows.map((b) => [String(b._id), b]));
  const banksById = new Map(bankRows.map((b) => [String(b._id), b]));
  // Only summed below, so grouping order cannot affect the result. `countryId`
  // is optional on Bond; the $in above already excludes unset ones, and the
  // per-country query it replaced never matched them either, so skipping keeps
  // the coverage sums identical rather than folding stray bonds into a country.
  const coveredByCountry = new Map<string, number>();
  const couponsByCountry = new Map<string, number>();
  for (const bond of bondRows) {
    if (!bond.countryId) continue;
    coveredByCountry.set(
      bond.countryId,
      (coveredByCountry.get(bond.countryId) ?? 0) + (bond.totalIssued ?? 0)
    );
    couponsByCountry.set(
      bond.countryId,
      (couponsByCountry.get(bond.countryId) ?? 0) + (bond.totalIssued * bond.couponRate) / 100
    );
  }

  for (const countryId of COUNTRY_ORDER) {
    const budget = budgetsById.get(getNationalBudgetId(countryId)) ?? null;
    if (!budget) continue;

    const principal = budget.debt?.principal ?? 0;
    if (principal < BOND_UNIT_FACE_VALUE) continue;

    const covered = coveredByCountry.get(countryId) ?? 0;
    const gap =
      Math.floor(Math.max(0, principal - covered) / BOND_UNIT_FACE_VALUE) * BOND_UNIT_FACE_VALUE;
    if (gap < BOND_UNIT_FACE_VALUE) continue;

    // Resolved only for countries that actually issue. The old code paid for
    // this on every country, including the ones the two gates above skip.
    const centralBank = banksById.get(getBankId(countryId)) ?? null;
    const countryCorporation =
      primaryCorporations.get(countryId) ?? (await findAnyNationalCorporation(db, countryId));

    const primeRate = getOpeningPolicyRate(
      countryId,
      budget.fiscalYear,
      centralBank?.primeRate ?? getCountryConfig(countryId).centralBank.defaultPrimeRate
    );
    const corporationId = countryCorporation?._id ?? new ObjectId();
    const issuerName = countryCorporation?.name ?? getSovereignIssuerName(countryId);
    // The seeded budget row carries the preset-correct code (EUR for 2027
    // euro members); it wins over the era-blind map fallback.
    const currencyCode = resolveCountryCurrencyCode({
      countryId,
      currencyCode: budget.currencyCode,
    });

    const bondDocs: Omit<Bond, "_id">[] = [];
    const stockCoupon = openingStockCoupon({
      countryId,
      fiscalYear: budget.fiscalYear,
      averageRate: budget.debt?.interestRate,
      annualInterest: budget.spending?.debtInterest,
      uncoveredPrincipal: gap,
      coveredCoupons: couponsByCountry.get(countryId) ?? 0,
    });
    const openingCohorts = planOpeningSovereignMaturityCohorts({
      totalFace: gap,
      faceValue: BOND_UNIT_FACE_VALUE,
      distribution: SOVEREIGN_RECONCILE_DISTRIBUTION,
    });
    for (const cohort of openingCohorts) {
      const maturityTurns = cohort.maturityTurns;
      const trancheAmount = cohort.amount;
      const totalUnits = Math.floor(trancheAmount / BOND_UNIT_FACE_VALUE);
      // The 1991 and US 2027 opening stocks retain authored debt service.
      // New auctions still use the prevailing policy rate and credit spread.
      const couponRate =
        stockCoupon ??
        getSovereignCouponRate(
          primeRate,
          maturityTurns,
          0,
          sovereignCreditSpreadPp(budget.creditRating)
        );

      bondDocs.push({
        issuerType: "sovereign",
        corporationId,
        countryId,
        issuerName,
        faceValue: BOND_UNIT_FACE_VALUE,
        couponRate,
        maturityTurns,
        // This is an established opening stock, not debt created on reset day.
        // Historical issue turns preserve the contractual tenor while the
        // remaining maturity is distributed across quarterly cohorts.
        issuedAtTurn: turn + cohort.issuedAtOffset,
        maturityTurn: turn + cohort.maturityOffset,
        // Historic coupons remain fixed. Price them at prevailing yields so
        // cheap new borrowing cannot buy old high-coupon paper below fair value.
        marketPrice:
          budget.fiscalYear === 1991 || stockCoupon !== null
            ? calculateBondMarketPrice(
                couponRate,
                getSovereignCouponRate(
                  primeRate,
                  maturityTurns,
                  0,
                  sovereignCreditSpreadPp(budget.creditRating)
                ),
                cohort.maturityOffset,
                false
              )
            : 1.0,
        totalIssued: trancheAmount,
        publicFloat: totalUnits,
        holders: [],
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
        restructureHaircutPercent: null,
        restructureExtendedMaturityTurn: null,
        originalMaturityTurn: null,
        originalTotalIssued: null,
        // Stamped reconcile so the quarterly scheduler's same-turn dedup never
        // mistakes these seed instruments for a regular deficit issuance.
        reconcile: true,
        currencyCode,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (bondDocs.length === 0) continue;

    staged.push(...bondDocs);
    const issued = bondDocs.reduce((sum, b) => sum + b.totalIssued, 0);
    countriesSeeded++;
    bondsInserted += bondDocs.length;
    totalFaceIssued += issued;
    log(
      `Sovereign bonds: ${countryId} — ${bondDocs.length} tranche(s) covering ${issued.toLocaleString()} of ${principal.toLocaleString()} principal`
    );
  }

  if (staged.length > 0) {
    await bondsCollection<Omit<Bond, "_id">>(db).insertMany(staged);
  }

  if (countriesSeeded === 0) {
    log("Sovereign bonds: no uncovered principal gaps — nothing inserted");
  } else {
    log(
      `Sovereign bonds: seeded ${bondsInserted} instrument(s) across ${countriesSeeded} countr(y/ies); face ${totalFaceIssued.toLocaleString()}`
    );
  }

  return { countriesSeeded, bondsInserted, totalFaceIssued };
}
