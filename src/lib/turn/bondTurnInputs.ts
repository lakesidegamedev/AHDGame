import { Db, ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { Bond, Corporation } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { decodeBondSnapshots } from "@/lib/db/sectorSnapshot";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { isCorporateBond } from "@/lib/bonds/sovereign";
import { loadConversionQuoteContext } from "@/lib/currency/euro/quotes";
import { euroSettlementRates } from "@/lib/currency/euro/rules";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { runInLanes } from "./settlementLanes";
import { frozenBondTurnInput } from "./frozenBondTurnInput";

const ACTIVE_BOND_PROJECTION = {
  _id: 1,
  issuerType: 1,
  corporationId: 1,
  countryId: 1,
  issuerName: 1,
  couponRate: 1,
  maturityTurn: 1,
  marketPrice: 1,
  issuedAtTurn: 1,
  totalIssued: 1,
  publicFloat: 1,
  centralBankHoldings: 1,
  qeSupportRatio: 1,
  // Maturity claims compare the full original holder array against the live bond.
  holders: 1,
  defaulted: 1,
  matured: 1,
  sovereignMaturityClaim: 1,
  currencyCode: 1,
  restructureHaircutPercent: 1,
  restructureExtendedMaturityTurn: 1,
} satisfies Partial<Record<keyof Bond, 1>>;
const { holders: _holdersProjection, ...ACTIVE_BOND_PROJECTION_WITHOUT_HOLDERS } =
  ACTIVE_BOND_PROJECTION;

export async function loadActiveBondInputs(db: Db, turn: number, fundedCoupons: boolean) {
  const bonds = bondsCollection(db);
  // A full active book usually fits in one reply. The server still
  // splits larger books at its byte limit. Decode before freezing claims.
  const options = { batchSize: 8_000, raw: true };
  if (!fundedCoupons)
    return bonds
      .find({ matured: false }, { projection: ACTIVE_BOND_PROJECTION, ...options })
      .toArray()
      .then(decodeBondSnapshots);
  const needsHolders = (bond: Bond) => bond.issuerType !== "sovereign" || bond.maturityTurn <= turn;
  const futureSovereign = (bond: Bond) =>
    bond.issuerType === "sovereign" && bond.maturityTurn > turn;
  if (!(db instanceof Db)) {
    const rows = await bonds
      .find({ matured: false }, { projection: ACTIVE_BOND_PROJECTION })
      .toArray();
    return [
      ...rows.filter(needsHolders),
      ...rows.filter(futureSovereign).map((bond) => ({ ...bond, holders: [] })),
    ];
  }
  const rows = await bonds
    .aggregate<Bond>(
      [
        { $match: { matured: false } },
        {
          $project: {
            ...ACTIVE_BOND_PROJECTION_WITHOUT_HOLDERS,
            holders: {
              $cond: [
                { $and: [{ $eq: ["$issuerType", "sovereign"] }, { $gt: ["$maturityTurn", turn] }] },
                [],
                "$holders",
              ],
            },
          },
        },
      ],
      options
    )
    .toArray()
    .then(decodeBondSnapshots);
  return [...rows.filter(needsHolders), ...rows.filter(futureSovereign)];
}

export async function loadBondCorporations(tx: Db, bonds: readonly Bond[]) {
  const allCorpIds = new Set(
    bonds.filter(isCorporateBond).map((bond) => bond.corporationId.toString())
  );
  for (const bond of bonds)
    for (const holder of bond.holders)
      if (holder.corporationId) allCorpIds.add(String(holder.corporationId));
  return allCorpIds.size === 0
    ? []
    : corporationsCollection(tx)
        .find(
          { _id: { $in: [...allCorpIds].map((id) => new ObjectId(id)) } },
          {
            projection: {
              countryId: 1,
              countryOwnerId: 1,
              liquidCurrencyCode: 1,
              liquidCapital: 1,
              sharePrice: 1,
              totalShares: 1,
              bondDefaultCreditPenaltyUntilTurn: 1,
              operatingCashArrearsByCurrency: 1,
              federalTaxArrearsAnchorByCountry: 1,
              userId: 1,
              name: 1,
              sequentialId: 1,
              // Maturity and coupons route bank prop-book money by charter status and currency.
              bankCharter: 1,
            } satisfies Partial<Record<keyof Corporation, 1>>,
          }
        )
        .toArray();
}

export async function publishBondMarketUpdates(db: Db, ops: AnyBulkWriteOperation<Bond>[]) {
  const chunks = Array.from({ length: Math.ceil(ops.length / 1_000) }, (_, index) =>
    ops.slice(index * 1_000, (index + 1) * 1_000)
  );
  await runInLanes(chunks, 12, async (chunk) => {
    await bondsCollection(db).bulkWrite(chunk, { ordered: false });
  });
}

export async function loadFrozenBondQuotes(
  db: Db,
  turn: number,
  worldId: string,
  forexEnabled: boolean,
  union: Parameters<typeof loadConversionQuoteContext>[1]
) {
  const quoteContext = forexEnabled ? await loadConversionQuoteContext(db, union) : undefined;
  const rates = quoteContext
    ? euroSettlementRates(
        quoteContext.union,
        Object.fromEntries(
          [...quoteContext.quotes].map(([currency, quote]) => [currency, quote.rate])
        )
      )
    : await loadFxRatesByCurrency(db);
  if (quoteContext?.union && !rates.has(quoteContext.union.anchorCurrency)) {
    throw new Error("Bond settlement requires the common monetary anchor quote.");
  }
  if (!rates.has("USD")) rates.set("USD", 1);

  type PricingRow = {
    currency?: CurrencyCode;
    rate?: number;
    strength?: number;
    rates?: Array<{ currency: CurrencyCode; rate: number }>;
    spreads?: Array<{ currency: CurrencyCode; strength?: number }>;
  };
  const frozen = await frozenBondTurnInput<PricingRow>(
    db,
    "rates",
    turn,
    async () => [
      {
        rates: [...rates].map(([currency, rate]) => ({ currency, rate })),
        spreads: [...(quoteContext?.quotes ?? [])].map(([currency, quote]) => ({
          currency,
          strength: quote.forexSpreadStrength,
        })),
      },
    ],
    worldId
  );
  const frozenRates =
    frozen[0]?.rates ??
    frozen.flatMap((row) =>
      row.currency && row.rate !== undefined ? [{ currency: row.currency, rate: row.rate }] : []
    );
  const frozenSpreads = frozen[0]?.rates
    ? (frozen[0].spreads ?? [])
    : await frozenBondTurnInput(
        db,
        "spreads",
        turn,
        async () =>
          [...(quoteContext?.quotes ?? [])].map(([currency, quote]) => ({
            currency,
            strength: quote.forexSpreadStrength,
          })),
        worldId
      );
  return {
    quoteContext,
    fxByCurrency: new Map(frozenRates.map(({ currency, rate }) => [currency, rate])),
    spreadStrengths: Object.fromEntries(
      frozenSpreads.map(({ currency, strength }) => [currency, strength])
    ),
  };
}
