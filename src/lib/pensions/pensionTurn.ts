import { KeyedQueue, interleaveByKey, runInLanes } from "@/lib/turn/settlementLanes";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/**
 * Turn pass that moves pension money: charges employers, accrues worker claims,
 * and tops up schemes in deficit for every active collective agreement with a
 * contribution rate.
 *
 * sector.laborCost is written by the corporation turn as telemetry, not read
 * back into the economy. Reading it here makes it load-bearing: an absent or
 * unusable figure contributes NOTHING (the labour system can be off, and
 * inventing a wage bill would charge employers for unmodelled workers), and
 * the same figure drives both contribution and accrual so they cannot diverge.
 *
 * It is stored DAILY (per-turn cost times TURNS_PER_DAY) while this pass runs
 * per TURN, so it is divided back down first; using it as-is would bill 24x.
 *
 * Order: charge, then accrue, then top up, so an employer is never asked to
 * cover a shortfall created by the same turn's own accrual.
 */

import { ObjectId, type Db } from "mongodb";
import type { Union } from "@/lib/db/types/union";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { PensionScheme } from "@/lib/db/types/pensionScheme";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { emitTx } from "@/lib/financialTxLog/emit";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { activeCollectiveAgreementFilter } from "@/lib/unions/bargaining";
import {
  isValidContributionRate,
  pensionAccrualForTurn,
  pensionContributionForTurn,
  pensionSchemeAssetsAnchor,
  pensionTopUpForTurn,
} from "./rules";
import { PENSION_SCHEMES, refreshSchemeInvestedValues } from "./schemeAssets";
import { runPensionBenefitsTurn, type PensionBenefitsResult } from "./pensionBenefits";
import { runPensionSchemeInvestments, type PensionInvestingResult } from "./schemeInvesting";
import { runStampedPensionSchemeInvestments } from "./schemeInvestingStamped";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  fxRateForSectorHostFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { pensionSchemesCollection } from "@/lib/db/repositories/pensionSchemes";

export { PENSION_SCHEMES };

export interface PensionTurnResult {
  schemesCharged: number;
  contributionsAnchor: number;
  topUpsAnchor: number;
  accrualsAnchor: number;
  /** Employers that could not pay in full. The claim still accrues. */
  shortfalls: number;
  /** Phase 2: what the schemes paid their pensioners. */
  benefits: PensionBenefitsResult;
  /** Phase 2: what the schemes put into index funds. */
  investing: PensionInvestingResult;
  errors: string[];
}

type ChargeResult = Pick<
  PensionTurnResult,
  "schemesCharged" | "contributionsAnchor" | "topUpsAnchor" | "accrualsAnchor" | "shortfalls"
>;

/** The scheme for a union, created on first use. */
async function ensurePensionScheme(
  db: Db,
  union: Pick<Union, "_id" | "countryId" | "name">,
  currentTurn: number
): Promise<PensionScheme> {
  const existing = await pensionSchemesCollection<PensionScheme>(db).findOne({
    unionId: union._id,
  });
  if (existing) return existing;

  const now = new Date();
  const scheme: PensionScheme = {
    _id: new ObjectId(),
    unionId: union._id,
    countryId: union.countryId,
    unionName: union.name,
    assetsAnchor: 0,
    liabilitiesAnchor: 0,
    totalContributionsAnchor: 0,
    totalTopUpsAnchor: 0,
    createdAtTurn: currentTurn,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await pensionSchemesCollection<PensionScheme>(db).insertOne(scheme);
    return scheme;
  } catch {
    // Lost the race against a concurrent settlement; the unique index did its
    // job and the other writer's document is the one that counts.
    const raced = await pensionSchemesCollection<PensionScheme>(db).findOne({ unionId: union._id });
    if (raced) return raced;
    throw new Error(`Could not create or load a pension scheme for union ${union._id.toString()}`);
  }
}

