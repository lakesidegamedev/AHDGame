/**
 * Reserves and atomically exchanges eligible public-float debt at par before
 * the funded maturity path pays only the frozen residual cash claim.
 */
import { type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type { FederalBudget } from "@/lib/db/types/budget";
import { BOND_UNIT_FACE_VALUE, type BondMaturityTurns } from "@/lib/db/types/bond";
import { getBankId, resolveDefaultPrimeRate } from "@/lib/centralBank/helpers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { readPoolForPrimary } from "@/lib/bonds/primaryMarket";
import {
  planPublicFloatNovation,
  type PublicFloatNovationPlan,
} from "@/lib/bonds/rules/publicFloatNovation";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { primaryDocumentId } from "./sovereignPrimarySettlement";
import { frozenClaimPoolCashPerFace } from "./sovereignMaturityPayoutTargets";
import { sovereignRolloverBondId, sovereignRolloverBondUpsert } from "./sovereignRolloverBond";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import type { SovereignMaturityWave } from "./sovereignMaturityWave";

type MaturityClaim = NonNullable<Bond["sovereignMaturityClaim"]>;
type Disposition = NonNullable<MaturityClaim["publicFloatDisposition"]>;

const REPLACEMENT_MATURITY: BondMaturityTurns = 48;

/**
 * The disposition a maturity freezes when no pool float is accepted: the whole
 * claim pays cash. Shared so a batched funding turn records the identical field
 * on a bond that carries no pool float at all.
 */
export function refusedPublicFloatDisposition(
  plan: PublicFloatNovationPlan,
  allowNovation: boolean
): {
  mode: "cash";
  status: "refused";
  acceptedUnits: 0;
  refusal: string;
} {
  return {
    mode: "cash",
    status: "refused",
    acceptedUnits: 0,
    refusal: allowNovation
      ? (plan.refusal ?? "invalid_replacement_coupon")
      : "existing_maturity_funding",
  };
}

function nationalBudgetId(countryId: CountryId): string {
  return countryId === COUNTRY_CONFIGS.US.id ? "federal" : countryId;
}

async function freezeDisposition(
  db: Db,
  bond: Bond,
  claim: MaturityClaim,
  turn: number,
  allowNovation: boolean,
  now: Date,
  consolidateReplacement: boolean,
  maturityWave?: SovereignMaturityWave
): Promise<MaturityClaim> {
  if (claim.publicFloatDisposition) return claim;
  const countryId = bond.countryId;
  const preset = await getGameStatePresetOrDefault(db);
  const [pool, centralBank, budget] = await Promise.all([
    maturityWave
      ? (maturityWave.poolByCurrency.get(claim.currencyCode) ?? null)
      : readPoolForPrimary(db, claim.currencyCode),
    countryId && maturityWave
      ? (maturityWave.centralBankById.get(getBankId(countryId, preset)) ?? null)
      : countryId
        ? centralBanksCollection(db).findOne(
            { _id: getBankId(countryId, preset) },
            { projection: { primeRate: 1 } }
          )
        : Promise.resolve(null),
    countryId && maturityWave
      ? (maturityWave.budgetById.get(nationalBudgetId(countryId)) ?? null)
      : countryId
        ? federalBudgetCollection(db).findOne(
            { _id: nationalBudgetId(countryId) },
            { projection: { countryId: 1, currencyCode: 1 } }
          )
        : Promise.resolve(null),
  ]);
  const disposition = buildPublicFloatDisposition(bond, claim, {
    pool,
    centralBank,
    budget,
    turn,
    allowNovation,
    redeem: !!countryId && maturityWave?.cashRedemptionCountries?.has(countryId),
    now,
    consolidateReplacement,
    preset,
  });
  await bondsCollection(db).updateOne(
    {
      _id: bond._id,
      "sovereignMaturityClaim.id": claim.id,
      "sovereignMaturityClaim.publicFloatDisposition": { $exists: false },
    },
    { $set: { "sovereignMaturityClaim.publicFloatDisposition": disposition, updatedAt: now } }
  );
  const saved = await bondsCollection(db).findOne(
    { _id: bond._id },
    { projection: { sovereignMaturityClaim: 1 } }
  );
  const frozen = saved?.sovereignMaturityClaim;
  if (!frozen || frozen.id !== claim.id || !frozen.publicFloatDisposition)
    throw new Error("Sovereign maturity disposition could not be frozen");
  return frozen;
}

function buildPublicFloatDisposition(
  bond: Bond,
  claim: MaturityClaim,
  input: {
    pool?: Pick<BondMarketPool, "appetiteByCountry"> | null;
    centralBank?: { primeRate: number } | null;
    budget?: { countryId?: string; currencyCode?: string } | null;
    turn: number;
    allowNovation: boolean;
    redeem?: boolean;
    now: Date;
    consolidateReplacement: boolean;
    preset?: string;
  }
): Disposition {
  const { pool, centralBank, budget, turn, allowNovation, now, consolidateReplacement, preset } =
    input;
  const countryId = bond.countryId;
  if (input.redeem && allowNovation && claim.sourcePublicFloat > 0) {
    return { mode: "cash", status: "refused", acceptedUnits: 0, refusal: "funded_redemption" };
  }
  const budgetCurrencyCode = countryId
    ? ((budget ? resolveCountryCurrencyCode(budget) : null) ??
      COUNTRY_CURRENCY_MAP[countryId] ??
      null)
    : null;
  const primeRate =
    centralBank?.primeRate ?? (countryId ? resolveDefaultPrimeRate(countryId, preset) : NaN);
  const couponRate = Number.isFinite(primeRate) ? Math.round(primeRate * 100) / 100 : NaN;
  const plan = planPublicFloatNovation({
    sourceUnits: claim.sourcePublicFloat,
    sourceCurrency: claim.currencyCode,
    replacementCurrency: claim.currencyCode,
    sourceFacePerUnitLocal: BOND_UNIT_FACE_VALUE,
    replacementPricePerUnitLocal: BOND_UNIT_FACE_VALUE,
    appetite: countryId ? pool?.appetiteByCountry?.[countryId] : undefined,
    maturityTurns: REPLACEMENT_MATURITY,
    sourceHaircutPercent: bond.restructureHaircutPercent,
  });
  const canNovate =
    allowNovation &&
    plan.acceptedUnits > 0 &&
    plan.acceptedUnits * BOND_UNIT_FACE_VALUE <= bond.totalIssued &&
    Number.isSafeInteger(bond.totalIssued) &&
    Number.isFinite(bond.couponRate) &&
    Number.isFinite(couponRate) &&
    !!bond.countryId &&
    !!bond.issuerName &&
    !!bond.corporationId &&
    !!budget &&
    budget.countryId === countryId &&
    budgetCurrencyCode === claim.currencyCode &&
    (!bond.currencyCode || bond.currencyCode === budgetCurrencyCode);
  return canNovate
    ? {
        mode: "novation",
        status: "reserved",
        acceptedUnits: plan.acceptedUnits,
        sourceCountryId: countryId!,
        sourceIssuerName: bond.issuerName!,
        sourceCorporationId: bond.corporationId!,
        sourceCurrencyCode: bond.currencyCode ?? null,
        sourceTotalIssued: bond.totalIssued,
        sourceCouponRate: bond.couponRate,
        sourceRestructureHaircutPercent: bond.restructureHaircutPercent ?? null,
        budgetId: nationalBudgetId(countryId!),
        budgetCountryId: countryId!,
        budgetCurrencyCode: (budget?.currencyCode as CurrencyCode | undefined) ?? null,
        novationTurn: turn,
        reservedAt: now,
        replacementIssuerName: bond.issuerName!,
        replacementCorporationId: bond.corporationId!,
        replacementCountryId: countryId!,
        replacementBondId: consolidateReplacement
          ? sovereignRolloverBondId({
              countryId: countryId!,
              currencyCode: claim.currencyCode,
              issuerName: bond.issuerName!,
              corporationId: bond.corporationId!,
              couponRate,
              maturityTurns: REPLACEMENT_MATURITY,
              issuedAtTurn: turn,
            })
          : primaryDocumentId(`${claim.id}:public-float-novation`),
        ...(consolidateReplacement ? { replacementConsolidated: true } : {}),
        replacementMaturityTurns: REPLACEMENT_MATURITY,
        replacementCouponRate: couponRate,
        residualAmountLocal: Math.max(
          0,
          claim.amountLocal -
            plan.acceptedUnits * BOND_UNIT_FACE_VALUE * frozenClaimPoolCashPerFace(claim)
        ),
      }
    : refusedPublicFloatDisposition(plan, allowNovation);
}

async function applyDisposition(
  db: Db,
  bond: Bond,
  claim: MaturityClaim,
  client?: import("mongodb").MongoClient,
  verifiedAppliedNovationIds?: ReadonlySet<string>
): Promise<MaturityClaim> {
  const disposition = claim.publicFloatDisposition;
  if (!disposition || disposition.mode !== "novation") return claim;
  if (disposition.status === "applied") {
    if (verifiedAppliedNovationIds?.has(bond._id.toHexString())) return claim;
    const remainingIssued =
      disposition.sourceTotalIssued - disposition.acceptedUnits * BOND_UNIT_FACE_VALUE;
    const remainingFloat = claim.sourcePublicFloat - disposition.acceptedUnits;
    const sourceCurrencyFilter =
      disposition.sourceCurrencyCode === null
        ? { currencyCode: { $exists: false } }
        : { currencyCode: disposition.sourceCurrencyCode };
    const sourceHaircutFilter =
      disposition.sourceRestructureHaircutPercent === null
        ? { restructureHaircutPercent: null }
        : { restructureHaircutPercent: disposition.sourceRestructureHaircutPercent };
    const source = await bondsCollection(db).findOne({
      _id: bond._id,
      issuerType: "sovereign",
      countryId: disposition.sourceCountryId,
      issuerName: disposition.sourceIssuerName,
      corporationId: disposition.sourceCorporationId,
      couponRate: disposition.sourceCouponRate,
      ...sourceCurrencyFilter,
      ...sourceHaircutFilter,
      totalIssued: remainingIssued,
      publicFloat: remainingFloat,
      "sovereignMaturityClaim.id": claim.id,
      "sovereignMaturityClaim.publicFloatDisposition.status": "applied",
    });
    if (!source)
      throw new Error(
        "Applied public-float novation source identity changed before maturity payout"
      );
    return claim;
  }
  if (
    disposition.status !== "reserved" ||
    !disposition.replacementBondId ||
    !Number.isFinite(disposition.replacementCouponRate) ||
    !Number.isSafeInteger(disposition.sourceTotalIssued) ||
    !Number.isFinite(disposition.sourceCouponRate) ||
    !Number.isSafeInteger(disposition.novationTurn) ||
    !(disposition.reservedAt instanceof Date) ||
    !disposition.replacementIssuerName ||
    !disposition.replacementCorporationId ||
    !disposition.replacementCountryId ||
    !disposition.sourceCountryId ||
    !disposition.sourceIssuerName ||
    !disposition.sourceCorporationId ||
    !disposition.budgetId ||
    !disposition.budgetCountryId
  )
    return claim;
  const units = disposition.acceptedUnits;
  const face = units * BOND_UNIT_FACE_VALUE;
  const sourceTotalIssued = disposition.sourceTotalIssued;
  const remainingIssued = sourceTotalIssued - face;
  const remainingFloat = claim.sourcePublicFloat - units;
  if (
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    remainingIssued < 0 ||
    remainingFloat < 0 ||
    remainingIssued % BOND_UNIT_FACE_VALUE !== 0
  )
    throw new Error("Frozen public-float novation exceeds source principal");
  const couponDelta =
    ((disposition.replacementCouponRate - disposition.sourceCouponRate) / 100) * face;
  const replacement: Omit<Bond, "_id"> = {
    issuerType: "sovereign",
    corporationId: disposition.replacementCorporationId,
    countryId: disposition.replacementCountryId,
    issuerName: disposition.replacementIssuerName,
    faceValue: BOND_UNIT_FACE_VALUE,
    couponRate: disposition.replacementCouponRate,
    maturityTurns: disposition.replacementMaturityTurns,
    issuedAtTurn: disposition.novationTurn,
    maturityTurn: disposition.novationTurn + disposition.replacementMaturityTurns,
    marketPrice: 1,
    totalIssued: face,
    publicFloat: units,
    holders: [],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    restructureHaircutPercent: null,
    restructureExtendedMaturityTurn: null,
    originalMaturityTurn: null,
    originalTotalIssued: null,
    currencyCode: claim.currencyCode,
    createdAt: disposition.reservedAt,
    updatedAt: disposition.reservedAt,
  };
  try {
    await runRequiredTransaction(
      async (session) => {
        if (disposition.replacementConsolidated === true) {
          // The issuer's shared rollover bond for the turn: add the units,
          // creating it on the first novation. The source guard below is the
          // one-shot receipt, so a replay aborts before this lands twice.
          const shared = sovereignRolloverBondUpsert(
            {
              countryId: disposition.replacementCountryId,
              currencyCode: claim.currencyCode,
              issuerName: disposition.replacementIssuerName,
              corporationId: disposition.replacementCorporationId,
              couponRate: disposition.replacementCouponRate,
              maturityTurns: disposition.replacementMaturityTurns,
              issuedAtTurn: disposition.novationTurn,
            },
            units,
            disposition.reservedAt
          );
          if (!shared.filter._id.equals(disposition.replacementBondId))
            throw new Error("Consolidated novation replacement identity changed after reservation");
          await bondsCollection(db).updateOne(shared.filter, shared.update, {
            upsert: true,
            session,
          });
        } else {
          const inserted = await bondsCollection(db).insertOne(
            { _id: disposition.replacementBondId!, ...replacement } as Bond,
            {
              session,
            }
          );
          void inserted;
        }
        const sourceUpdate = await bondsCollection(db).updateOne(
          {
            _id: bond._id,
            issuerType: "sovereign",
            maturityTurn: claim.dueTurn,
            countryId: disposition.sourceCountryId,
            issuerName: disposition.sourceIssuerName,
            corporationId: disposition.sourceCorporationId,
            totalIssued: sourceTotalIssued,
            publicFloat: claim.sourcePublicFloat,
            couponRate: disposition.sourceCouponRate,
            ...(disposition.sourceCurrencyCode === null
              ? { currencyCode: { $exists: false } }
              : { currencyCode: disposition.sourceCurrencyCode }),
            ...(disposition.sourceRestructureHaircutPercent === null
              ? { restructureHaircutPercent: null }
              : { restructureHaircutPercent: disposition.sourceRestructureHaircutPercent }),
            "sovereignMaturityClaim.id": claim.id,
            "sovereignMaturityClaim.publicFloatDisposition.status": "reserved",
          },
          {
            $inc: { totalIssued: -face, publicFloat: -units },
            $set: { updatedAt: disposition.reservedAt },
          },
          { session }
        );
        if (sourceUpdate.matchedCount !== 1)
          throw new Error("Sovereign public-float source changed before novation commit");
        const budgetUpdate = await federalBudgetCollection(db).updateOne(
          {
            _id: disposition.budgetId,
            countryId: disposition.budgetCountryId,
            ...(disposition.budgetCurrencyCode === null
              ? { currencyCode: { $exists: false } }
              : { currencyCode: disposition.budgetCurrencyCode }),
          },
          {
            $inc: {
              "spending.debtInterest": couponDelta,
              "spending.total": couponDelta,
              surplus: -couponDelta,
            },
            $set: { updatedAt: disposition.reservedAt },
          },
          { session }
        );
        if (budgetUpdate.matchedCount !== 1)
          throw new Error("Sovereign budget disappeared before public-float novation commit");
        const claimUpdate = await bondsCollection(db).updateOne(
          {
            _id: bond._id,
            "sovereignMaturityClaim.id": claim.id,
            "sovereignMaturityClaim.publicFloatDisposition.status": "reserved",
          },
          {
            $set: {
              "sovereignMaturityClaim.publicFloatDisposition.status": "applied",
              updatedAt: disposition.reservedAt,
            },
          },
          { session }
        );
        if (claimUpdate.matchedCount !== 1)
          throw new Error("Sovereign public-float disposition changed during transaction");
      },
      { client }
    );
  } catch (error) {
    const latest = await bondsCollection(db).findOne(
      { _id: bond._id },
      { projection: { sovereignMaturityClaim: 1 } }
    );
    const latestClaim = latest?.sovereignMaturityClaim;
    if (latestClaim?.id !== claim.id || latestClaim.publicFloatDisposition?.status !== "applied")
      throw error;
  }
  const saved = await bondsCollection(db).findOne(
    { _id: bond._id },
    { projection: { sovereignMaturityClaim: 1 } }
  );
  const applied = saved?.sovereignMaturityClaim;
  if (!applied || applied.id !== claim.id || applied.publicFloatDisposition?.status !== "applied")
    throw new Error("Public-float novation receipt did not publish after settlement");
  return applied;
}

export function sovereignPublicFloatDispositionForWave(
  bond: Bond,
  claim: MaturityClaim,
  turn: number,
  now: Date,
  wave: SovereignMaturityWave
): Disposition {
  const countryId = bond.countryId;
  return buildPublicFloatDisposition(bond, claim, {
    pool: wave.poolByCurrency.get(claim.currencyCode),
    centralBank: countryId ? wave.centralBankById.get(getBankId(countryId)) : undefined,
    budget: countryId ? wave.budgetById.get(nationalBudgetId(countryId)) : undefined,
    turn,
    allowNovation: true,
    redeem: !!countryId && wave.cashRedemptionCountries?.has(countryId),
    now,
    consolidateReplacement: true,
  });
}

/** Commit source rebases and their shared replacement issues in one transaction per Treasury currency. */
export async function batchSovereignPublicFloatNovations(
  db: Db,
  prepared: ReadonlyArray<{ bond: Bond; claim: MaturityClaim }>,
  turn: number
): Promise<Set<string>> {
  const groups = new Map<
    string,
    Array<{
      bond: Bond;
      claim: MaturityClaim;
      disposition: Extract<Disposition, { mode: "novation" }>;
    }>
  >();
  for (const { bond, claim } of prepared) {
    const disposition = claim.publicFloatDisposition;
    if (
      disposition?.mode !== "novation" ||
      disposition.status !== "reserved" ||
      disposition.replacementConsolidated !== true ||
      disposition.novationTurn !== turn ||
      !disposition.replacementBondId ||
      !Number.isFinite(disposition.replacementCouponRate) ||
      !Number.isFinite(disposition.sourceCouponRate) ||
      !Number.isSafeInteger(disposition.sourceTotalIssued) ||
      !Number.isSafeInteger(disposition.acceptedUnits) ||
      disposition.acceptedUnits <= 0 ||
      !disposition.sourceIssuerName ||
      !disposition.sourceCorporationId ||
      !disposition.sourceCountryId ||
      !disposition.budgetId ||
      !disposition.budgetCountryId ||
      !(disposition.reservedAt instanceof Date)
    )
      continue;
    const key = disposition.sourceCountryId;
    const group = groups.get(key);
    const row = { bond, claim, disposition };
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const verified = new Set<string>();
  await runInLanes([...groups.values()], 8, async (rows) => {
    if (!rows.length) return;
    const first = rows[0]!.disposition;
    if (
      rows.some(
        ({ disposition }) =>
          disposition.sourceCurrencyCode !== first.sourceCurrencyCode ||
          disposition.budgetId !== first.budgetId ||
          disposition.budgetCountryId !== first.budgetCountryId ||
          disposition.budgetCurrencyCode !== first.budgetCurrencyCode
      )
    )
      return;
    const sourceOps: AnyBulkWriteOperation<Bond>[] = [];
    const replacements = new Map<
      string,
      { disposition: typeof first; units: number; currencyCode: CurrencyCode }
    >();
    const budgetOps: AnyBulkWriteOperation<FederalBudget>[] = [];
    let valid = true;
    for (const { bond, claim, disposition } of rows) {
      const units = disposition.acceptedUnits;
      const face = units * BOND_UNIT_FACE_VALUE;
      const remainingIssued = disposition.sourceTotalIssued - face;
      const remainingFloat = claim.sourcePublicFloat - units;
      if (
        remainingIssued < 0 ||
        remainingFloat < 0 ||
        remainingIssued % BOND_UNIT_FACE_VALUE !== 0 ||
        !Number.isSafeInteger(remainingIssued)
      ) {
        valid = false;
        break;
      }
      sourceOps.push({
        updateOne: {
          filter: {
            _id: bond._id,
            issuerType: "sovereign",
            maturityTurn: claim.dueTurn,
            countryId: disposition.sourceCountryId,
            issuerName: disposition.sourceIssuerName,
            corporationId: disposition.sourceCorporationId,
            totalIssued: disposition.sourceTotalIssued,
            publicFloat: claim.sourcePublicFloat,
            couponRate: disposition.sourceCouponRate,
            ...(disposition.sourceCurrencyCode === null
              ? { currencyCode: { $exists: false } }
              : { currencyCode: disposition.sourceCurrencyCode }),
            ...(disposition.sourceRestructureHaircutPercent === null
              ? { restructureHaircutPercent: null }
              : { restructureHaircutPercent: disposition.sourceRestructureHaircutPercent }),
            "sovereignMaturityClaim.id": claim.id,
            "sovereignMaturityClaim.publicFloatDisposition.status": "reserved",
          },
          update: {
            $inc: { totalIssued: -face, publicFloat: -units },
            $set: {
              "sovereignMaturityClaim.publicFloatDisposition.status": "applied",
              updatedAt: disposition.reservedAt,
            },
          },
        },
      });
      const replacementId = disposition.replacementBondId.toHexString();
      const replacement = replacements.get(replacementId);
      if (replacement) replacement.units += units;
      else
        replacements.set(replacementId, { disposition, units, currencyCode: claim.currencyCode });
      const couponDelta =
        ((disposition.replacementCouponRate - disposition.sourceCouponRate) / 100) * face;
      budgetOps.push({
        updateOne: {
          filter: {
            _id: disposition.budgetId,
            countryId: disposition.budgetCountryId,
            ...(disposition.budgetCurrencyCode === null
              ? { currencyCode: { $exists: false } }
              : { currencyCode: disposition.budgetCurrencyCode }),
          },
          update: {
            $inc: {
              "spending.debtInterest": couponDelta,
              "spending.total": couponDelta,
              surplus: -couponDelta,
            },
            $set: { updatedAt: disposition.reservedAt },
          },
        },
      });
    }
    if (!valid) return;
    const replacementOps: AnyBulkWriteOperation<Bond>[] = [...replacements.values()].map(
      ({ disposition, units, currencyCode }) => {
        const shared = sovereignRolloverBondUpsert(
          {
            countryId: disposition.replacementCountryId,
            currencyCode,
            issuerName: disposition.replacementIssuerName,
            corporationId: disposition.replacementCorporationId,
            couponRate: disposition.replacementCouponRate,
            maturityTurns: disposition.replacementMaturityTurns,
            issuedAtTurn: disposition.novationTurn,
          },
          units,
          disposition.reservedAt
        );
        if (!shared.filter._id.equals(disposition.replacementBondId))
          throw new Error("Consolidated novation replacement identity changed after reservation");
        return { updateOne: { filter: shared.filter, update: shared.update, upsert: true } };
      }
    );
    try {
      await runRequiredTransaction(async (session) => {
        const sourceResult = await bondsCollection(db).bulkWrite(sourceOps, { session });
        if (sourceResult.matchedCount !== sourceOps.length)
          throw new Error("Sovereign public-float source changed before novation commit");
        await bondsCollection(db).bulkWrite(replacementOps, { session });
        const budgetResult = await federalBudgetCollection(db).bulkWrite(budgetOps, { session });
        if (budgetResult.matchedCount !== budgetOps.length)
          throw new Error("Sovereign budget disappeared before public-float novation commit");
      });
      for (const { bond } of rows) verified.add(bond._id.toHexString());
    } catch {
      // Each frozen disposition remains resumable by the guarded per-bond path.
    }
  });
  return verified;
}

/** Reserve and complete the pool-owned stock exchange before ordinary maturity can pay. */
export async function settleSovereignPublicFloatDisposition(
  db: Db,
  bond: Bond,
  claim: MaturityClaim,
  turn: number,
  now: Date,
  allowNovation = true,
  client?: import("mongodb").MongoClient,
  consolidateReplacement = false,
  maturityWave?: SovereignMaturityWave
): Promise<MaturityClaim> {
  const frozen = await freezeDisposition(
    db,
    bond,
    claim,
    turn,
    allowNovation,
    now,
    consolidateReplacement,
    maturityWave
  );
  return applyDisposition(db, bond, frozen, client, maturityWave?.verifiedAppliedNovationIds);
}

export function attachNovationQuotesToBonds(
  bonds: Bond[],
  quotes: ReadonlyMap<string, MaturityClaim>
): Bond[] {
  if (!quotes.size) return bonds;
  return bonds.map((bond) => {
    const quote = quotes.get(bond._id.toHexString());
    return quote ? { ...bond, sovereignMaturityClaim: quote } : bond;
  });
}

export function applyNovatedWaveResidualsAndMaturedFace<
  TEntry extends {
    type: string;
    amount: number;
    anchorAmount?: number;
    meta?: Record<string, unknown>;
  },
>(
  waveBonds: Bond[],
  maturedBonds: Bond[],
  quotes: ReadonlyMap<string, MaturityClaim>,
  settledSovereign: ReadonlyMap<string, TEntry[] | null>,
  anchorRateFor: (bondId: string) => number | undefined
): Bond[] {
  const novatedFaceById = new Map<string, number>();
  for (const bond of waveBonds) {
    const id = bond._id.toHexString();
    const disposition = bond.sovereignMaturityClaim?.publicFloatDisposition;
    const entries = settledSovereign.get(id);
    if (!entries || disposition?.mode !== "novation" || disposition.status !== "applied") continue;
    const payment = entries.find((entry) => entry.type === "gov_bond_maturity_payment");
    const amount = disposition.residualAmountLocal;
    const rate = anchorRateFor(id);
    if (payment && amount !== undefined && rate !== undefined) {
      payment.amount = -amount;
      payment.anchorAmount = -amount / rate;
      payment.meta = { ...payment.meta, units: amount / BOND_UNIT_FACE_VALUE };
    }
    novatedFaceById.set(id, disposition.acceptedUnits * BOND_UNIT_FACE_VALUE);
  }
  if (!novatedFaceById.size) return maturedBonds;
  return maturedBonds.map((bond) => {
    const id = bond._id.toHexString();
    const face = novatedFaceById.get(id);
    const novation =
      quotes.get(id)?.publicFloatDisposition ?? bond.sovereignMaturityClaim?.publicFloatDisposition;
    return face !== undefined && novation?.mode === "novation"
      ? { ...bond, totalIssued: novation.sourceTotalIssued - face }
      : bond;
  });
}
