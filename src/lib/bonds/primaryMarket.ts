import type { CorporatePlacement } from "./corporatePlacementWave";
import { emitTx } from "@/lib/financialTxLog/emit";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/**
 * Primary bond market: the pool underwrites new issues with real cash.
 *
 * The currency's bond market pool buys what it can afford and wants; the
 * issuer is credited for exactly those units. The rest sits on the bond as
 * `unsoldUnits` and places turn by turn as pool cash allows
 * (`placeUnsoldBondUnits`), at the pool's ask. Unsold units are not debt: no
 * coupon, not in `totalIssued`.
 *
 * Sovereign shortfalls feed the sovereign-default auction classifier through
 * `FederalBudget.lastPrimaryFillRatio`. An autonomous central bank monetizes a
 * bounded part of the shortfall; a player-run one is told and left to act.
 */

import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type { CreditRating, CentralBank } from "@/lib/db/types/centralBank";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { BOND_MARKET_POOLS_COLLECTION } from "@/lib/db/types/bondMarketPool";
import { BASE_DEMAND } from "@/lib/sovereignDefault/constants";
import { loadLockedSovereignBudgets } from "@/lib/sovereignDefault/marketAccessRead";
import { isSovereignMarketLocked } from "@/lib/sovereignDefault/rules/marketAccess";
import {
  BOND_POOL_M2_SHARE,
  bondPoolCurrency,
  debitBondPoolGated,
  loadBondQuote,
  advanceBondPoolSnapshot,
  type BondPoolQuoteSnapshot,
} from "@/lib/bonds/marketPool";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  resolveCorpLiquidCurrencyCode,
  loadFxRatesByCurrency,
  fxRateForCorpFromMap,
} from "@/lib/currency/corporationCapital";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import {
  refreshSovereignDebtTerms,
  refreshSovereignDebtTermsBatch,
} from "@/lib/bonds/sovereignDebtHelpers";
import { poolLiquidityAllocation } from "@/lib/moneySupply/rules/poolTarget";
import {
  buildSovereignPrimaryTransition,
  commitSovereignPrimary,
  type PrimaryAccountingContext,
  poolCashPerFace,
  existingPrimarySettlementKeys,
  loadPrimaryAccounting,
  primarySettlementExists,
} from "./sovereignPrimarySettlement";
import { treasuryAdvanceMoneyDelta } from "@/lib/moneySupply/rules/assemble";
import { ObjectId as MongoObjectId } from "mongodb";
import { settlePrimaryUnderwritingFill } from "@/lib/banking/underwritingSettlement";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { runInLanes } from "@/lib/turn/settlementLanes";

/** Share of the pool's cash one corporate issue may take at issuance. */
export const CORPORATE_PRIMARY_COMMIT_SHARE = 0.2;
/** Share of the pool's cash one quarterly sovereign auction may take. */
export const SOVEREIGN_PRIMARY_COMMIT_SHARE = 0.9;
/** Appetite floor: even a shunned sovereign finds some buyers. */
const SOVEREIGN_PRIMARY_MIN_APPETITE_FACTOR = 0.1;
/** Per-turn placement cap for unsold units, as a share of the requested size. */
export const UNSOLD_PLACEMENT_SHARE_PER_TURN = 0.02;
/** Share of the pool's spendable cash one turn of placement may use, across all bonds in the currency. */
const UNSOLD_PLACEMENT_CASH_SHARE_PER_TURN = 0.1;
/** Share of the attainable cash target reserved for auctions and trading. */
const UNSOLD_PLACEMENT_RESERVE_SHARE = 0.5;

/** Cash a pool may spend on placing unsold units this turn. */
export function unsoldPlacementBudget(
  cashLocal: number,
  targetCashLocal: number,
  reserveForRollover = false
): number {
  const cash = Number.isFinite(cashLocal) && cashLocal > 0 ? cashLocal : 0;
  const target = Number.isFinite(targetCashLocal) && targetCashLocal > 0 ? targetCashLocal : 0;
  const reserveBase = reserveForRollover ? target : Math.min(cash, target);
  return (
    Math.max(0, cash - reserveBase * UNSOLD_PLACEMENT_RESERVE_SHARE) *
    UNSOLD_PLACEMENT_CASH_SHARE_PER_TURN
  );
}
/** Autonomous central bank monetization of a sovereign shortfall, cap per auction as a share of GDP. */
const SOVEREIGN_MONETIZATION_GDP_CAP = 0.02;