/** Summed labour cost of the sectors an agreement covers, on the stored DAILY basis. */
export function coveredWageBill(sectors: Pick<CorporateSector, "laborCost">[]): number {
  let total = 0;
  for (const sector of sectors) {
    const cost = sector.laborCost;
    // Absent means the labour system never wrote one. Treating that as zero is
    // the fail-closed reading: no measured wages, no pension charge.
    if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) total += cost;
  }
  return total;
}

/**
 * The same wage bill on the clock this pass actually runs on.
 *
 * Everything charged or accrued per turn keys off THIS, never the stored daily
 * figure.
 */
export function coveredWageBillPerTurn(sectors: Pick<CorporateSector, "laborCost">[]): number {
  return coveredWageBill(sectors) / TURNS_PER_DAY;
}

/**
 * Convert each covered sector's daily host-currency wage bill through ₳ into
 * the employer's liquid currency, avoiding cross-border unit mixing.
 */
export function coveredWageBillPerTurnInEmployerCurrency(
  sectors: Pick<CorporateSector, "laborCost" | "countryId">[],
  employer: Pick<CorporateSector, "countryId"> & { liquidCurrencyCode?: CurrencyCode },
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  employerFxRate: number,
  preset?: string
): number {
  let totalAnchor = 0;
  for (const sector of sectors) {
    const cost = sector.laborCost;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) continue;
    const hostRate = fxRateForSectorHostFromMap(sector, employer, fxByCurrency, { preset });
    totalAnchor += cost / hostRate;
  }
  return anchorToCorpLiquidCapital(totalAnchor, employer, employerFxRate) / TURNS_PER_DAY;
}

/**
 * `rerunSafe` (turn resilience stage 2 and above) adds the per-turn stamps that make a
 * rerun after a process death a no-op; without it the writes are exactly the unstamped ones.
 */
