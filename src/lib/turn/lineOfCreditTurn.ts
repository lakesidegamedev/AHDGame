import type { Db, ObjectId } from "mongodb";
import type { Character, Corporation } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { FOREX_ACTIVE_CURRENCIES, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { retirePaidOffPersonalCredit } from "@/lib/lineOfCredit/retirement";
import {
  computeLocBorrowerComposite,
  incomeScoreFromPerTurnCurrency,
  netWorthScoreFromInternal,
  spreadPercentPointsFromComposite,
} from "@/lib/lineOfCredit/creditMath";
import { fromInternalUnits } from "@/lib/lineOfCredit/locMath";
import {
  computePlayerGrossNetLocInternal,
  loadExchangeRatesMap,
} from "@/lib/lineOfCredit/netWorth";
import {
  settleLocPlan,
  loadLocSettlements,
  resumeLoadedLocSettlement,
  recoverPendingLoc,
  type LocPlan,
} from "@/lib/lineOfCredit/settlement";
import {
  getHomeCurrency,
  getPersonalBalance,
  getSavingsBalance,
} from "@/lib/currency/characterFunds";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { loadCentralBankPricingAdjustment } from "@/lib/monetaryPolicy/centralBankPricing";
import { getGameStateCore } from "@/lib/gameState";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

import { savingsAccountsCollection } from "@/lib/db/repositories/savingsAccounts";
import { KeyedQueue, runInLanes } from "./settlementLanes";
import { logger } from "@/lib/observability/logger";

const DEFAULT_PRIME = 2.5;

export function resolvePrimeForCurrency(
  primeByBankId: ReadonlyMap<string, number>,
  currency: CurrencyCode
): number {
  const bankId = getBankId(getCountryIdForCurrency(currency));
  return primeByBankId.get(bankId) ?? DEFAULT_PRIME;
}

function hasLocActivity(loc: NonNullable<Character["lineOfCredit"]>): boolean {
  const b = loc.balances ?? {};
  const a = loc.arrears ?? {};
  for (const c of FOREX_ACTIVE_CURRENCIES) {
    if ((b[c] ?? 0) > 0 || (a[c] ?? 0) > 0) return true;
  }
  return loc.drawFrozen === true;
}

type CorpComposite = Pick<Corporation, "creditCompositeSnapshot">;

/**
 * The CEO credit snapshot for every character about to be serviced, in one
 * read instead of one `findOne({ ceoId, countryId })` each. This pass never
 * creates or deletes a corporation or writes its `ceoId`, `countryId` or
 * `creditCompositeSnapshot` (savings withdrawals from a private bank touch
 * only its charter), so reading them before the loop returns what the loop
 * would have read. Only an unambiguous answer is kept: a character with two
 * matching corporations, or any shape `findOne` would match differently
 * (array or non-ObjectId `ceoId`, non-string `countryId`), is left out and
 * the loop falls back to its own `findOne`, which picks as it always did.
 */
async function loadCeoComposites(
  db: Db,
  chars: Array<Pick<Character, "_id" | "countryId">>
): Promise<Map<string, CorpComposite | null>> {
  const out = new Map<string, CorpComposite | null>();
  if (chars.length === 0) return out;
  const corps = await (
    await getCorporationsCollection(db)
  )
    .find(
      { ceoId: { $in: chars.map((char) => char._id) } },
      { projection: { ceoId: 1, countryId: 1, creditCompositeSnapshot: 1 } }
    )
    .toArray();
  if (
    corps.some(
      (corp) =>
        typeof corp.ceoId !== "object" ||
        corp.ceoId === null ||
        Array.isArray(corp.ceoId) ||
        typeof (corp.ceoId as ObjectId).toHexString !== "function" ||
        typeof corp.countryId !== "string"
    )
  )
    return out;
  for (const char of chars) {
    if (typeof char.countryId !== "string") continue;
    const matches = corps.filter(
      (corp) =>
        (corp.ceoId as ObjectId).toHexString() === char._id.toHexString() &&
        corp.countryId === char.countryId
    );
    if (matches.length <= 1) out.set(char._id.toHexString(), matches[0] ?? null);
  }
  return out;
}

export async function processLineOfCreditTurn(
  db: Db,
  turn: number,
  currencyIncomeInternalByCharacterId: Map<string, number>,
  // Still accepted for caller compatibility; auto-pay is now wallet-sized, not income-sized.
  _currencyIncomeFaceByCharacterId: Map<string, Map<CurrencyCode, number>>,
  forexEnabled: boolean
): Promise<{ charactersProcessed: number; paymentsInternal: number }> {
  if (!forexEnabled) {
    return { charactersProcessed: 0, paymentsInternal: 0 };
  }
  const bankingPolicy = await loadBankingPolicy(db);
  if (!bankingPolicy.lineOfCredit) {
    return { charactersProcessed: 0, paymentsInternal: 0 };
  }

  await recoverPendingLoc(db, turn);

  const [gameState, centralBankPricing, rates, banks, chars] = await Promise.all([
    getGameStateCore(db),
    loadCentralBankPricingAdjustment(db, turn),
    loadExchangeRatesMap(db),
    centralBanksCollection(db).find({}).project({ _id: 1, primeRate: 1 }).toArray(),
    getCharactersCollection(db).then((col) =>
      col
        .find(
          { lineOfCredit: { $exists: true } },
          {
            projection: {
              _id: 1,
              name: 1,
              countryId: 1,
              lineOfCredit: 1,
              lineOfCreditRevision: 1,
              cashOnHand: 1,
              savingsOnHand: 1,
              currencyBalances: 1,
            },
          }
        )
        .toArray()
    ),
  ]);
  const primeByCountryId = new Map<string, number>();
  for (const b of banks) {
    const id = typeof b._id === "string" ? b._id : String(b._id);
    primeByCountryId.set(id, b.primeRate ?? DEFAULT_PRIME);
  }

  // Map is keyed by bank _id, so resolve through getBankId: the EUR anchor is
  // DE but its bank doc is the shared "ECB" — a raw countryId lookup would
  // silently fall back to DEFAULT_PRIME for every EUR line of credit.
  const resolvePrime = (currency: CurrencyCode): number => {
    return resolvePrimeForCurrency(primeByCountryId, currency);
  };

  if (bankingPolicy.personalLocClosed && (await retirePaidOffPersonalCredit(db, chars))) {
    return { charactersProcessed: 0, paymentsInternal: 0 };
  }

  let charactersProcessed = 0;
  let paymentsInternal = 0;
  let totalInterestAccruedInternal = 0;
  let newlyFrozen = 0;
  let newlyUnfrozen = 0;
  let distressedAfterTurn = 0;
  const now = new Date();
  const started = await loadLocSettlements(
    db,
    chars.map((char) => `loc:service:${turn}:${char._id}`)
  );
  const authoritative = FOREX_ACTIVE_CURRENCIES.filter((currency) =>
    savingsReadsAuthoritative(bankingPolicy, currency)
  );
  const savingsCurrencies = [
    ...new Set([
      ...authoritative,
      ...[...started.values()].flatMap(
        ({ locSettlement }) => locSettlement.service?.authoritative ?? []
      ),
    ]),
  ];
  const [composites, savingsRows] = await Promise.all([
    loadCeoComposites(
      db,
      chars.filter(
        (char) =>
          !started.has(`loc:service:${turn}:${char._id}`) &&
          char.lineOfCredit &&
          hasLocActivity(char.lineOfCredit)
      )
    ),
    savingsCurrencies.length && chars.length
      ? savingsAccountsCollection(db)
          .find(
            {
              ownerType: "character",
              ownerId: { $in: chars.map(({ _id }) => _id) },
              currency: { $in: savingsCurrencies },
            },
            { projection: { ownerId: 1, currency: 1, holder: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const savingsHolders = new Map(
    savingsRows.map((row) => [`${row.ownerId}:${row.currency}`, row.holder])
  );
  // LOC book admissions and reserve credits also claim shared central bank documents.
  const bankQueue = new KeyedQueue();
  const bankKeys = (
    char: Character,
    loc: NonNullable<Character["lineOfCredit"]>,
    savings: Partial<Record<CurrencyCode, number>>,
    savingsCurrencies: readonly CurrencyCode[]
  ) => {
    const keys = FOREX_ACTIVE_CURRENCIES.filter(
      (currency) => (loc.balances?.[currency] ?? 0) > 0 || (loc.arrears?.[currency] ?? 0) > 0
    ).map((currency) => `centralBank:${getBankId(getCountryIdForCurrency(currency))}`);
    for (const currency of savingsCurrencies) {
      if (!(Number(savings[currency]) > 0)) continue;
      const holder =
        savingsHolders.get(`${char._id}:${currency}`) ??
        char.currencyBalances?.savingsHolder?.[currency];
      if (holder && holder !== "centralBank") keys.push(`privateBank:${holder}`);
      keys.push(`centralBank:${getBankId(getCountryIdForCurrency(currency))}`);
    }
    return keys;
  };
  await runInLanes(chars, 12, async (char) => {
    const serviceKey = `loc:service:${turn}:${char._id}`;
    const existing = started.get(serviceKey);
    if (existing) {
      const plan = existing.locSettlement;
      const keys = plan.service
        ? bankKeys(
            char,
            plan.service.input.loc,
            plan.service.input.savings,
            plan.service.authoritative
          )
        : [];
      keys.push(...plan.effect.reserves.map(({ bankId }) => `centralBank:${bankId}`));
      const resumed = await bankQueue.run(keys, () =>
        resumeLoadedLocSettlement(db, serviceKey, existing)
      );
      if (resumed.error) return;
      charactersProcessed += Number(resumed.result.charactersProcessed ?? 0);
      paymentsInternal += Number(resumed.result.paymentsInternal ?? 0);
      return;
    }
    const loc = char.lineOfCredit;
    if (!loc || !hasLocActivity(loc)) return;

    const personal = Object.fromEntries(
      FOREX_ACTIVE_CURRENCIES.map((c) => [c, getPersonalBalance(char, c, forexEnabled)])
    );
    const savings = Object.fromEntries(
      FOREX_ACTIVE_CURRENCIES.map((c) => [c, getSavingsBalance(char, c, forexEnabled)])
    );
    // Prepare borrower quotes in parallel while enqueueing shared bank writes in cursor order.
    const planTask = (async (): Promise<LocPlan> => {
      const incomeInternal = currencyIncomeInternalByCharacterId.get(char._id.toString()) ?? 0;

      const home = getHomeCurrency(char, gameState?.preset);
      const rateHome = rates[home] ?? 1;
      const incomeHomeFace = fromInternalUnits(incomeInternal, rateHome);
      const incomeScore = incomeScoreFromPerTurnCurrency(incomeHomeFace);

      const {
        grossInternal,
        locDebtInternal: locDebtForScore,
        netInternal,
      } = await computePlayerGrossNetLocInternal(db, char, true, rates);
      const debtToAssetsRatio =
        grossInternal > 0 ? locDebtForScore / grossInternal : locDebtForScore > 0 ? 1 : 0;
      const nwScore = netWorthScoreFromInternal(netInternal);

      const corp = composites.has(char._id.toHexString())
        ? composites.get(char._id.toHexString())
        : await corporationsCollection(db).findOne(
            { ceoId: char._id, countryId: char.countryId },
            { projection: { creditCompositeSnapshot: 1 } }
          );

      const primeHome = resolvePrime(home);

      const composite = computeLocBorrowerComposite({
        corpComposite: corp?.creditCompositeSnapshot ?? null,
        incomeScore,
        netWorthScore: nwScore,
        debtToAssetsRatio,
        homePrimePercent: primeHome,
      });
      const spread = spreadPercentPointsFromComposite(composite);

      return {
        characterId: char._id,
        expectedLoc: loc,
        expectedRevision:
          (char as Character & { lineOfCreditRevision?: number }).lineOfCreditRevision ?? null,
        request: { operation: "service", turn },
        createdAt: now,
        service: {
          input: {
            loc,
            personal,
            savings,
            rates,
            prime: Object.fromEntries(FOREX_ACTIVE_CURRENCIES.map((c) => [c, resolvePrime(c)])),
            spread,
            centralBankSpread: centralBankPricing.spreadHikePercentPoints,
            incomeInternal,
          },
          authoritative,
          home,
          characterName: char.name,
        },
        effect: {
          walletInc: {},
          reserves: [],
          ledger: [],
          transactions: [],
          flows: [],
          result: {},
        },
      };
    })();
    void planTask.catch(() => undefined);
    const settled = await bankQueue.run(bankKeys(char, loc, savings, authoritative), async () =>
      settleLocPlan(db, serviceKey, turn, await planTask, { knownAbsent: true })
    );
    if (settled.error) return;
    charactersProcessed += Number(settled.result.charactersProcessed ?? 0);
    paymentsInternal += Number(settled.result.paymentsInternal ?? 0);
    totalInterestAccruedInternal += Number(settled.result.interestAccruedInternal ?? 0);
    if (settled.result.distress) distressedAfterTurn += 1;
    if (settled.result.distress && !loc.drawFrozen) newlyFrozen += 1;
    if (!settled.result.distress && loc.drawFrozen) newlyUnfrozen += 1;
  });

  if (charactersProcessed > 0) {
    logger.info(
      "loc-turn",
      `turn ${turn} summary: processed=${charactersProcessed} ` +
        `interestAccrued=${formatNumberForLog(totalInterestAccruedInternal)} internal ` +
        `paymentsApplied=${formatNumberForLog(paymentsInternal)} internal ` +
        `distressedPostTurn=${distressedAfterTurn} ` +
        `transitions{frozen=+${newlyFrozen} unfrozen=+${newlyUnfrozen}}`
    );
  }

  return { charactersProcessed, paymentsInternal };
}

function formatNumberForLog(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(2);
}