/** How much of a corporate issue the pool will write, by credit tier. */
const CORPORATE_PRIMARY_RATING_FACTOR: Record<CreditRating, number> = {
  AAA: 1,
  AA: 1,
  A: 0.9,
  BBB: 0.75,
  BB: 0.5,
  B: 0.35,
  CCC: 0.2,
};

export interface UnderwritingPlan {
  requestedUnits: number;
  placedUnits: number;
  unsoldUnits: number;
  fillRatio: number;
  capacityLocal: number;
}

function wholeUnits(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Corporate capacity: a slice of the pool's secondary-liquidity cash (the
 * M2-share component, not the sovereign rollover working balance), scaled by
 * the issuer's credit tier. Independent of the issue size, which is why the
 * issuance screen can quote it before the CEO picks a face value.
 */
export function corporateUnderwritingCapacityLocal(input: {
  poolCashLocal: number;
  poolM2Local: number | undefined;
  poolLiquidityTargetLocal?: number;
  rating: CreditRating;
}): number {
  const liquidityCash = Math.min(
    Math.max(0, input.poolCashLocal),
    poolLiquidityAllocation({
      calibratedTarget: input.poolLiquidityTargetLocal,
      m2Local: input.poolM2Local,
      share: BOND_POOL_M2_SHARE,
      fallback: input.poolCashLocal,
    })
  );
  const factor =
    CORPORATE_PRIMARY_RATING_FACTOR[input.rating] ?? CORPORATE_PRIMARY_RATING_FACTOR.CCC;
  return liquidityCash * CORPORATE_PRIMARY_COMMIT_SHARE * factor;
}

export function planCorporateUnderwriting(input: {
  requestedUnits: number;
  poolCashLocal: number;
  poolM2Local: number | undefined;
  poolLiquidityTargetLocal?: number;
  rating: CreditRating;
  pricePerUnitLocal: number;
}): UnderwritingPlan {
  const requested = wholeUnits(input.requestedUnits);
  const capacityLocal = corporateUnderwritingCapacityLocal(input);
  const capacityUnits =
    input.pricePerUnitLocal > 0 ? Math.floor(capacityLocal / input.pricePerUnitLocal) : 0;
  const placed = Math.min(requested, Math.max(0, capacityUnits));
  return {
    requestedUnits: requested,
    placedUnits: placed,
    unsoldUnits: requested - placed,
    fillRatio: requested > 0 ? placed / requested : 1,
    capacityLocal,
  };
}

/**
 * Sovereign capacity: most of the pool's cash (the rollover working balance
 * is there for exactly this), scaled by the demand model's appetite for the
 * issuer relative to its neutral baseline.
 */
export function planSovereignUnderwriting(input: {
  requestedUnits: number;
  poolCashLocal: number;
  appetite: number | undefined;
  pricePerUnitLocal: number;
}): UnderwritingPlan {
  const requested = wholeUnits(input.requestedUnits);
  const appetite = Number.isFinite(input.appetite) ? (input.appetite as number) : BASE_DEMAND;
  const factor = Math.max(
    SOVEREIGN_PRIMARY_MIN_APPETITE_FACTOR,
    Math.min(1, appetite / BASE_DEMAND)
  );
  const capacityLocal = Math.max(0, input.poolCashLocal) * SOVEREIGN_PRIMARY_COMMIT_SHARE * factor;
  const capacityUnits =
    input.pricePerUnitLocal > 0 ? Math.floor(capacityLocal / input.pricePerUnitLocal) : 0;
  const placed = Math.min(requested, Math.max(0, capacityUnits));
  return {
    requestedUnits: requested,
    placedUnits: placed,
    unsoldUnits: requested - placed,
    fillRatio: requested > 0 ? placed / requested : 1,
    capacityLocal,
  };
}

/** Units of a bond's unsold remainder the pool may place this turn, before cash limits. */
export function unsoldPlacementCap(requestedUnits: number, unsoldUnits: number): number {
  const unsold = wholeUnits(unsoldUnits);
  if (unsold <= 0) return 0;
  const cap = Math.max(1, Math.floor(wholeUnits(requestedUnits) * UNSOLD_PLACEMENT_SHARE_PER_TURN));
  return Math.min(unsold, cap);
}