export async function runPensionTurn(
  db: Db,
  currentTurn: number,
  _rerunSafe = false
): Promise<PensionTurnResult> {
  const rerunSafe = true;
  const result: PensionTurnResult = {
    schemesCharged: 0,
    contributionsAnchor: 0,
    topUpsAnchor: 0,
    accrualsAnchor: 0,
    shortfalls: 0,
    benefits: {
      schemesPaying: 0,
      retirementsAnchor: 0,
      benefitsPaidAnchor: 0,
      benefitsUnpaidAnchor: 0,
      schemesCutting: 0,
      errors: [],
    },
    investing: { schemesInvesting: 0, investedAnchor: 0, errors: [] },
    errors: [],
  };

  // Phase 2: mark every scheme's units to market BEFORE anything reads a
  // funding ratio this turn. A top-up charged against a stale valuation would
  // bill an employer for a deficit that a risen fund had already closed, or let
  // a fallen one off entirely.
  const [, agreements] = await Promise.all([
    refreshSchemeInvestedValues(db),
    collectiveAgreementsCollection(db)
      .find(
        { ...activeCollectiveAgreementFilter(currentTurn), pensionContributionRate: { $gt: 0 } },
        {
          projection: {
            unionId: 1,
            employerCorporationId: 1,
            sectorIds: 1,
            pensionContributionRate: 1,
          },
        }
      )
      .toArray(),
  ]);
  if (agreements.length === 0) {
    await runPensionPostContributionPasses(db, currentTurn, result, rerunSafe);
    return result;
  }

  const unionIds = [...new Set(agreements.map((a) => a.unionId.toString()))].map(
    (id) => new ObjectId(id)
  );
  const employerIds = [...new Set(agreements.map((a) => a.employerCorporationId.toString()))].map(
    (id) => new ObjectId(id)
  );
  const coveredSectorIds = agreements.flatMap((a) => a.sectorIds);
  const [unions, employers, fxByCurrency, sectors, existingSchemes, worldState] = await Promise.all(
    [
      unionsCollection(db)
        .find({ _id: { $in: unionIds } }, { projection: { name: 1, countryId: 1 } })
        .toArray(),
      corporationsCollection(db)
        .find(
          { _id: { $in: employerIds } },
          { projection: { name: 1, countryId: 1, liquidCurrencyCode: 1, pensionDebitTurns: 1 } }
        )
        .toArray(),
      loadFxRatesByCurrency(db),
      corporateSectorsCollection(db)
        .find({ _id: { $in: coveredSectorIds } }, { projection: { laborCost: 1, countryId: 1 } })
        .toArray(),
      pensionSchemesCollection<PensionScheme>(db)
        .find({ unionId: { $in: unionIds } })
        .toArray(),
      gameStateCollection<{
        _id: string;
        resetWorldId?: string;
        worldEpochId?: string;
        preset?: string;
      }>(db).findOne(
        { _id: "current" },
        { projection: { resetWorldId: 1, worldEpochId: 1, preset: 1 } }
      ),
    ]
  );
  const expectedWorldId = String(worldState?.resetWorldId ?? worldState?.worldEpochId ?? "legacy");
  const preset = worldState?.preset ?? DEFAULT_SEED_PRESET;
  const unionById = new Map(unions.map((u) => [u._id.toString(), u]));
  const employerById = new Map(employers.map((c) => [c._id.toString(), c]));
  const sectorById = new Map(sectors.map((sector) => [sector._id.toString(), sector]));
  const schemeByUnionId = new Map(existingSchemes.map((s) => [s.unionId.toString(), s]));
  const dirtyUnions = new Set<string>();

  const lock = new KeyedQueue();
  const outcomes = new Map<string, ChargeResult | string>();
  const settleAgreement = async (agreement: (typeof agreements)[number]) => {
    const key = agreement._id.toString();
    const zeroCharge: ChargeResult = {
      schemesCharged: 0,
      contributionsAnchor: 0,
      topUpsAnchor: 0,
      accrualsAnchor: 0,
      shortfalls: 0,
    };
    const rate = agreement.pensionContributionRate ?? 0;
    if (!isValidContributionRate(rate) || rate <= 0) {
      outcomes.set(key, zeroCharge);
      return;
    }
    const union = unionById.get(agreement.unionId.toString());
    const employer = employerById.get(agreement.employerCorporationId.toString());
    if (!union || !employer) {
      outcomes.set(key, zeroCharge);
      return;
    }
    const covered = agreement.sectorIds
      .map((id) => sectorById.get(id.toString()))
      .filter((s): s is CorporateSector => s !== undefined);
    const employerFxRate = fxRateForCorpFromMap(employer, fxByCurrency);
    const wageBillLocal = coveredWageBillPerTurnInEmployerCurrency(
      covered,
      employer,
      fxByCurrency,
      employerFxRate,
      preset
    );
    if (wageBillLocal <= 0) {
      outcomes.set(key, zeroCharge);
      return;
    }

    const unionKey = union._id.toString();
    let attempt = 0;
    try {
      const accepted = await withTurnValueSettlement(
        db,
        "pension-contribution",
        currentTurn,
        async (db) => {
          const isFirstAttempt = attempt++ === 0;
          const charge: ChargeResult = {
            schemesCharged: 0,
            contributionsAnchor: 0,
            topUpsAnchor: 0,
            accrualsAnchor: 0,
            shortfalls: 0,
          };

          const preloadedScheme =
            isFirstAttempt && !dirtyUnions.has(unionKey)
              ? schemeByUnionId.get(unionKey)
              : undefined;
          const scheme = preloadedScheme ?? (await ensurePensionScheme(db, union, currentTurn));
          // Charged already this turn (the scheme update below is the last write of a charge):
          // a rerun after a process death must not charge this agreement again.
          const agreementKey = agreement._id.toString();
          if (rerunSafe && scheme.agreementChargeTurns?.[agreementKey] === currentTurn)
            return charge;
          const debitedTurns =
            (employer as { pensionDebitTurns?: Record<string, number> }).pensionDebitTurns ?? {};
          const currency = resolveCorpLiquidCurrencyCode(employer) ?? "USD";
          const fxRate = employerFxRate;
          const now = new Date();
          if (
            debitedTurns[`${agreementKey}_c`] === currentTurn ||
            debitedTurns[`${agreementKey}_t`] === currentTurn
          ) {
            throw new Error("Legacy pension debit needs its original contribution reconciled");
          }
          const currencyFence = await corporationsCollection(db).updateOne(
            {
              _id: employer._id,
              liquidCurrencyCode: employer.liquidCurrencyCode ?? { $exists: false },
              countryId: employer.countryId ?? { $exists: false },
            },
            { $set: { updatedAt: now } }
          );
          if (currencyFence.matchedCount !== 1)
            throw new Error("Pension employer currency changed before settlement");

          // 1. Contribution.
          const contributionLocal = pensionContributionForTurn({
            coveredWageBill: wageBillLocal,
            contributionRate: rate,
          });
          let paidLocal = 0;
          if (contributionLocal > 0) {
            // The debit carries a per-agreement, per-turn stamp in the same update, so a rerun
            // finds it already taken instead of debiting the employer twice.
            const debit =
              rerunSafe && debitedTurns[`${agreementKey}_c`] === currentTurn
                ? { ok: true as const }
                : await atomicallyDebitCorpLiquidCapital(db, employer._id, contributionLocal, {
                    corporateObligation: true,
                    ...(rerunSafe
                      ? {
                          stamp: { path: `pensionDebitTurns.${agreementKey}_c`, turn: currentTurn },
                        }
                      : {}),
                  });
            if (debit.ok) {
              paidLocal = contributionLocal;
            } else {
              // An employer that cannot pay does NOT get the claim forgiven. That
              // is the whole shape of an underfunded scheme: the promise stands and
              // the assets do not arrive.
              charge.shortfalls += 1;
            }
          }

          // 2. Top-up, on the position BEFORE this turn's accrual.
          // TOTAL assets, cash plus the marked value of the scheme's units. Reading
          // `scheme.assetsAnchor` alone here would treat every ₳ a scheme invested
          // as an ₳ it had lost and bill its employer for the difference.
          const paidAnchor = corpLiquidCapitalToAnchor(paidLocal, employer, fxRate);
          const topUpAnchor = pensionTopUpForTurn({
            assetsAnchor: pensionSchemeAssetsAnchor(scheme) + paidAnchor,
            liabilitiesAnchor: scheme.liabilitiesAnchor,
          });
          const topUpLocal = anchorToCorpLiquidCapital(topUpAnchor, employer, fxRate);
          let toppedUpAnchor = 0;
          let toppedUpLocal = 0;
          if (topUpLocal > 0) {
            const debit =
              rerunSafe && debitedTurns[`${agreementKey}_t`] === currentTurn
                ? { ok: true as const }
                : await atomicallyDebitCorpLiquidCapital(db, employer._id, topUpLocal, {
                    corporateObligation: true,
                    ...(rerunSafe
                      ? {
                          stamp: { path: `pensionDebitTurns.${agreementKey}_t`, turn: currentTurn },
                        }
                      : {}),
                  });
            if (debit.ok) {
              toppedUpAnchor = topUpAnchor;
              toppedUpLocal = topUpLocal;
            } else charge.shortfalls += 1;
          }

          // 3. Accrual, always, whether or not the employer could pay.
          const accrualAnchor = corpLiquidCapitalToAnchor(
            pensionAccrualForTurn(wageBillLocal),
            employer,
            fxRate
          );

          const charged = await pensionSchemesCollection<PensionScheme>(db).updateOne(
            {
              _id: scheme._id,
              ...(rerunSafe
                ? { [`agreementChargeTurns.${agreementKey}`]: { $ne: currentTurn } }
                : {}),
            },
            {
              $inc: {
                assetsAnchor: paidAnchor + toppedUpAnchor,
                liabilitiesAnchor: accrualAnchor,
                totalContributionsAnchor: paidAnchor,
                totalTopUpsAnchor: toppedUpAnchor,
              },
              $set: {
                lastChargedTurn: currentTurn,
                updatedAt: now,
                ...(rerunSafe ? { [`agreementChargeTurns.${agreementKey}`]: currentTurn } : {}),
              },
            }
          );

          if (charged.matchedCount !== 1)
            throw new Error("Pension scheme changed before its contribution settled");
          const movedLocal = paidLocal + toppedUpLocal;
          if (movedLocal > 0) {
            // Both legs. The scheme is a real counterparty holding real assets, so
            // a one-sided debit would read as money destroyed.
            await Promise.all([
              emitTx(db, {
                type: "pension_contribution",
                turn: currentTurn,
                createdAt: now,
                subjectType: "corporation",
                subjectId: employer._id,
                subjectName: employer.name,
                amount: -movedLocal,
                anchorAmount: -(paidAnchor + toppedUpAnchor),
                currencyCode: currency,
                counterpartyType: "pension_scheme",
                counterpartyId: scheme._id,
                counterpartyName: `${union.name} pension scheme`,
                meta: {
                  schemeId: scheme._id.toString(),
                  contribution: paidLocal,
                  topUp: toppedUpLocal,
                  rate,
                },
              }),
              emitTx(db, {
                type: "pension_contribution",
                turn: currentTurn,
                createdAt: now,
                subjectType: "pension_scheme",
                subjectId: scheme._id,
                subjectName: `${union.name} pension scheme`,
                amount: movedLocal,
                anchorAmount: paidAnchor + toppedUpAnchor,
                currencyCode: currency,
                counterpartyType: "corporation",
                counterpartyId: employer._id,
                counterpartyName: employer.name,
                meta: { schemeId: scheme._id.toString(), rate },
              }),
            ]);
          }

          charge.schemesCharged += 1;
          charge.contributionsAnchor += paidAnchor;
          charge.topUpsAnchor += toppedUpAnchor;
          charge.accrualsAnchor += accrualAnchor;
          return charge;
        },
        { sourceKey: `${agreement._id}:${currentTurn}`, expectedWorldId }
      );
      outcomes.set(key, accepted);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outcomes.set(key, `Agreement ${key}: ${message}`);
    } finally {
      dirtyUnions.add(unionKey);
    }
  };
  const orderedAgreements = interleaveByKey(agreements, (a) => a.unionId.toString());
  await runInLanes(orderedAgreements, 8, (agreement) =>
    lock.run([`scheme:${agreement.unionId}`, `employer:${agreement.employerCorporationId}`], () =>
      settleAgreement(agreement)
    )
  );

  for (const agreement of agreements) {
    const accepted = outcomes.get(agreement._id.toString())!;
    if (typeof accepted === "string") {
      result.errors.push(accepted);
      continue;
    }
    result.schemesCharged += accepted.schemesCharged;
    result.contributionsAnchor += accepted.contributionsAnchor;
    result.topUpsAnchor += accepted.topUpsAnchor;
    result.accrualsAnchor += accepted.accrualsAnchor;
    result.shortfalls += accepted.shortfalls;
  }

  await runPensionPostContributionPasses(db, currentTurn, result, rerunSafe);
  return result;
}

/**
 * Benefits, then investment, then a final mark to market.
 *
 * Benefits first, because the buffer the investment pass reserves is sized off
 * the in-payment stock this turn's retirements just changed, and because a
 * scheme must never invest cash a pensioner was owed the same turn.
 *
 * Split out and exported so the agreement sweep above staying empty (no active
 * agreement carries a contribution) does not stop mature schemes paying the
 * pensions they already owe. A scheme with liabilities and no live agreement is
 * the ordinary end state of a workplace that closed.
 */
async function runPensionPostContributionPasses(
  db: Db,
  currentTurn: number,
  result: PensionTurnResult,
  rerunSafe: boolean
): Promise<void> {
  result.benefits = await runPensionBenefitsTurn(db, currentTurn, rerunSafe);
  result.investing = rerunSafe
    ? await runStampedPensionSchemeInvestments(db, currentTurn)
    : await runPensionSchemeInvestments(db, currentTurn);
  if (result.investing.schemesInvesting > 0) await refreshSchemeInvestedValues(db);
}
