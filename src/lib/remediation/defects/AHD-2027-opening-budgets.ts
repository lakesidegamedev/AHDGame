// 2027 openings that spent far past their receipts: opening debt carried the
// yield on new borrowing, countries without a law book (Ukraine, Iran, South
// Africa, India, Australia) opened on spending their receipts never covered, and US program costs already contained the state grants.
//
// Sold bonds keep their coupon: only the unsold part of a series is repriced.
// A world past its second year is refused, its governments have planned around
// the figures they were given.

import { ObjectId, type Db } from "mongodb";
import { getNationalBudgetId, getSovereignCouponRate } from "@/lib/bonds/sovereign";
import { sovereignCreditSpreadPp } from "@/lib/bonds/rules/sovereignCreditSpread";
import { fittedLawTypes, netGrantsFromProgramBook } from "@/lib/budget/openingProgramFit";
import { refreshNationalBudgetRevenue } from "@/lib/budget/revenue";
import { getBankId } from "@/lib/centralBank/helpers";
import { calculateBondMarketPrice } from "@/lib/constants/bonds";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import type { Bond } from "@/lib/db/types/bond";
import { getNationalBudgetSeedConfigsForPreset } from "@/lib/seeds/reference/budgets";
import { MAX_OPENING_DEFICIT_GDP_SHARE_2027 } from "@/lib/seeds/reference/rules/capOpeningDeficit";
import type { Defect, DetectResult, HealPlan, HealResult, VerifyResult } from "../types";

const PRESET = "2027-default";
const MAX_WORLD_AGE_TURNS = TURNS_PER_YEAR * 2;
/** Coupon points above the authored rate that count as mispriced. */
const COUPON_TOLERANCE_PP = 0.05;
/** A deficit under this is inside what the opening cap leaves behind. */
const REFIT_ABOVE_DEFICIT_GDP_SHARE = MAX_OPENING_DEFICIT_GDP_SHARE_2027 + 0.01;
/** Countries with no law that could bring spending back to receipts. */
const REFITTED_SPENDING: readonly CountryId[] = ["UKR", "IR", "ZA", "IN", "AU"];
const REPRICED_DEBT: readonly CountryId[] = ["GR", ...REFITTED_SPENDING];
const NETTED_GRANTS = "US" as const;

interface Findings {
  turn: number;
  bonds: Bond[];
  refitSpending: CountryId[];
  netGrants: boolean;
  notes: string[];
}

const seedConfig = (countryId: CountryId) =>
  getNationalBudgetSeedConfigsForPreset(PRESET).find((c) => c.countryId === countryId);

const authoredCoupon = (countryId: CountryId): number =>
  (seedConfig(countryId)?.debt.interestRate ?? NaN) * 100;

async function scan(db: Db): Promise<Findings> {
  const none = { turn: 0, bonds: [], refitSpending: [], netGrants: false };
  const state = await (await getGameStateCollection(db)).findOne({ _id: "current" });
  if (state?.preset !== PRESET) return { ...none, notes: ["not a 2027 world"] };
  const turn = state.currentTurn ?? 0;
  if (turn > MAX_WORLD_AGE_TURNS)
    return { ...none, notes: ["world is past its second year and keeps its budgets"] };
  const [opening, budgets] = await Promise.all([
    bondsCollection(db)
      .find({
        issuerType: "sovereign",
        countryId: { $in: [...REPRICED_DEBT] },
        reconcile: true,
        issuedAtTurn: { $lte: 0 },
        maturityTurn: { $gt: turn + 1 },
        publicFloat: { $gt: 0 },
        matured: false,
        defaulted: false,
      })
      .toArray(),
    federalBudgetCollection(db)
      .find({
        _id: { $in: [...REFITTED_SPENDING, NETTED_GRANTS].map((id) => getNationalBudgetId(id)) },
      })
      .toArray(),
  ]);
  const budget = (id: CountryId) =>
    budgets.find((b) => String(b._id) === String(getNationalBudgetId(id)));
  const us = budget(NETTED_GRANTS);
  return {
    turn,
    bonds: opening.filter(
      (bond) =>
        !!bond.countryId &&
        !bond.earlyCalledAtTurn &&
        bond.couponRate > authoredCoupon(bond.countryId) + COUPON_TOLERANCE_PP
    ),
    refitSpending: REFITTED_SPENDING.filter((id) => {
      const config = seedConfig(id);
      const live = budget(id);
      return (
        !!config &&
        !!live &&
        -live.surplus > live.gdp * REFIT_ABOVE_DEFICIT_GDP_SHARE &&
        (!sameBook(live.baselineSpendingByCategory, config.baselineSpendingByCategory) ||
          live.baselineStateGrants !== config.baselineStateGrants ||
          live.otherRevenueGdpShareBaseline !== config.otherRevenue / config.gdp)
      );
    }),
    netGrants: !!us?.spending && us.programCostsExcludeGrants !== true,
    notes: [],
  };
}