export async function readPoolForPrimary(
  db: Db,
  currency: CurrencyCode
): Promise<Pick<
  BondMarketPool,
  "cashLocal" | "targetCashLocal" | "m2Local" | "appetiteByCountry" | "liquidityTargetLocal"
> | null> {
  const pool = await bondMarketPoolsCollection<BondMarketPool>(db).findOne(
    { _id: currency },
    {
      projection: {
        cashLocal: 1,
        targetCashLocal: 1,
        m2Local: 1,
        appetiteByCountry: 1,
        liquidityTargetLocal: 1,
      },
    }
  );
  return pool ?? null;
}

/**
 * Pay the pool's side of a primary placement. Returns the cash actually
 * debited (zero when the pool could not cover it, in which case the caller
 * places nothing). Par at issuance; the pool's ask for later placements.
 */
export async function debitPoolForPrimary(
  db: Db,
  currency: CurrencyCode,
  units: number,
  pricePerUnitLocal: number,
  now: Date
): Promise<number> {
  const amount = Math.round(units * pricePerUnitLocal * 100) / 100;
  if (!(amount > 0)) return 0;
  const debit = await debitBondPoolGated(db, currency, amount, "issuanceOut", now);
  return debit.ok ? amount : 0;
}

/** Settlement-journal key of one bond's sovereign placement in one turn. */
function sovereignPlacementKey(bondId: ObjectId, turn: number): string {
  return `sovereign-primary:placement:${bondId}:${turn}`;
}

export interface PlacementResult {
  bondsTouched: number;
  unitsPlaced: number;
  corporateProceedsByCorp: Map<string, { local: number; currency: CurrencyCode }>;
  sovereignFaceByCountry: Map<CountryId, { face: number; cashPaid: number; annualCoupon: number }>;
}

type PlacementBudget = { shared: number; sovereign: number };

async function quotePlacement(
  db: Db,
  bond: Bond,
  budget: PlacementBudget,
  pools: ReadonlyMap<CurrencyCode, BondPoolQuoteSnapshot>,
  accounting: PrimaryAccountingContext
) {
  const sovereign = bond.issuerType === "sovereign";
  const spendable = sovereign ? Math.min(budget.shared, budget.sovereign) : budget.shared;
  if (spendable <= 0) return;
  const price = (await loadBondQuote(db, bond, { pools })).askPerUnit;
  if (!(price > 0)) return;
  const cap = unsoldPlacementCap(
    bond.requestedUnits ?? bond.unsoldUnits ?? 0,
    bond.unsoldUnits ?? 0
  );
  const cashPerFace = sovereign ? poolCashPerFace(accounting, bond.countryId) : 1;
  const units = Math.min(cap, Math.floor(spendable / (price * cashPerFace)));
  if (units > 0) return { price, cashPerFace, units };
}

function sovereignPlacement(
  bond: Bond,
  units: number,
  paid: number,
  turn: number,
  currency: CurrencyCode,
  now: Date
) {
  return {
    input: {
      key: sovereignPlacementKey(bond._id, turn),
      countryId: bond.countryId!,
      turn,
      currency,
      budgetId: getNationalBudgetId(bond.countryId!),
      poolCash: paid,
      monetaryCash: 0,
      face: units * BOND_UNIT_FACE_VALUE,
      annualCoupon: (units * BOND_UNIT_FACE_VALUE * (bond.couponRate ?? 0)) / 100,
      now,
    },
    projections: [
      {
        collection: "bonds",
        filter: { _id: bond._id, unsoldUnits: { $gte: units } },
        update: {
          $inc: {
            unsoldUnits: -units,
            publicFloat: units,
            totalIssued: units * BOND_UNIT_FACE_VALUE,
          },
          $set: { updatedAt: now },
        },
        note: "Funded units move from unplaced offer to pool inventory",
      },
    ],
  };
}

