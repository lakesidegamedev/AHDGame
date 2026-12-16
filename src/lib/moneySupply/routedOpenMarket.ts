import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { MonetaryOperationRecord } from "@/lib/db/types/moneySupply";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import {
  routeOpenMarketOrder,
  type MaturityBucket,
  type RoutableSovereignBond,
} from "@/lib/moneySupply/rules/openMarketRouter";
import {
  executeJournaledMonetaryOperation,
  MonetaryOperationRejected,
} from "./monetaryOperationJournal";

export interface RoutedOpenMarketInput {
  countryId: CountryId;
  operationId: string;
  bypassCooldown?: boolean;
  type: "qe" | "qt";
  amount: number;
  maturityBucket: MaturityBucket;
  turn: number;
  actorName: string;
  actorClass?: "player" | "admin" | "npp" | "system";
  reason?: string;
}

/**
 * Route a dollar-target QE or QT order across eligible sovereign bonds in a
 * maturity bucket and execute each leg through the monetary settlement journal.
 */
export async function executeRoutedOpenMarketOperation(
  db: Db,
  input: RoutedOpenMarketInput,
  cooldownTurns: number
): Promise<MonetaryOperationRecord> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new MonetaryOperationRejected("Operation amount must be positive");
  }

  const rawBonds = await bondsCollection<
    Pick<
      Bond,
      | "_id"
      | "couponRate"
      | "maturityTurn"
      | "marketPrice"
      | "publicFloat"
      | "centralBankHoldings"
      | "totalIssued"
      | "qeSupportRatio"
      | "currencyCode"
    >
  >(db)
    .find(
      {
        issuerType: "sovereign",
        countryId: input.countryId,
        matured: false,
        defaulted: false,
      },
      {
        projection: {
          _id: 1,
          couponRate: 1,
          maturityTurn: 1,
          marketPrice: 1,
          publicFloat: 1,
          centralBankHoldings: 1,
          totalIssued: 1,
          qeSupportRatio: 1,
          currencyCode: 1,
        },
      }
    )
    .toArray();

  const currency = (rawBonds[0]?.currencyCode ??
    COUNTRY_CURRENCY_MAP[input.countryId]) as CurrencyCode;
  const pool =
    input.type === "qt"
      ? await bondMarketPoolsCollection<{ _id: string; cashLocal?: number }>(db).findOne(
          { _id: currency },
          { projection: { cashLocal: 1 } }
        )
      : null;

  const routable: RoutableSovereignBond[] = rawBonds.map((b) => ({
    _id: b._id.toString(),
    couponRate: b.couponRate,
    maturityTurn: b.maturityTurn,
    marketPrice: b.marketPrice,
    publicFloat: b.publicFloat,
    centralBankHoldings: b.centralBankHoldings ?? 0,
    totalIssued: b.totalIssued,
    qeSupportRatio: b.qeSupportRatio ?? 0,
  }));

  const plan = routeOpenMarketOrder({
    operation: input.type,
    targetAmount: input.amount,
    bucket: input.maturityBucket,
    currentTurn: input.turn,
    bonds: routable,
    ...(input.type === "qt" && pool ? { maxPoolConsideration: pool.cashLocal ?? 0 } : {}),
  });

  if (plan.legs.length === 0) {
    throw new MonetaryOperationRejected(
      input.type === "qe"
        ? `No sovereign bond float available in the ${input.maturityBucket} maturity bucket`
        : `No central-bank sovereign holdings available to sell in the ${input.maturityBucket} maturity bucket`
    );
  }

  let totalAmount = 0;
  let totalMoneySupplyDelta = 0;
  let totalReserveDelta = 0;
  let totalUnits = 0;
  let executedLegs = 0;
  const baseId = input.operationId || new ObjectId().toHexString();
  const reasonSuffix = input.reason
    ? `${input.reason} [${input.maturityBucket} curve]`
    : `Auto-routed ${input.maturityBucket} maturity bucket`;

  for (let i = 0; i < plan.legs.length; i++) {
    const leg = plan.legs[i];
    const legOpId = plan.legs.length === 1 ? baseId : `${baseId}_l${i}`.slice(0, 128);
    const result = await executeJournaledMonetaryOperation(
      db,
      {
        countryId: input.countryId,
        operationId: legOpId,
        bypassCooldown: input.bypassCooldown || i > 0,
        type: input.type,
        turn: input.turn,
        actorName: input.actorName,
        actorClass: input.actorClass,
        reason: reasonSuffix,
        bondId: leg.bondId,
        units: leg.units,
      },
      cooldownTurns
    );
    totalAmount = Math.round((totalAmount + result.amount) * 100) / 100;
    totalMoneySupplyDelta =
      Math.round((totalMoneySupplyDelta + result.moneySupplyDelta) * 100) / 100;
    totalReserveDelta = Math.round((totalReserveDelta + result.reserveDelta) * 100) / 100;
    totalUnits += result.units ?? leg.units;
    executedLegs += 1;
  }

  return {
    type: input.type,
    turn: input.turn,
    amount: totalAmount,
    moneySupplyDelta: totalMoneySupplyDelta,
    reserveDelta: totalReserveDelta,
    units: totalUnits,
    maturityBucket: input.maturityBucket,
    legsCount: executedLegs,
    actorName: input.actorName,
    reason: input.reason,
    createdAt: new Date(),
  };
}