/** Same authored amounts, whatever order the categories were stored in. */
function sameBook(live: object | undefined, authored: object): boolean {
  const amounts = (book: object) =>
    Object.entries(book)
      .map(([category, amount]) => `${category}:${amount}`)
      .sort()
      .join();
  return !!live && amounts(live) === amounts(authored);
}

const count = (f: Findings): number =>
  f.bonds.length + f.refitSpending.length + (f.netGrants ? 1 : 0);

async function detect(db: Db): Promise<DetectResult> {
  const found = await scan(db);
  return {
    affected: count(found),
    sample: found.bonds.slice(0, 5).map((b) => ({
      countryId: b.countryId,
      couponRate: b.couponRate,
      authored: authoredCoupon(b.countryId!),
    })),
    notes: found.notes,
  };
}

async function plan(db: Db): Promise<HealPlan> {
  const found = await scan(db);
  const laws = found.netGrants
    ? await enactedLawsCollection(db)
        .find({ countryId: NETTED_GRANTS, scope: "national" }, { projection: { _id: 1 } })
        .toArray()
    : [];
  const budgetIds = [
    ...new Set([
      ...found.bonds.map((b) => b.countryId!),
      ...found.refitSpending,
      ...(found.netGrants ? [NETTED_GRANTS] : []),
    ]),
  ].map((id) => getNationalBudgetId(id));
  return {
    affected: count(found),
    touched: [
      { collection: "bonds", ids: found.bonds.map((b) => String(b._id)) },
      { collection: "federalBudget", ids: budgetIds },
      { collection: "enactedLaws", ids: laws.map((law) => String(law._id)) },
      {
        collection: "legislationTypes",
        ids: found.netGrants ? fittedLawTypes(NETTED_GRANTS).map((law) => law.id) : [],
      },
    ],
    moneyDelta: 0,
    summary: `reprice ${found.bonds.length} opening bond series, refit spending: ${found.refitSpending.join(", ") || "none"}, net US grants: ${found.netGrants}`,
    notes: [...found.notes, "sold bonds keep their coupon; no balance or debt principal moves"],
    payload: {
      bondIds: found.bonds.map((b) => String(b._id)),
      refitSpending: found.refitSpending,
      netGrants: found.netGrants,
    },
  };
}