async function settleSovereignPlacementWave(
  db: Db,
  bonds: Bond[],
  budget: PlacementBudget,
  pools: Map<CurrencyCode, BondPoolQuoteSnapshot>,
  currency: CurrencyCode,
  accounting: PrimaryAccountingContext,
  turn: number,
  now: Date
) {
  const opening = pools.get(currency);
  if (!opening || bonds.length < 2 || typeof db.client?.startSession !== "function") return;
  const runningBudget = { ...budget };
  const quotes = new Map([[currency, { ...opening }]]);
  const placements: { bond: Bond; units: number; paid: number }[] = [];
  const transitions: ReturnType<typeof buildSovereignPrimaryTransition>[] = [];
  const plan = async (bond: Bond) => {
    const quote = await quotePlacement(db, bond, runningBudget, quotes, accounting);
    if (!quote) return;
    const { units, price, cashPerFace } = quote;
    const paid = Math.round(units * price * cashPerFace * 100) / 100;
    if (!(paid > 0)) return;
    const { input, projections } = sovereignPlacement(bond, units, paid, turn, currency, now);
    const transition = buildSovereignPrimaryTransition(input, projections, accounting);
    transition.legs[0]!.filter = { _id: currency, cashLocal: quotes.get(currency)!.cashLocal };
    transition.projections.find(({ collection }) => collection === "bonds")!.filter = {
      _id: bond._id,
      unsoldUnits: bond.unsoldUnits,
      matured: false,
      defaulted: false,
    };
    placements.push({ bond, units, paid });
    transitions.push(transition);
    advanceBondPoolSnapshot(quotes, currency, -paid);
    runningBudget.shared -= paid;
    runningBudget.sovereign -= paid;
  };
  for (const bond of bonds) await plan(bond);
  const { publishFreshFinanceWave } = await import("@/lib/banking/freshFinanceWave");
  if (await publishFreshFinanceWave(db, transitions)) return placements;
}

/**
 * Per-turn placement of unsold units, one pass over every live bond with an
 * unsold remainder. Spends at most a slice of each pool's cash per turn so a
 * big unplaced issue cannot drain the secondary market. Returns what was
 * placed so the caller can credit the issuers (corporate liquidCapital in the
 * corp's currency, sovereign budget principal) in its own currency-aware way.
 */
