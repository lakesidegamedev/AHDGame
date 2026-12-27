import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";
import { settleCorporateTaxPriority } from "./corporateTaxPriority";
import { createHash } from "node:crypto";
import type { Db, ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { snapshotTreasuryCurrency } from "@/lib/ledger/balanceSnapshot";
import type { CorpSnapshot } from "./types";
import {
  loadTreasuryCashContext,
  type TreasuryCashContext,
} from "@/lib/nationalization/treasuryLedger";
import { settleTransition, resumeSettlement } from "@/lib/banking/settlementJournal";
import { withBankingTelemetryBatch } from "@/lib/banking/telemetry";
import {
  oid,
  type BankingTransition,
  type TransitionProjection,
} from "@/lib/banking/rules/boundary";
import { settlePriorCorporateCashArrears } from "./cashArrears";
import { KeyedQueue, interleaveByKey, runInLanes } from "@/lib/turn/settlementLanes";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export { interleaveByKey };

interface OperatingTaxDestinationQuote {
  country: string;
  amountAnchor: number;
  currencyCode: CurrencyCode;
  localPerAnchor: number;
}

interface OperatingCashQuote {
  netLocal: number;
  grossLocal: number;
  sourceCurrency: CurrencyCode;
  sourceLocalPerAnchor: number;
  taxByCountryAnchor: [string, number][];
  taxDestinations: OperatingTaxDestinationQuote[];
}

function readOperatingCashQuote(
  meta: Record<string, unknown> | undefined
): OperatingCashQuote | null {
  const value = meta?.operatingCashQuote;
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const quote = parsed as Partial<OperatingCashQuote>;
  if (
    !Number.isFinite(quote.netLocal) ||
    !Number.isFinite(quote.grossLocal) ||
    typeof quote.sourceCurrency !== "string" ||
    !Number.isFinite(quote.sourceLocalPerAnchor) ||
    !Array.isArray(quote.taxByCountryAnchor) ||
    !Array.isArray(quote.taxDestinations)
  ) {
    return null;
  }
  return quote as OperatingCashQuote;
}

/**
 * Independent corporations settle in a few concurrent lanes. Each receipt is
 * a chain of dependent journal round trips, so one lane per turn made the
 * whole phase as slow as the sum of every corporation's chain.
 */
const OPERATING_CASH_LANES = 12;

/** Corporations per batched net receipt; bounds one journal document. */
const NET_BATCH_SIZE = 64;

/** One corporation in an operating-loss wave, decided from this turn's snapshot. */
type OperatingLossMember = {
  corpId: string;
  quote: OperatingCashQuote;
  /** Loss this turn's available cash pays. */
  paidLoss: number;
  /** Loss this turn's cash cannot cover, recorded as a payable. */
  shortfall: number;
};

/**
 * The book that replaces a loss receipt plus a tax-arrears receipt per
 * corporation with a single move. A corp whose cash cannot fund its net never
 * reaches the net batch, so the withholding guard can only fail there: once
 * the loss takes its cash it cannot hold the tax either. Balances are the same
 * either way, so each loss is paid and each payable stated as a projection on
 * the same receipt.
 *
 * Each corporation appears in exactly one leg, so `batchIndependentDebits`
 * (which refuses repeated targets) writes the whole book's cash in one pass.
 * A corp whose cash covers only part of its loss pays what it has; the rest is
 * the recorded projection. No Treasury leg: every withholding here is
 * unfunded by construction.
 */
function operatingLossBatchTransition(args: {
  members: readonly OperatingLossMember[];
  key: string;
  turn: number;
  now: Date;
}): BankingTransition {
  const { members, key, turn, now } = args;
  const sourceCurrency = members[0].quote.sourceCurrency;
  const valuation = {
    currencyCode: sourceCurrency,
    localPerAnchor: members[0].quote.sourceLocalPerAnchor,
  };
  const legs: BankingTransition["legs"] = [];
  const projections: BankingTransition["projections"] = [];
  const corporationIds: string[] = [];
  let paidTotal = 0;
  for (const member of members) {
    const { corpId, quote } = member;
    corporationIds.push(corpId);
    // The payables this corporation owes land in the same write as the cash it
    // pays, which is the journal's own contract for a balance and its counters:
    // one write, or neither. A corporation with no cash to pay has no debit to
    // carry them, so its payables keep a projection of their own.
    const inc: Record<string, number> = {};
    const set: Record<string, unknown> = {};
    if (member.shortfall > 0) {
      inc[`operatingCashArrearsByCurrency.${sourceCurrency}`] = member.shortfall;
      set[`operatingCashArrearsLastTurnByCurrency.${sourceCurrency}`] = turn;
    }
    // Withholding this cash cannot fund becomes the same payable the refused
    // withholding receipt used to record.
    for (const [country, amountAnchor] of quote.taxByCountryAnchor) {
      if (!(amountAnchor > 0)) continue;
      inc[`federalTaxArrearsAnchorByCountry.${country}`] = amountAnchor;
      set[`federalTaxArrearsLastTurnByCountry.${country}`] = turn;
    }
    if (member.paidLoss > 0) {
      paidTotal += member.paidLoss;
      legs.push({
        kind: "debit",
        amount: member.paidLoss,
        valuation,
        collection: "corporations",
        filter: { _id: oid(corpId), liquidCapital: { $gte: member.paidLoss } },
        path: "liquidCapital",
        ...(Object.keys(inc).length > 0 ? { inc } : {}),
        ...(Object.keys(set).length > 0 ? { set: { ...set, updatedAt: now } } : {}),
        note: "Pay modeled operating costs from available corporation cash",
      });
      continue;
    }
    if (Object.keys(inc).length > 0) {
      projections.push({
        collection: "corporations",
        filter: { _id: oid(corpId) },
        update: { $inc: inc, $set: { ...set, updatedAt: now } },
        note: "Record this turn's operating shortfall and unfunded withholding as payables",
      });
    }
  }
  if (paidTotal > 0) {
    legs.push({
      kind: "burn",
      amount: paidTotal,
      valuation,
      note: "Settle funded operating costs outside the corporations",
    });
  }
  return {
    key,
    kind: "corporate_operating_loss_batch",
    turn,
    currency: sourceCurrency,
    legs,
    // One debit per corporation and no shared target, so the journal delivers
    // the book's guarded debits in fixed round trips.
    batchIndependentDebits: true,
    projections,
    event: {
      kind: "monetary.executed",
      command: "turn.corporation.operatingLossBatch",
      subjectType: "corporation",
      subjectId: corporationIds[0],
      amount: paidTotal,
      // A comma-joined list: event meta holds scalars, and the next pass reads
      // it back to fence the members of a claimed book.
      meta: { corporationIds: corporationIds.join(","), sourceCurrency },
    },
  };
}

/**
 * Fresh settlements withhold current taxes before arrears and spendable cash.
 * An interrupted legacy turn resumes its original durable journal protocol.
 */
export async function settleCorporateOperatingCash(
  db: Db,
  snapshots: readonly CorpSnapshot[],
  turn: number,
  now: Date,
  lanes: number = OPERATING_CASH_LANES,
  preloadedContext?: TreasuryCashContext | null
): Promise<void> {
  if (!snapshots.length) return;
  return withBankingTelemetryBatch(db, turn, async () => {
    // Old claimed protocols retain their exact receipts; new turns never expose
    // gross modeled earnings or let prior payables consume current withholding.
    const [context, legacy] = await Promise.all([
      preloadedContext === undefined
        ? loadTreasuryCashContext(db, turn)
        : preloadedContext?.treasuryCashLedgerEnabled && !preloadedContext.resetTreasuryTargets
          ? loadResetTreasuryCashTargets(db).then((resetTreasuryTargets) => ({
              ...preloadedContext,
              resetTreasuryTargets,
            }))
          : Promise.resolve(preloadedContext),
      bankMoneyMovesCollection<{ _id: string }>(db).findOne(
        {
          $or: [
            ...["corp-operating-cash", "corp-operating-net-batch", "corp-operating-loss-batch"].map(
              (kind) => ({
                _id: { $gte: `${kind}:${turn}:`, $lt: `${kind}:${turn};` },
              })
            ),
          ],
        },
        { projection: { _id: 1 } }
      ),
    ]);
    if (legacy) return settleCorporateOperatingCashLegacy(db, snapshots, turn, now, lanes, context);
    return settleCorporateTaxPriority(db, snapshots, turn, now, "operating", context);
  });
}

/** Recovery protocol for pre-withholding receipts. Do not use for fresh turns. */
export async function settleCorporateOperatingCashLegacy(
  db: Db,
  snapshots: readonly CorpSnapshot[],
  turn: number,
  now: Date,
  lanes: number = OPERATING_CASH_LANES,
  preloadedContext?: TreasuryCashContext | null
): Promise<void> {
  if (snapshots.length === 0) return;
  const context =
    preloadedContext === undefined ? await loadTreasuryCashContext(db, turn) : preloadedContext;
  if (!context?.treasuryCashLedgerEnabled) {
    throw new Error(
      "Corporate operating cash settlement requires the enabled Treasury cash ledger"
    );
  }

  const ids = snapshots.map((snapshot) => snapshot.corpId);
  const journals = bankMoneyMovesCollection<{
    _id: string;
    event?: { meta?: Record<string, unknown> };
  }>(db);
  const keys = snapshots.flatMap((snapshot) => {
    const base = `corp-operating-cash:${turn}:${snapshot.corpId.toString()}`;
    return [base, `${base}:net`, `${base}:gross`, `${base}:tax`, `${base}:arrears`];
  });
  const existingRows = await journals
    .find({ _id: { $in: keys } }, { projection: { _id: 1, event: 1 } })
    .toArray();
  const existingKeys = new Set<string>();
  const journalByKey = new Map<string, (typeof existingRows)[number]>();
  for (const row of existingRows) {
    existingKeys.add(row._id);
    journalByKey.set(row._id, row);
  }

  // Finish already claimed gross receipts before taking the corporation cash
  // snapshot used for new work. This keeps the read batched while allowing a
  // retry to spend the proceeds it just replayed.
  // Gross receipts touch only their own corporation, so they resume in lanes.
  const grossResumeKeys = [
    ...new Set(
      snapshots.flatMap((snapshot) => {
        const baseKey = `corp-operating-cash:${turn}:${snapshot.corpId.toString()}`;
        const grossKey = `${baseKey}:gross`;
        return existingKeys.has(baseKey) || !existingKeys.has(grossKey) ? [] : [grossKey];
      })
    ),
  ];
  await runInLanes(grossResumeKeys, lanes, async (grossKey) => {
    const resumed = await resumeSettlement(db, grossKey);
    if (resumed.status !== "applied" && resumed.status !== "replayed") {
      throw new Error(resumed.error ?? `Corporate gross receipt ${grossKey} is incomplete`);
    }
  });

  const corporations = await corporationsCollection(db)
    .find(
      { _id: { $in: ids } },
      {
        projection: {
          _id: 1,
          liquidCapital: 1,
          operatingCashArrearsByCurrency: 1,
          federalTaxArrearsAnchorByCountry: 1,
        },
      }
    )
    .toArray();
  const corporationById = new Map<string, (typeof corporations)[number]>();
  const cashByCorpId = new Map<string, number>();
  for (const corp of corporations) {
    const id = corp._id.toString();
    corporationById.set(id, corp);
    cashByCorpId.set(id, corp.liquidCapital);
  }

  // Every Treasury country this call can credit. Legacy receipts and prior
  // tax arrears hold all of them: their destinations are not known up front,
  // and both paths are rare recovery work.
  const treasuryLock = new KeyedQueue();
  const treasuryKey = (country: string) => `federalBudget:${country}`;
  // Unknown destinations must also serialize with each other when the
  // current snapshots and quotes name no Treasury countries.
  const allTreasuryKeys = new Set<string>(["legacy-treasury-recovery"]);
  for (const snapshot of snapshots) {
    for (const [country] of snapshot.federalTaxByCountryAnchor ?? []) {
      allTreasuryKeys.add(treasuryKey(country));
    }
  }
  for (const row of existingRows) {
    for (const destination of readOperatingCashQuote(row.event?.meta)?.taxDestinations ?? []) {
      allTreasuryKeys.add(treasuryKey(destination.country));
    }
  }
  for (const corp of corporations) {
    for (const country of Object.keys(corp.federalTaxArrearsAnchorByCountry ?? {})) {
      allTreasuryKeys.add(treasuryKey(country));
    }
  }

  // Resolve each Treasury document once for the pass. A settlement whose legs
  // and projections name a selector (countryId) makes the journal look the
  // document up again, twice, before it can claim the receipt; naming the same
  // document by id up front writes the identical journal binding without those
  // reads. A country with no Treasury keeps its selector, so the journal still
  // refuses it exactly as before.
  const treasuryIdByCountry = new Map<string, ObjectId>();
  const treasuryCountries = [...allTreasuryKeys]
    .filter((key) => key.startsWith("federalBudget:"))
    .map((key) => key.slice("federalBudget:".length));
  if (treasuryCountries.length) {
    const rows = await federalBudgetCollection<{ _id: ObjectId; countryId: string }>(db)
      .find({ countryId: { $in: treasuryCountries } }, { projection: { _id: 1, countryId: 1 } })
      .toArray();
    for (const row of rows)
      if (!treasuryIdByCountry.has(row.countryId)) treasuryIdByCountry.set(row.countryId, row._id);
  }
  const treasuryFilter = (country: string) => {
    const id = treasuryIdByCountry.get(country);
    return id ? { countryId: country, _id: id } : { countryId: country };
  };
  const treasuryQuoteByCountry = new Map<
    string,
    { currencyCode: CurrencyCode; localPerAnchor: number }
  >();
  const treasuryQuote = (country: string) => {
    const cached = treasuryQuoteByCountry.get(country);
    if (cached) return cached;
    const currencyCode =
      context.treasuryCurrencies.get(country) ??
      COUNTRY_CURRENCY_MAP[country as CountryId] ??
      snapshotTreasuryCurrency({ countryId: country as CountryId });
    const localPerAnchor = treasuryAnchorValuation({
      countryId: country,
      currencyCode,
      preset: context.preset,
      observedRate: context.rates.get(currencyCode),
    }).anchorRate;
    const quote = { currencyCode, localPerAnchor };
    treasuryQuoteByCountry.set(country, quote);
    return quote;
  };

  // A fresh quote from this turn's snapshot; a resumed receipt uses the quote
  // frozen in its journal instead.
  const freshQuote = (snapshot: CorpSnapshot): OperatingCashQuote => {
    const netLocal = snapshot.operatingCashIncomeLocal;
    const sourceCurrency = snapshot.operatingCashCurrency;
    const sourceRate = snapshot.operatingCashLocalPerAnchor;
    if (
      !Number.isFinite(netLocal) ||
      !sourceCurrency ||
      !Number.isFinite(sourceRate) ||
      !(sourceRate! > 0)
    ) {
      throw new Error(`Missing frozen operating cash quote for corporation ${snapshot.corpId}`);
    }
    const taxByCountryAnchor = [
      ...(snapshot.federalTaxByCountryAnchor ?? new Map<string, number>()).entries(),
    ];
    const taxAnchor = taxByCountryAnchor.reduce((sum, [, amount]) => sum + amount, 0);
    const taxDestinations = taxByCountryAnchor
      .filter(([, amount]) => amount > 0)
      .map(([country, amountAnchor]) => ({ country, amountAnchor, ...treasuryQuote(country) }));
    return {
      netLocal: netLocal!,
      grossLocal: netLocal! + taxAnchor * sourceRate!,
      sourceCurrency: sourceCurrency as CurrencyCode,
      sourceLocalPerAnchor: sourceRate!,
      taxByCountryAnchor,
      taxDestinations,
    } satisfies OperatingCashQuote;
  };

  const settleSnapshot = async (snapshot: CorpSnapshot): Promise<void> => {
    const baseKey = `corp-operating-cash:${turn}:${snapshot.corpId.toString()}`;

    // Resume receipts created by the previous implementation before starting
    // the split gross/tax protocol. Its original journal already contains both
    // legs, so applying a second withholding would double-charge the corp.
    if (existingKeys.has(baseKey)) {
      const resumed = await treasuryLock.run(allTreasuryKeys, () => resumeSettlement(db, baseKey));
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(
          resumed.error ?? `Corporate operating cash receipt ${baseKey} is incomplete`
        );
      }
      return;
    }

    // A combined receipt is complete on its own: it never pairs with a later
    // withholding, so a resume finishes it and stops.
    const netKey = `${baseKey}:net`;
    if (existingKeys.has(netKey)) {
      const resumed = await treasuryLock.run(allTreasuryKeys, () => resumeSettlement(db, netKey));
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(resumed.error ?? `Corporate net operating receipt ${netKey} is incomplete`);
      }
      return;
    }

    const grossKey = `${baseKey}:gross`;
    const taxKey = `${baseKey}:tax`;
    const frozenRecord = journalByKey.get(grossKey) ?? journalByKey.get(taxKey);
    const savedQuote = readOperatingCashQuote(frozenRecord?.event?.meta);
    if (existingKeys.has(grossKey) && !savedQuote) {
      throw new Error(`Gross receipt ${grossKey} has no complete frozen operating quote`);
    }
    if (!existingKeys.has(grossKey) && existingKeys.has(taxKey) && !savedQuote) {
      const resumed = await treasuryLock.run(allTreasuryKeys, () => resumeSettlement(db, taxKey));
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(resumed.error ?? `Corporate tax receipt ${taxKey} is incomplete`);
      }
      return;
    }
    const quote = savedQuote ?? freshQuote(snapshot);
    const {
      sourceCurrency,
      sourceLocalPerAnchor: sourceRate,
      taxByCountryAnchor,
      taxDestinations,
      grossLocal,
    } = quote;
    const taxByCountry = new Map(taxByCountryAnchor);
    const taxAnchor = taxByCountryAnchor.reduce((sum, [, amount]) => sum + amount, 0);
    const taxSourceLocal = taxAnchor * sourceRate;
    let availableCash = cashByCorpId.get(snapshot.corpId.toString()) ?? 0;
    const originalCorp = corporationById.get(snapshot.corpId.toString());
    const hasOperatingArrears = Object.values(
      originalCorp?.operatingCashArrearsByCurrency ?? {}
    ).some((amount) => amount > 0);
    const hasTaxArrears = Object.values(originalCorp?.federalTaxArrearsAnchorByCountry ?? {}).some(
      (amount) => amount > 0
    );

    // One receipt instead of two when the outcome cannot differ. The split
    // protocol credits gross, then withholds tax guarded by cash >= tax. With
    // no prior payables to settle in between, non-negative net income and
    // non-negative cash, that guard always passes, so minting gross and
    // crediting the corporation its net and each Treasury its tax in one move
    // lands the same balances with about half the journal round trips. Every
    // other case, and any replay of the split protocol, keeps the two moves.
    const settlesNet =
      !savedQuote &&
      !existingKeys.has(grossKey) &&
      !existingKeys.has(taxKey) &&
      !hasOperatingArrears &&
      !hasTaxArrears &&
      grossLocal > 0 &&
      taxSourceLocal > 0 &&
      quote.netLocal >= 0 &&
      availableCash >= 0 &&
      taxByCountryAnchor.every(([, amount]) => amount >= 0) &&
      taxDestinations.length > 0 &&
      taxDestinations.every((destination) => treasuryIdByCountry.has(destination.country));
    if (settlesNet) {
      const valuation = { currencyCode: sourceCurrency, localPerAnchor: sourceRate };
      const corporationLocal = grossLocal - taxSourceLocal;
      const legs: BankingTransition["legs"] = [
        {
          kind: "mint",
          amount: grossLocal,
          valuation,
          note: "Realized modeled gross operating receipts",
        },
      ];
      if (corporationLocal > 0) {
        legs.push({
          kind: "credit",
          amount: corporationLocal,
          valuation,
          collection: "corporations",
          filter: { _id: oid(snapshot.corpId.toString()) },
          path: "liquidCapital",
          note: "Credit realized operating receipts net of tax withholding",
        });
      }
      const projections: TransitionProjection[] = [];
      for (const destination of taxDestinations) {
        const treasuryLocal = destination.amountAnchor * destination.localPerAnchor;
        const resetTarget = context.resetTreasuryTargets?.get(destination.country);
        if (resetTarget) {
          legs.push({
            kind: "credit",
            amount: treasuryLocal,
            valuation: {
              currencyCode: destination.currencyCode,
              localPerAnchor: destination.localPerAnchor,
            },
            collection: resetTarget.collection,
            filter: resetTarget.filter,
            path: resetTarget.path,
            note: "Deliver withheld corporate tax into spendable Treasury cash",
          });
          projections.push({
            collection: "federalBudget",
            filter: treasuryFilter(destination.country),
            update: { $inc: { treasuryBalance: treasuryLocal }, $set: { updatedAt: now } },
            note: "Keep signed fiscal position aligned with withheld corporate tax",
          });
        } else {
          legs.push({
            kind: "credit",
            amount: treasuryLocal,
            valuation: {
              currencyCode: destination.currencyCode,
              localPerAnchor: destination.localPerAnchor,
            },
            collection: "federalBudget",
            filter: treasuryFilter(destination.country),
            path: "treasuryCashLocal",
            inc: { treasuryBalance: treasuryLocal },
            note: "Deliver withheld corporate tax into spendable Treasury cash and fiscal position",
          });
        }
      }
      const transition: BankingTransition = {
        key: netKey,
        kind: "corporate_operating_net_receipt",
        turn,
        currency: sourceCurrency as CurrencyCode,
        legs,
        projections,
        event: {
          kind: "monetary.executed",
          command: "turn.corporation.operatingNetCash",
          subjectType: "corporation",
          subjectId: snapshot.corpId.toString(),
          amount: corporationLocal,
          meta: {
            grossOperatingCashLocal: grossLocal,
            federalTaxAnchor: taxAnchor,
            sourceCurrency,
            sourceLocalPerAnchor: sourceRate,
            operatingCashQuote: JSON.stringify(quote),
          },
        },
      };
      const destinationKeys = taxDestinations.map((destination) =>
        treasuryKey(destination.country)
      );
      const settled = await treasuryLock.run(destinationKeys, () =>
        settleTransition(db, transition)
      );
      if (settled.status !== "applied" && settled.status !== "replayed") {
        throw new Error(settled.error ?? `Corporate net operating receipt ${netKey} is incomplete`);
      }
      return;
    }
    if (existingKeys.has(grossKey)) {
      // Existing quote is restored from the durable gross/loss journal above;
      // cash was refreshed in one batched corporation read after resume.
    } else if (grossLocal > 0) {
      const valuation = { currencyCode: sourceCurrency, localPerAnchor: sourceRate };
      const transition: BankingTransition = {
        key: grossKey,
        kind: "corporate_operating_gross_receipt",
        turn,
        currency: sourceCurrency as CurrencyCode,
        legs: [
          {
            kind: "mint",
            amount: grossLocal,
            valuation,
            note: "Realized modeled gross operating receipts",
          },
          {
            kind: "credit",
            amount: grossLocal,
            valuation,
            collection: "corporations",
            filter: { _id: oid(snapshot.corpId.toString()) },
            path: "liquidCapital",
            note: "Credit realized gross operating receipts before tax withholding",
          },
        ],
        projections: [],
        event: {
          kind: "monetary.executed",
          command: "turn.corporation.operatingGrossCash",
          subjectType: "corporation",
          subjectId: snapshot.corpId.toString(),
          amount: grossLocal,
          meta: {
            grossOperatingCashLocal: grossLocal,
            sourceCurrency,
            sourceLocalPerAnchor: sourceRate,
            operatingCashQuote: JSON.stringify(quote),
          },
        },
      };
      const settled = await settleTransition(db, transition);
      if (settled.status !== "applied" && settled.status !== "replayed") {
        throw new Error(settled.error ?? `Corporate gross receipt ${grossKey} is incomplete`);
      }
      availableCash += grossLocal;
    }

    if (hasOperatingArrears || hasTaxArrears) {
      availableCash = await treasuryLock.run(allTreasuryKeys, () =>
        settlePriorCorporateCashArrears({
          db,
          context,
          corporationId: snapshot.corpId.toString(),
          currencyCode: sourceCurrency as CurrencyCode,
          localPerAnchor: sourceRate,
          turn,
          now,
        })
      );
    }

    if (grossLocal < 0 && !existingKeys.has(grossKey)) {
      // Prior payables settle before the current turn's loss. Any remaining
      // cost becomes a currency-specific payable instead of negative cash.
      const loss = -grossLocal;
      const paidLoss = Math.min(loss, Math.max(0, availableCash));
      const shortfall = loss - paidLoss;
      const legs: BankingTransition["legs"] = [];
      const projections: BankingTransition["projections"] = [];
      const valuation = { currencyCode: sourceCurrency, localPerAnchor: sourceRate };
      if (paidLoss > 0) {
        legs.push(
          {
            kind: "debit",
            amount: paidLoss,
            valuation,
            collection: "corporations",
            filter: { _id: oid(snapshot.corpId.toString()), liquidCapital: { $gte: paidLoss } },
            path: "liquidCapital",
            note: "Pay modeled operating costs from available corporation cash",
          },
          {
            kind: "burn",
            amount: paidLoss,
            valuation,
            note: "Settle funded operating costs outside the corporation",
          }
        );
      }
      if (shortfall > 0) {
        projections.push({
          collection: "corporations",
          filter: { _id: oid(snapshot.corpId.toString()) },
          update: {
            $inc: { [`operatingCashArrearsByCurrency.${sourceCurrency}`]: shortfall },
            $set: {
              [`operatingCashArrearsLastTurnByCurrency.${sourceCurrency}`]: turn,
              updatedAt: now,
            },
          },
          note: "Record the portion of this turn's operating loss not covered by cash",
        });
      }
      const transition: BankingTransition = {
        key: grossKey,
        kind: "corporate_operating_loss",
        turn,
        currency: sourceCurrency as CurrencyCode,
        legs,
        projections,
        event: {
          kind: "monetary.executed",
          command: "turn.corporation.operatingLoss",
          subjectType: "corporation",
          subjectId: snapshot.corpId.toString(),
          amount: -paidLoss,
          meta: {
            grossOperatingCashLocal: grossLocal,
            paidLossLocal: paidLoss,
            shortfallLocal: shortfall,
            sourceCurrency,
            sourceLocalPerAnchor: sourceRate,
            operatingCashQuote: JSON.stringify(quote),
          },
        },
      };
      const settled = await settleTransition(db, transition);
      if (settled.status !== "applied" && settled.status !== "replayed") {
        throw new Error(settled.error ?? `Corporate operating loss ${grossKey} is incomplete`);
      }
    }

    if (!(taxSourceLocal > 0)) return;
    const destinationKeys = taxDestinations.map((destination) => treasuryKey(destination.country));
    const arrearsKey = `${baseKey}:arrears`;
    const recordTaxArrears = async () => {
      if (existingKeys.has(arrearsKey)) {
        const resumed = await resumeSettlement(db, arrearsKey);
        if (resumed.status !== "applied" && resumed.status !== "replayed") {
          throw new Error(resumed.error ?? `Corporate tax arrears ${arrearsKey} is incomplete`);
        }
        return;
      }
      const arrears: BankingTransition = {
        key: arrearsKey,
        kind: "corporate_tax_arrears",
        turn,
        currency: sourceCurrency as CurrencyCode,
        legs: [],
        projections: [
          {
            collection: "corporations",
            filter: { _id: oid(snapshot.corpId.toString()) },
            update: {
              $inc: Object.fromEntries(
                [...taxByCountry]
                  .filter(([, amount]) => amount > 0)
                  .map(([country, amount]) => [
                    `federalTaxArrearsAnchorByCountry.${country}`,
                    amount,
                  ])
              ),
              $set: {
                ...Object.fromEntries(
                  [...taxByCountry]
                    .filter(([, amount]) => amount > 0)
                    .map(([country]) => [`federalTaxArrearsLastTurnByCountry.${country}`, turn])
                ),
                updatedAt: now,
              },
            },
            note: "Record tax amounts due when current operating cash cannot fund withholding",
          },
        ],
        event: {
          kind: "monetary.executed",
          command: "turn.corporation.taxArrears",
          subjectType: "corporation",
          subjectId: snapshot.corpId.toString(),
          amount: 0,
          meta: {
            federalTaxArrearsAnchor: taxAnchor,
            sourceCurrency,
            operatingCashQuote: JSON.stringify(quote),
          },
        },
      };
      const recorded = await settleTransition(db, arrears);
      if (recorded.status !== "applied" && recorded.status !== "replayed") {
        throw new Error(recorded.error ?? `Corporate tax arrears ${arrearsKey} is incomplete`);
      }
      existingKeys.add(arrearsKey);
    };
    if (existingKeys.has(taxKey)) {
      const resumed = await treasuryLock.run(destinationKeys, () => resumeSettlement(db, taxKey));
      if (resumed.status === "rejected") {
        await recordTaxArrears();
        return;
      }
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(resumed.error ?? `Corporate tax receipt ${taxKey} is incomplete`);
      }
      return;
    }

    const sourceValuation = { currencyCode: sourceCurrency, localPerAnchor: sourceRate };
    const taxLegs: BankingTransition["legs"] = [
      {
        kind: "debit",
        amount: taxSourceLocal,
        valuation: sourceValuation,
        collection: "corporations",
        filter: { _id: oid(snapshot.corpId.toString()), liquidCapital: { $gte: taxSourceLocal } },
        path: "liquidCapital",
        note: "Withhold corporate tax from available realized operating cash",
      },
    ];
    const taxProjections: TransitionProjection[] = [];
    for (const destination of taxDestinations) {
      const {
        country,
        amountAnchor,
        currencyCode: treasuryCurrency,
        localPerAnchor: treasuryRate,
      } = destination;
      const treasuryLocal = amountAnchor * treasuryRate;
      const treasuryValuation = { currencyCode: treasuryCurrency, localPerAnchor: treasuryRate };
      const resetTarget = context.resetTreasuryTargets?.get(country);
      if (resetTarget) {
        taxLegs.push({
          kind: "credit",
          amount: treasuryLocal,
          valuation: treasuryValuation,
          collection: resetTarget.collection,
          filter: resetTarget.filter,
          path: resetTarget.path,
          note: "Deliver the payer-funded tax into spendable Treasury cash",
        });
        taxProjections.push({
          collection: "federalBudget",
          filter: treasuryFilter(country),
          update: { $inc: { treasuryBalance: treasuryLocal }, $set: { updatedAt: now } },
          note: "Keep signed fiscal position aligned with withheld corporate tax",
        });
      } else {
        taxLegs.push({
          kind: "credit",
          amount: treasuryLocal,
          valuation: treasuryValuation,
          collection: "federalBudget",
          filter: treasuryFilter(country),
          path: "treasuryCashLocal",
          // The signed fiscal-position total moves in the same write as the cash,
          // under the leg's own receipt, instead of a second guarded projection
          // (seven more round trips per tax payment) to the same document.
          inc: { treasuryBalance: treasuryLocal },
          note: "Deliver the payer-funded tax into spendable Treasury cash and fiscal position",
        });
      }
    }
    const taxTransition: BankingTransition = {
      key: taxKey,
      kind: "corporate_tax_withholding",
      turn,
      currency: sourceCurrency as CurrencyCode,
      legs: taxLegs,
      projections: taxProjections,
      event: {
        kind: "monetary.executed",
        command: "turn.corporation.taxWithholding",
        subjectType: "corporation",
        subjectId: snapshot.corpId.toString(),
        amount: taxSourceLocal,
        meta: {
          federalTaxAnchor: taxAnchor,
          sourceCurrency,
          sourceLocalPerAnchor: sourceRate,
          operatingCashQuote: JSON.stringify(quote),
        },
      },
    };
    const taxed = await treasuryLock.run(destinationKeys, () =>
      settleTransition(db, taxTransition)
    );
    if (taxed.status === "rejected") {
      // Withholding that the corporation cannot fund is a payable, not a
      // Treasury receipt. Persist it once and let the ordinary insolvency path
      // see the shortfall; never mint the missing government cash.
      await recordTaxArrears();
      return;
    }
    if (taxed.status !== "applied" && taxed.status !== "replayed") {
      throw new Error(taxed.error ?? `Corporate tax receipt ${taxKey} is incomplete`);
    }
  };

  // Solvent profitable corporations with no payables settle many at a time.
  // Their receipt is credit-only (mint gross; credit the corporation its net
  // and each Treasury its tax), so no leg can be refused, and corporations
  // owing the same Treasuries can share one receipt. The batch key hashes its
  // members; any batch already claimed this turn resumes first and fences its
  // members out of new work, so a retried pass never settles a corporation
  // twice. Everything else keeps its own receipts below.
  const batchPrefix = `corp-operating-net-batch:${turn}:`;
  const claimedBatches = await journals
    .find<{
      _id: string;
      legs?: { collection?: string; filter?: { _id?: unknown } }[];
    }>({ _id: { $regex: `^${batchPrefix}` } }, { projection: { _id: 1, legs: 1 } })
    .toArray();
  const batchedCorpIds = new Set<string>();
  for (const row of claimedBatches) {
    for (const leg of row.legs ?? [])
      if (leg.collection === "corporations" && leg.filter?._id !== undefined)
        batchedCorpIds.add(String(leg.filter._id));
  }
  await runInLanes(
    claimedBatches.map((row) => row._id),
    lanes,
    async (key) => {
      const resumed = await treasuryLock.run(allTreasuryKeys, () => resumeSettlement(db, key));
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(resumed.error ?? `Corporate net operating batch ${key} is incomplete`);
      }
    }
  );

  const snapshotCount = new Map<string, number>();
  for (const snapshot of snapshots) {
    const id = snapshot.corpId.toString();
    snapshotCount.set(id, (snapshotCount.get(id) ?? 0) + 1);
  }
  const batchable = new Map<string, { snapshot: CorpSnapshot; quote: OperatingCashQuote }[]>();
  for (const snapshot of snapshots) {
    const id = snapshot.corpId.toString();
    if (snapshotCount.get(id) !== 1 || batchedCorpIds.has(id)) continue;
    const baseKey = `corp-operating-cash:${turn}:${id}`;
    if (
      [baseKey, `${baseKey}:net`, `${baseKey}:gross`, `${baseKey}:tax`, `${baseKey}:arrears`].some(
        (key) => existingKeys.has(key)
      )
    )
      continue;
    const corp = corporationById.get(id);
    if (
      Object.values(corp?.operatingCashArrearsByCurrency ?? {}).some((amount) => amount > 0) ||
      Object.values(corp?.federalTaxArrearsAnchorByCountry ?? {}).some((amount) => amount > 0)
    )
      continue;
    let quote: OperatingCashQuote;
    try {
      quote = freshQuote(snapshot);
    } catch {
      // The corporation's own receipts below report the missing quote.
      continue;
    }
    const taxAnchor = quote.taxByCountryAnchor.reduce((sum, [, amount]) => sum + amount, 0);
    const taxSourceLocal = taxAnchor * quote.sourceLocalPerAnchor;
    // A negative net (tax above this turn's receipts) still batches when the
    // corporation's cash covers it: one guarded debit instead of separate gross
    // and tax receipts. On a funded turn the producer market has already paid
    // the corporation its operating profit, so most nets are negative.
    const cash = cashByCorpId.get(id) ?? 0;
    // Losses batch too when cash covers them: the corporation pays its whole
    // net, the loss leaves through the batch burn and the tax reaches the
    // Treasury, exactly as the separate loss and tax receipts would. A loss
    // cash cannot cover keeps the per-corporation path and its arrears.
    if (
      !Number.isFinite(quote.grossLocal) ||
      !(taxSourceLocal >= 0) ||
      !(quote.netLocal >= 0 || cash >= -quote.netLocal) ||
      !(cash >= 0) ||
      !quote.taxByCountryAnchor.every(([, amount]) => amount >= 0) ||
      (taxSourceLocal > 0 && quote.taxDestinations.length === 0) ||
      !quote.taxDestinations.every((destination) => treasuryIdByCountry.has(destination.country)) ||
      (quote.grossLocal === 0 && quote.netLocal === 0)
    )
      continue;
    // One mint leg per batch: members share a source currency and rate, and
    // the same Treasury set.
    const group = [
      quote.sourceCurrency,
      quote.sourceLocalPerAnchor,
      quote.taxDestinations
        .map((d) => `${d.country}:${d.currencyCode}:${d.localPerAnchor}`)
        .sort()
        .join(","),
    ].join("|");
    batchable.set(group, [...(batchable.get(group) ?? []), { snapshot, quote }]);
  }

  const batches = [...batchable.values()].flatMap((members) =>
    Array.from({ length: Math.ceil(members.length / NET_BATCH_SIZE) }, (_, i) =>
      members.slice(i * NET_BATCH_SIZE, (i + 1) * NET_BATCH_SIZE)
    )
  );
  for (const members of batches)
    for (const { snapshot } of members) batchedCorpIds.add(snapshot.corpId.toString());
  await runInLanes(batches, lanes, async (members) => {
    const { sourceCurrency, sourceLocalPerAnchor: sourceRate } = members[0].quote;
    const valuation = { currencyCode: sourceCurrency, localPerAnchor: sourceRate };
    const ids = members.map(({ snapshot }) => snapshot.corpId.toString());
    const key = `${batchPrefix}${createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 32)}`;
    let grossLocal = 0;
    let lossLocal = 0;
    const legs: BankingTransition["legs"] = [];
    const treasuryLocal = new Map<string, number>();
    for (const { snapshot, quote } of members) {
      const taxAnchor = quote.taxByCountryAnchor.reduce((sum, [, amount]) => sum + amount, 0);
      const corporationLocal = quote.grossLocal - taxAnchor * sourceRate;
      if (quote.grossLocal >= 0) grossLocal += quote.grossLocal;
      else lossLocal += -quote.grossLocal;
      if (corporationLocal > 0)
        legs.push({
          kind: "credit",
          amount: corporationLocal,
          valuation,
          collection: "corporations",
          filter: { _id: oid(snapshot.corpId.toString()) },
          path: "liquidCapital",
          note: "Credit realized operating receipts net of tax withholding",
        });
      else if (corporationLocal < 0)
        legs.push({
          kind: "debit",
          amount: -corporationLocal,
          valuation,
          collection: "corporations",
          filter: {
            _id: oid(snapshot.corpId.toString()),
            liquidCapital: { $gte: -corporationLocal },
          },
          path: "liquidCapital",
          note: "Withhold corporate tax above this turn's receipts from available cash",
        });
      for (const destination of quote.taxDestinations)
        treasuryLocal.set(
          destination.country,
          (treasuryLocal.get(destination.country) ?? 0) +
            destination.amountAnchor * destination.localPerAnchor
        );
    }
    if (lossLocal > 0)
      legs.push({
        kind: "burn",
        amount: lossLocal,
        valuation,
        note: "Settle funded operating costs outside the corporations",
      });
    if (grossLocal > 0)
      legs.unshift({
        kind: "mint",
        amount: grossLocal,
        valuation,
        note: "Realized modeled gross operating receipts",
      });
    const batchProjections: TransitionProjection[] = [];
    for (const destination of members[0].quote.taxDestinations) {
      const amount = treasuryLocal.get(destination.country) ?? 0;
      if (!(amount > 0)) continue;
      const resetTarget = context.resetTreasuryTargets?.get(destination.country);
      if (resetTarget) {
        legs.push({
          kind: "credit",
          amount,
          valuation: {
            currencyCode: destination.currencyCode,
            localPerAnchor: destination.localPerAnchor,
          },
          collection: resetTarget.collection,
          filter: resetTarget.filter,
          path: resetTarget.path,
          note: "Deliver withheld corporate tax into spendable Treasury cash",
        });
        batchProjections.push({
          collection: "federalBudget",
          filter: treasuryFilter(destination.country),
          update: { $inc: { treasuryBalance: amount }, $set: { updatedAt: now } },
          note: "Keep signed fiscal position aligned with withheld corporate tax",
        });
      } else {
        legs.push({
          kind: "credit",
          amount,
          valuation: {
            currencyCode: destination.currencyCode,
            localPerAnchor: destination.localPerAnchor,
          },
          collection: "federalBudget",
          filter: treasuryFilter(destination.country),
          path: "treasuryCashLocal",
          inc: { treasuryBalance: amount },
          note: "Deliver withheld corporate tax into spendable Treasury cash and fiscal position",
        });
      }
    }
    const transition: BankingTransition = {
      key,
      kind: "corporate_operating_net_batch",
      turn,
      currency: sourceCurrency,
      legs,
      // Each member corporation and Treasury appears once, so the debits (a
      // funded turn's usual negative nets) deliver in fixed round trips too.
      batchIndependentDebits: true,
      projections: batchProjections,
      event: {
        kind: "monetary.executed",
        command: "turn.corporation.operatingNetCashBatch",
        subjectType: "corporation",
        subjectId: ids[0],
        amount: grossLocal,
        meta: { corporations: ids.length, sourceCurrency, sourceLocalPerAnchor: sourceRate },
      },
    };
    const settled = await treasuryLock.run(
      members[0].quote.taxDestinations.map((destination) => treasuryKey(destination.country)),
      () => settleTransition(db, transition)
    );
    if (settled.status !== "applied" && settled.status !== "replayed") {
      throw new Error(settled.error ?? `Corporate net operating batch ${key} is incomplete`);
    }
  });

  // The other large cohort: corporations whose cash cannot fund their net. The
  // serial protocol gives each of them a loss receipt, a withholding receipt
  // that its own guard refuses, and a tax-arrears receipt, so a downturn costs
  // a dozen round trips per corporation. Claimed waves resume first and fence
  // their members out, exactly as the net batches do above.
  const lossBatchPrefix = `corp-operating-loss-batch:${turn}:`;
  const claimedLossBatches = await journals
    .find<{
      _id: string;
      event?: { meta?: { corporationIds?: string | string[] } };
    }>({ _id: { $regex: `^${lossBatchPrefix}` } }, { projection: { _id: 1, event: 1 } })
    .toArray();
  const lossBatchedCorpIds = new Set<string>();
  for (const row of claimedLossBatches) {
    // The members are fenced like the net batch's, so a resumed wave is the
    // only receipt they ever get this turn.
    const members = row.event?.meta?.corporationIds;
    const ids = Array.isArray(members) ? members : (members ?? "").split(",").filter(Boolean);
    for (const id of ids) {
      lossBatchedCorpIds.add(id);
      batchedCorpIds.add(id);
    }
  }
  await runInLanes(
    claimedLossBatches.map((row) => row._id),
    lanes,
    async (key) => {
      const resumed = await treasuryLock.run(allTreasuryKeys, () => resumeSettlement(db, key));
      if (resumed.status !== "applied" && resumed.status !== "replayed") {
        throw new Error(resumed.error ?? `Corporate operating loss batch ${key} is incomplete`);
      }
    }
  );

  const lossBatchable = new Map<string, OperatingLossMember[]>();
  for (const snapshot of snapshots) {
    const id = snapshot.corpId.toString();
    if (snapshotCount.get(id) !== 1 || batchedCorpIds.has(id) || lossBatchedCorpIds.has(id))
      continue;
    const baseKey = `corp-operating-cash:${turn}:${id}`;
    if (
      [baseKey, `${baseKey}:net`, `${baseKey}:gross`, `${baseKey}:tax`, `${baseKey}:arrears`].some(
        (key) => existingKeys.has(key)
      )
    )
      continue;
    const corp = corporationById.get(id);
    // Prior payables settle before this turn's loss, so those keep their own
    // ordered receipts.
    if (
      Object.values(corp?.operatingCashArrearsByCurrency ?? {}).some((amount) => amount > 0) ||
      Object.values(corp?.federalTaxArrearsAnchorByCountry ?? {}).some((amount) => amount > 0)
    )
      continue;
    let quote: OperatingCashQuote;
    try {
      quote = freshQuote(snapshot);
    } catch {
      // The corporation's own receipts below report the missing quote.
      continue;
    }
    // Only the loss shape: this turn's receipts do not cover the withheld tax,
    // so the corporation's whole operating cash figure is a cost. A corporation
    // whose gross is positive first receives that gross through a credit
    // receipt, which cannot share a move with another corporation's debit.
    if (!(Number.isFinite(quote.grossLocal) && quote.grossLocal < 0)) continue;
    const cash = cashByCorpId.get(id) ?? 0;
    if (!(cash >= 0)) continue;
    if (!quote.taxByCountryAnchor.every(([, amount]) => amount >= 0)) continue;
    const loss = -quote.grossLocal;
    const paidLoss = Math.min(loss, cash);
    const member: OperatingLossMember = {
      corpId: id,
      quote,
      paidLoss,
      shortfall: loss - paidLoss,
    };
    // One wave per source currency and rate: the book's valuation and its burn
    // are shared, and its debits are all in that currency.
    const group = `${quote.sourceCurrency}|${quote.sourceLocalPerAnchor}`;
    lossBatchable.set(group, [...(lossBatchable.get(group) ?? []), member]);
  }
  const lossWaves = [...lossBatchable.values()].flatMap((members) =>
    Array.from({ length: Math.ceil(members.length / NET_BATCH_SIZE) }, (_, i) =>
      members.slice(i * NET_BATCH_SIZE, (i + 1) * NET_BATCH_SIZE)
    )
  );
  for (const members of lossWaves) for (const member of members) batchedCorpIds.add(member.corpId);
  await runInLanes(lossWaves, lanes, async (members) => {
    const ids = members.map((member) => member.corpId);
    const key = `${lossBatchPrefix}${createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 32)}`;
    const settled = await settleTransition(
      db,
      operatingLossBatchTransition({ members, key, turn, now })
    );
    if (settled.status !== "applied" && settled.status !== "replayed") {
      throw new Error(settled.error ?? `Corporate operating loss batch ${key} is incomplete`);
    }
  });

  // A corporation's receipts stay strictly ordered (gross, prior arrears,
  // loss, tax), and a corporation listed twice settles its entries in input
  // order inside one task, so its idempotency keys never race themselves.
  const snapshotsByCorp = new Map<string, CorpSnapshot[]>();
  for (const snapshot of snapshots) {
    const id = snapshot.corpId.toString();
    if (batchedCorpIds.has(id)) continue;
    const group = snapshotsByCorp.get(id);
    if (group) group.push(snapshot);
    else snapshotsByCorp.set(id, [snapshot]);
  }
  const groups = interleaveByKey([...snapshotsByCorp.values()], (group) =>
    group
      .flatMap((snapshot) => Array.from(snapshot.federalTaxByCountryAnchor?.keys() ?? []))
      .sort()
      .join(",")
  );
  await runInLanes(groups, lanes, async (group) => {
    for (const snapshot of group) await settleSnapshot(snapshot);
  });
}