async function repriceUnsold(db: Db, bonds: readonly Bond[], turn: number): Promise<string[]> {
  const inserted: string[] = [];
  const now = new Date();
  for (const bond of bonds) {
    const countryId = bond.countryId!;
    const [budget, bank] = await Promise.all([
      federalBudgetCollection(db).findOne({ _id: getNationalBudgetId(countryId) }),
      centralBanksCollection(db).findOne({ _id: getBankId(countryId) }),
    ]);
    const marketYield = getSovereignCouponRate(
      bank?.primeRate ?? getCountryConfig(countryId).centralBank.defaultPrimeRate,
      bond.maturityTurns,
      0,
      sovereignCreditSpreadPp(budget?.creditRating)
    );
    const couponRate = authoredCoupon(countryId);
    const repriced: Bond = {
      ...bond,
      _id: new ObjectId(),
      couponRate,
      marketPrice: calculateBondMarketPrice(
        couponRate,
        marketYield,
        bond.maturityTurn - turn,
        false
      ),
      totalIssued: bond.publicFloat * bond.faceValue,
      holders: [],
      updatedAt: now,
    };
    const heldFace = bond.totalIssued - repriced.totalIssued;
    if (heldFace > 0) {
      // Claim the float first: a sale landing between read and write fails the match.
      const claimed = await bondsCollection(db).updateOne(
        { _id: bond._id, publicFloat: bond.publicFloat, totalIssued: bond.totalIssued },
        { $set: { publicFloat: 0, totalIssued: heldFace, updatedAt: now } }
      );
      if (claimed.modifiedCount !== 1) continue;
      await bondsCollection(db).insertOne(repriced);
      inserted.push(String(repriced._id));
    } else {
      await bondsCollection(db).updateOne(
        { _id: bond._id, publicFloat: bond.publicFloat, totalIssued: bond.totalIssued },
        { $set: { couponRate, marketPrice: repriced.marketPrice, updatedAt: now } }
      );
    }
  }
  return inserted;
}

async function apply(db: Db, healPlan: HealPlan): Promise<HealResult> {
  const approved = healPlan.payload as {
    bondIds: string[];
    refitSpending: CountryId[];
    netGrants: boolean;
  };
  const found = await scan(db);
  const ids = new Set(approved.bondIds);
  const bonds = found.bonds.filter((b) => ids.has(String(b._id)));
  const inserted = await repriceUnsold(db, bonds, found.turn);
  const notes = [`${bonds.length} opening bond series repriced`];
  for (const id of found.refitSpending.filter((c) => approved.refitSpending.includes(c))) {
    const config = seedConfig(id)!;
    await federalBudgetCollection(db).updateOne(
      { _id: getNationalBudgetId(id) },
      {
        $set: {
          baselineSpendingByCategory: config.baselineSpendingByCategory,
          baselineStateGrants: config.baselineStateGrants,
          otherRevenueGdpShareBaseline: config.otherRevenue / config.gdp,
        },
      }
    );
    notes.push(`${id}: spending fitted to receipts`);
  }
  if (approved.netGrants && found.netGrants && (await netGrantsFromProgramBook(db, NETTED_GRANTS)))
    notes.push("US: state grants taken out of national program costs");
  await refreshNationalBudgetRevenue(
    db,
    REPRICED_DEBT.map((id) => getNationalBudgetId(id))
  );
  return {
    documentsScanned: count(found),
    documentsUpdated: count(found),
    insertedIds: [{ collection: "bonds", ids: inserted }],
    notes,
  };
}

async function verify(db: Db): Promise<VerifyResult> {
  const found = await scan(db);
  const remaining = count(found);
  return {
    ok: remaining === 0,
    remaining,
    notes: found.notes.length > 0 ? found.notes : ["2027 openings match their authored books"],
  };
}

export const defect: Defect = {
  id: "AHD-2027-opening-budgets",
  title: "2027 openings that spent far past their receipts",
  severity: "P2",
  codeFix: { pr: 10302, mergedTo: "development" },
  seedFix: {
    status: "fixed",
    files: [
      "src/lib/admin/seed/seedSovereignBondInstruments.ts",
      "src/lib/admin/seed/seedPoliticalLegislation.ts",
      "src/lib/seeds/reference/budgets.ts",
    ],
  },
  envs: ["dev", "sandbox", "prod"],
  idempotent: true,
  guards: ["turn-lock-free", "max-affected:200", "money-conserving"],
  detect,
  plan,
  apply,
  verify,
};