export async function placeUnsoldBondUnits(
  db: Db,
  turn: number,
  now: Date,
  faceDue?: ReadonlyMap<string, number>
): Promise<PlacementResult> {
  const result: PlacementResult = {
    bondsTouched: 0,
    unitsPlaced: 0,
    corporateProceedsByCorp: new Map(),
    sovereignFaceByCountry: new Map(),
  };
  const bonds = await bondsCollection(db)
    // Due bonds must retain the holder snapshot that maturity settlement pays.
    .find({
      unsoldUnits: { $gt: 0 },
      maturityTurn: { $gt: turn },
      matured: false,
      defaulted: false,
    })
    .sort({ issuedAtTurn: 1 })
    .toArray();
  const placing = bonds.filter((bond) => (bond.unsoldUnits ?? 0) > 0 && !bond.matured);
  if (placing.length === 0) return result;

  const accounting = await loadPrimaryAccounting(db);
  const placementFx = await loadFxRatesByCurrency(db);
  // Placement settlement keys are per bond per turn, and nothing but this
  // bond's own iteration writes one while the turn runs, so a key absent now
  // stays absent until its bond is reached. One read finds the ones already recorded (a retried turn); only
  // those take the per-key status check, instead of every sovereign bond.
  const sovereignOffers = placing.filter(
    (bond) => bond.issuerType === "sovereign" && bond.countryId
  );
  const [recordedPlacementKeys, lockedIssuers] = await Promise.all([
    existingPrimarySettlementKeys(
      db,
      sovereignOffers.map((bond) => sovereignPlacementKey(bond._id, turn))
    ),
    loadLockedSovereignBudgets(
      db,
      sovereignOffers.map((bond) => getNationalBudgetId(bond.countryId!)),
      turn,
      accounting.treasuryCashLedgerEnabled && faceDue
        ? { faceDue, targets: accounting.resetTreasuryTargets }
        : undefined
    ),
  ]);
  const locked = (bond: Bond) =>
    bond.countryId != null && lockedIssuers.has(getNationalBudgetId(bond.countryId));
  const underwrittenBonds = placing.filter(
    (bond) =>
      bond.issuerType !== "sovereign" && bond.primaryUnderwriting?.instrumentId?.equals(bond._id)
  );
  const bankIds = [
    ...new Map(
      underwrittenBonds.map((bond) => [
        bond.primaryUnderwriting!.bankCorporationId.toHexString(),
        bond.primaryUnderwriting!.bankCorporationId,
      ])
    ).values(),
  ];
  const issuerIds = [
    ...new Map(
      placing
        .filter((bond) => bond.issuerType !== "sovereign")
        .map((bond) => [bond.corporationId.toHexString(), bond.corporationId])
    ).values(),
  ];
  const [banks, issuers] = await Promise.all([
    bankIds.length > 0
      ? corporationsCollection(db)
          .find(
            { _id: { $in: bankIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                bankCharter: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    issuerIds.length > 0
      ? corporationsCollection(db)
          .find(
            { _id: { $in: issuerIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                acquisitionSettlementId: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const bankById = new Map(banks.map((bank) => [bank._id.toHexString(), bank]));
  const issuerById = new Map(issuers.map((issuer) => [issuer._id.toHexString(), issuer]));
  const bondsByCurrency = new Map<CurrencyCode, typeof placing>();
  for (const bond of placing) {
    const currency = bondPoolCurrency(bond);
    const group = bondsByCurrency.get(currency) ?? [];
    group.push(bond);
    bondsByCurrency.set(currency, group);
  }
  const currencies = [...bondsByCurrency.keys()];
  const pools = await bondMarketPoolsCollection<BondMarketPool>(db)
    .find(
      { _id: { $in: currencies } },
      {
        projection: {
          cashLocal: 1,
          targetCashLocal: 1,
          m2Local: 1,
          appetiteByCountry: 1,
          liquidityTargetLocal: 1,
        },
      }
    )
    .toArray();
  const poolsById = new Map(pools.map((pool) => [pool._id, pool]));
  // The pool docs read for the budgets double as the quote snapshot for the
  // pass; each placement's debit is mirrored onto them so later quotes see it.
  const poolByCurrency = new Map<CurrencyCode, BondPoolQuoteSnapshot>();
  const touchedSovereignBudgets = new Set<string>();
  for (const pool of pools) poolByCurrency.set(pool._id, pool);
  await runInLanes(currencies, 8, async (currency) => {
    const pool = poolsById.get(currency);
    const cash = pool?.cashLocal ?? 0;
    const target = pool?.targetCashLocal ?? 0;
    // Keep underfunded sovereign offers from consuming the company's placement window.
    const budget = {
      shared: unsoldPlacementBudget(cash, target),
      sovereign: unsoldPlacementBudget(cash, target, true),
    };
    const record = (bond: Bond, units: number, paid: number) => {
      const country = bond.countryId!;
      touchedSovereignBudgets.add(getNationalBudgetId(country));
      advanceBondPoolSnapshot(poolByCurrency, currency, -paid);
      budget.shared -= paid;
      budget.sovereign -= paid;
      result.bondsTouched++;
      result.unitsPlaced += units;
      const row = result.sovereignFaceByCountry.get(country) ?? {
        face: 0,
        cashPaid: 0,
        annualCoupon: 0,
      };
      const face = units * BOND_UNIT_FACE_VALUE;
      row.face += face;
      row.cashPaid += paid;
      row.annualCoupon += ((bond.couponRate ?? 0) / 100) * face;
      result.sovereignFaceByCountry.set(country, row);
    };
    const currencyBonds = bondsByCurrency.get(currency) ?? [];
    const clean = (bond: Bond) => {
      if (bond.issuerType === "sovereign")
        return bond.countryId &&
          !locked(bond) &&
          !recordedPlacementKeys.has(sovereignPlacementKey(bond._id, turn))
          ? "sovereign"
          : undefined;
      if (bond.primaryUnderwriting?.instrumentId?.equals(bond._id)) return;
      const issuer = issuerById.get(bond.corporationId.toHexString());
      return issuer && !issuer.acquisitionSettlementId ? "corporate" : undefined;
    };
    const tryWave = async (rows: Bond[], kind: "sovereign" | "corporate") => {
      if (kind === "sovereign") {
        const placements = await settleSovereignPlacementWave(
          db,
          rows,
          budget,
          poolByCurrency,
          currency,
          accounting,
          turn,
          now
        );
        if (!placements) return false;
        for (const { bond, units, paid } of placements) record(bond, units, paid);
        return true;
      }
      const opening = poolByCurrency.get(currency);
      if (!opening || typeof db.client?.startSession !== "function") return false;
      const running = { ...budget };
      const pools = new Map([[currency, { ...opening }]]);
      const placements: CorporatePlacement[] = [];
      const plan = async (bond: Bond) => {
        const quote = await quotePlacement(db, bond, running, pools, accounting);
        if (!quote) return;
        const { units, price } = quote;
        const paid = Math.round(units * price * 100) / 100;
        if (!(paid > 0) || paid > pools.get(currency)!.cashLocal) return;
        placements.push({
          bond,
          units,
          paid,
          issuer: issuerById.get(bond.corporationId.toHexString())!,
          openingCash: pools.get(currency)!.cashLocal,
        });
        advanceBondPoolSnapshot(pools, currency, -paid);
        running.shared -= paid;
      };
      for (const bond of rows) await plan(bond);
      const { publishCorporatePlacementWave } = await import("./corporatePlacementWave");
      if (!(await publishCorporatePlacementWave(db, placements, currency, placementFx, turn, now)))
        return false;
      for (const { paid, units } of placements) {
        advanceBondPoolSnapshot(poolByCurrency, currency, -paid);
        budget.shared -= paid;
        result.bondsTouched++;
        result.unitsPlaced += units;
      }
      return true;
    };
    let triedUntil = 0;
    for (let index = 0; index < currencyBonds.length; index++) {
      const bond = currencyBonds[index]!;
      const kind = index >= triedUntil ? clean(bond) : undefined;
      if (kind) {
        const wave = [bond];
        while (
          wave.length < 48 &&
          currencyBonds[index + wave.length] &&
          clean(currencyBonds[index + wave.length]!) === kind
        )
          wave.push(currencyBonds[index + wave.length]!);
        triedUntil = index + wave.length;
        if (wave.length > 1 && (await tryWave(wave, kind))) {
          index = triedUntil - 1;
          continue;
        }
      }
      const sovereign = bond.issuerType === "sovereign";
      if (sovereign && bond.countryId) {
        const key = sovereignPlacementKey(bond._id, turn);
        if (recordedPlacementKeys.has(key) && (await primarySettlementExists(db, key))) continue;
        if (locked(bond)) continue;
      }
      const quote = await quotePlacement(db, bond, budget, poolByCurrency, accounting);
      if (!quote) continue;
      const { price, cashPerFace, units } = quote;

      if (sovereign && bond.countryId) {
        const paid = Math.round(units * price * cashPerFace * 100) / 100;
        if (!(paid > 0)) continue;
        const { input, projections } = sovereignPlacement(bond, units, paid, turn, currency, now);
        await commitSovereignPrimary(db, input, projections, accounting);
        record(bond, units, paid);
        continue;
      }

      const paid = Math.round(units * price * 100) / 100;
      const underwriting = sovereign ? undefined : bond.primaryUnderwriting;
      if (underwriting?.instrumentId?.equals(bond._id)) {
        const bank = bankById.get(underwriting.bankCorporationId.toHexString());
        const issuer = issuerById.get(bond.corporationId.toHexString());
        if (!bank || !issuer) continue;
        const face = units * BOND_UNIT_FACE_VALUE;
        const settlement = await settlePrimaryUnderwritingFill(db, {
          bank,
          issuer,
          issuerCurrencyCode: currency,
          offer: underwriting,
          instrumentId: bond._id,
          grossPlacedLocal: paid,
          turn,
          now,
          poolCollection: BOND_MARKET_POOLS_COLLECTION,
          instrumentProjection: {
            collection: "bonds",
            filter: { _id: bond._id, corporationId: issuer._id, unsoldUnits: { $gte: units } },
            update: {
              $inc: { unsoldUnits: -units, publicFloat: units, totalIssued: face },
              $set: { updatedAt: now },
            },
            note: "Publish bond units only after the primary fill is funded",
          },
        });
        if (settlement.status !== "applied" && settlement.status !== "replayed") continue;
        advanceBondPoolSnapshot(poolByCurrency, currency, -paid);
        budget.shared -= paid;
        result.bondsTouched++;
        result.unitsPlaced += units;
        continue;
      }
      const issuer = issuerById.get(bond.corporationId.toHexString());
      if (!issuer || issuer.acquisitionSettlementId) continue;
      const sourceRate = fxRateForCorpFromMap({ liquidCurrencyCode: currency }, placementFx);
      const recipientCurrency = resolveCorpLiquidCurrencyCode(issuer);
      const recipientRate = fxRateForCorpFromMap(issuer, placementFx);
      const settlement = await withAtomicResult(db, (db) =>
        withTurnValueSettlement(
          db,
          "corporate-bond-placement",
          turn,
          async (db) => {
            const debited = await debitPoolForPrimary(db, currency, units, price, now);
            if (debited <= 0) return { ok: false, paidLocal: 0, unitsPlaced: 0 };
            const claim = await bondsCollection(db).updateOne(
              {
                _id: bond._id,
                // The quote and credit are for this issuer. Takeover may have moved the bond.
                corporationId: issuer._id,
                unsoldUnits: bond.unsoldUnits,
                sovereignMaturityClaim: { $exists: false },
                matured: false,
                defaulted: false,
              },
              {
                $inc: {
                  unsoldUnits: -units,
                  publicFloat: units,
                  totalIssued: units * BOND_UNIT_FACE_VALUE,
                },
                $set: { updatedAt: now },
              }
            );
            if (claim.modifiedCount !== 1) return { ok: false, paidLocal: 0, unitsPlaced: 0 };
            const local = anchorToCorpCapital(
              debited / sourceRate,
              recipientCurrency,
              recipientRate
            );
            const credit = await corporationsCollection(db).updateOne(
              {
                _id: issuer._id,
                acquisitionSettlementId: { $exists: false },
                liquidCurrencyCode: issuer.liquidCurrencyCode,
                countryId: issuer.countryId,
              },
              { $inc: { liquidCapital: local }, $set: { updatedAt: now } }
            );
            if (credit.matchedCount !== 1)
              throw new Error("Primary bond issuer changed during placement");
            await emitTx(db, {
              type: "bond_issuance",
              turn,
              createdAt: now,
              subjectType: "corporation",
              subjectId: issuer._id,
              subjectName: issuer.name,
              amount: local,
              currencyCode: recipientCurrency ?? "USD",
              meta: {
                bondId: bond._id.toHexString(),
                units,
                counterparty: "bond_market_pool",
                deferredPlacement: true,
              },
            });
            return { ok: true, paidLocal: debited, unitsPlaced: units };
          },
          { sourceKey: `${bond._id.toHexString()}:${turn}` }
        )
      );
      if (!settlement.ok) continue;
      advanceBondPoolSnapshot(poolByCurrency, currency, -settlement.paidLocal);
      budget.shared -= settlement.paidLocal;
      result.bondsTouched++;
      result.unitsPlaced += settlement.unitsPlaced;
    }
  });
  if (touchedSovereignBudgets.size === 1)
    await refreshSovereignDebtTerms(db, [...touchedSovereignBudgets][0]!, turn);
  else await refreshSovereignDebtTermsBatch(db, [...touchedSovereignBudgets], turn);
  return result;
}

export interface MonetizationPlan {
  units: number;
  considerationLocal: number;
}

/** How many unsold units an autonomous central bank takes onto its own book. */
export function planSovereignMonetization(input: {
  unsoldUnits: number;
  gdpLocal: number;
  pricePerUnitLocal: number;
}): MonetizationPlan {
  const unsold = wholeUnits(input.unsoldUnits);
  if (unsold <= 0 || !(input.pricePerUnitLocal > 0) || !(input.gdpLocal > 0)) {
    return { units: 0, considerationLocal: 0 };
  }
  const capUnits = Math.floor(
    (input.gdpLocal * SOVEREIGN_MONETIZATION_GDP_CAP) / input.pricePerUnitLocal
  );
  const units = Math.min(unsold, Math.max(0, capUnits));
  return { units, considerationLocal: Math.round(units * input.pricePerUnitLocal * 100) / 100 };
}

/**
 * An autonomous central bank buys unsold sovereign units straight onto its
 * balance sheet at par, creating deposits the same way QE does. The units
 * become real debt (`totalIssued`) held by the bank (`centralBankHoldings`).
 */
export async function monetizeUnsoldSovereignUnits(
  db: Db,
  args: {
    bondId: ObjectId;
    bank: Pick<CentralBank, "_id">;
    units: number;
    considerationLocal: number;
    turn: number;
    now: Date;
  }
): Promise<boolean> {
  if (args.units <= 0) return false;
  const key = sovereignPlacementKey(args.bondId, args.turn);
  if (await primarySettlementExists(db, key)) return true;
  const bond = await bondsCollection(db).findOne({ _id: args.bondId });
  if (!bond?.countryId || bond.defaulted || bond.matured || args.units > (bond.unsoldUnits ?? 0))
    return false;
  const currency = bondPoolCurrency(bond);
  const face = args.units * BOND_UNIT_FACE_VALUE;
  const accounting = await loadPrimaryAccounting(db);
  // Funded Treasury cash forbids minting; the units stay unsold.
  if (accounting.treasuryCashLedgerEnabled) return false;
  const budget = await federalBudgetCollection(db).findOne(
    { _id: getNationalBudgetId(bond.countryId) },
    { projection: { treasuryBalance: 1, marketAccessLockedUntilTurn: 1 } }
  );
  if (!budget || isSovereignMarketLocked(budget.marketAccessLockedUntilTurn, args.turn))
    return false;
  await commitSovereignPrimary(
    db,
    {
      key,
      countryId: bond.countryId,
      turn: args.turn,
      currency,
      budgetId: getNationalBudgetId(bond.countryId),
      poolCash: 0,
      monetaryCash: args.considerationLocal,
      centralBankId: args.bank._id,
      face,
      annualCoupon: (face * (bond.couponRate ?? 0)) / 100,
      now: args.now,
    },
    [
      {
        collection: "bonds",
        filter: {
          _id: bond._id,
          unsoldUnits: { $gte: args.units },
          sovereignMaturityClaim: { $exists: false },
        },
        update: {
          $inc: { unsoldUnits: -args.units, centralBankHoldings: args.units, totalIssued: face },
          $set: {
            qeSupportRatio:
              ((bond.centralBankHoldings ?? 0) + args.units) /
              Math.max(1, (bond.totalIssued + face) / BOND_UNIT_FACE_VALUE),
            updatedAt: args.now,
          },
        },
        note: "Central-bank ownership of funded sovereign units",
      },
      {
        collection: "centralBanks",
        filter: { _id: args.bank._id },
        update: {
          $push: {
            monetaryOperations: {
              $each: [
                {
                  type: "qe",
                  turn: args.turn,
                  amount: args.considerationLocal,
                  moneySupplyDelta: treasuryAdvanceMoneyDelta(
                    budget.treasuryBalance,
                    args.considerationLocal
                  ),
                  reserveDelta: 0,
                  bondId: args.bondId.toString(),
                  units: args.units,
                  actorName: "Autonomous chair",
                  reason: "Primary auction funding credited to issuer treasury",
                  createdAt: args.now,
                },
              ],
              $slice: -100,
            },
          },
        },
        note: "Monetary financing receipt",
      },
    ],
    accounting
  );
  await refreshSovereignDebtTerms(db, getNationalBudgetId(bond.countryId), args.turn);
  return true;
}

/**
 * Credit issuers for units the pool placed this turn: corporate liquidCapital
 * in the corp's own currency (through anchor), sovereign budget principal and
 * interest line through the same adjustment issuance uses.
 */
export async function settlePlacementProceeds(
  db: Db,
  placement: PlacementResult,
  fxByCurrency: Map<string, number>,
  now: Date
): Promise<void> {
  const proceeds = [...placement.corporateProceedsByCorp].filter(([, row]) => row.local > 0);
  if (proceeds.length === 0) return;
  const corporations = corporationsCollection<{
    _id: ObjectId;
    liquidCurrencyCode?: string;
    countryId?: string;
  }>(db);
  const issuers = await corporations
    .find(
      { _id: { $in: proceeds.map(([id]) => new MongoObjectId(id)) } },
      { projection: { liquidCurrencyCode: 1, countryId: 1 } }
    )
    .toArray();
  const byId = new Map(issuers.map((corp) => [corp._id.toHexString(), corp]));
  const updates: AnyBulkWriteOperation<Corporation>[] = [];
  for (const [corpIdStr, row] of proceeds) {
    const corp = byId.get(new MongoObjectId(corpIdStr).toHexString());
    if (!corp) continue;
    const bondRate = fxByCurrency.get(row.currency) ?? 1;
    const anchor = corpCapitalToAnchor(row.local, row.currency, bondRate);
    const corpCurrency = resolveCorpLiquidCurrencyCode(corp as never);
    const corpRate = corpCurrency ? (fxByCurrency.get(corpCurrency) ?? 1) : 1;
    const local = anchorToCorpCapital(anchor, corpCurrency, corpRate);
    if (!(local > 0)) continue;
    updates.push({
      updateOne: {
        filter: { _id: corp._id },
        update: { $inc: { liquidCapital: local }, $set: { updatedAt: now } },
      },
    });
  }
  if (updates.length) await corporationsCollection(db).bulkWrite(updates);
  // Sovereign proceeds and obligations already settled atomically with units.
}
