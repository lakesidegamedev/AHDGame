import type { AnyBulkWriteOperation } from "mongodb";
import type { FederalBudget } from "@/lib/db/types";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { createHash } from "node:crypto";
import {
  organizationCashContext,
  organizationLocalPerAnchor,
  organizationTreasuryLocalPerAnchor,
  settleOrganizationFundedCashMove,
  withOrganizationCashBatch,
  witnessOrganizationCash,
  type OrganizationCashOptions,
} from "./cashLedger";
import { ObjectId, type Db } from "mongodb";
import { type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { getGdpAnchorRate, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import {
  DEFAULT_ORG_DUES_RATE_ANNUAL,
  INTERNATIONAL_ORGANIZATIONS,
  MAX_ORG_DUES_RATE_ANNUAL,
  MIN_ORG_DUES_RATE_ANNUAL,
  ORG_DUES_TURNS_PER_YEAR,
  type InternationalOrganizationId,
} from "@/lib/constants/internationalOrganizations";
import { getOrganizationFundsCollection } from "@/lib/db/collections";
import { loadOrganizationDef } from "@/lib/internationalOrganizations/service";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { fundedOrganizationCashWitnesses } from "./fundedCashWitness";

/** Per-turn USD dues a member owes given its USD GDP + the org's annual rate. */
export function memberDueUsd(gdpUsd: number, duesRateAnnual: number): number {
  if (!(gdpUsd > 0) || !(duesRateAnnual > 0)) return 0;
  return (gdpUsd * duesRateAnnual) / ORG_DUES_TURNS_PER_YEAR;
}

/**
 * Convert a country's local-currency amount to USD (USD = local × rate).
 * `preset` selects the era's rate; see `getGdpAnchorRate`.
 */
export function localToUsd(country: CountryId, amountLocal: number, preset?: string): number {
  if (!(amountLocal > 0)) return 0;
  return Math.round(amountLocal * getGdpAnchorRate(country, preset));
}

/**
 * Convert an amount from one country's local currency to another's, via USD
 * (USD = local × rate ⇒ toLocal = amount × fromRate / toRate). Same country → no-op.
 */
export function convertLocal(
  from: CountryId,
  to: CountryId,
  amount: number,
  preset?: string
): number {
  if (!(amount > 0)) return 0;
  if (from === to) return Math.round(amount);
  const fromRate = getGdpAnchorRate(from, preset);
  const toRate = getGdpAnchorRate(to, preset);
  return Math.round((amount * fromRate) / toRate);
}

/**
 * The country whose local currency an org's fund is denominated in: its first
 * founding member. Built-ins resolve from the constant (EU → DE/euro, NATO/UN →
 * US/USD); custom orgs from their stored founding members (the founder). US fallback.
 */
export async function resolveOrgFundCurrencyCountry(
  db: Db,
  organizationId: InternationalOrganizationId
): Promise<CountryId> {
  const builtin =
    INTERNATIONAL_ORGANIZATIONS[organizationId as keyof typeof INTERNATIONAL_ORGANIZATIONS];
  if (builtin) return (builtin.foundingMembers[0] as CountryId) ?? "US";
  const def = await loadOrganizationDef(db, organizationId);
  return (def?.foundingMembers?.[0] as CountryId) ?? "US";
}

/** Clamp a proposed annual dues rate to the allowed band. */
export function clampDuesRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_ORG_DUES_RATE_ANNUAL;
  return Math.min(MAX_ORG_DUES_RATE_ANNUAL, Math.max(MIN_ORG_DUES_RATE_ANNUAL, rate));
}

/**
 * Read an org's fund: balance (founding-currency), dues rate, and the currency
 * country. Defaults when the doc is absent (resolving the currency country from
 * the org). `balanceUsd` legacy docs fall back numerically.
 */
export async function getOrganizationFund(
  db: Db,
  organizationId: InternationalOrganizationId
): Promise<{ balanceLocal: number; duesRateAnnual: number; currencyCountryId: CountryId }> {
  const col = await getOrganizationFundsCollection(db);
  const row = await col.findOne({ organizationId });
  const currencyCountryId =
    row?.currencyCountryId ?? (await resolveOrgFundCurrencyCountry(db, organizationId));
  return {
    // `balanceUsd` fallback covers pre-rename docs (built-ins sit at rate 1.0).
    balanceLocal: row?.balanceLocal ?? (row as { balanceUsd?: number } | null)?.balanceUsd ?? 0,
    duesRateAnnual: row?.duesRateAnnual ?? DEFAULT_ORG_DUES_RATE_ANNUAL,
    currencyCountryId,
  };
}

/** Set an org's dues rate (clamped); creates the fund row if absent. */
export async function setOrganizationDuesRate(
  db: Db,
  organizationId: InternationalOrganizationId,
  rate: number
): Promise<void> {
  const col = await getOrganizationFundsCollection(db);
  const currencyCountryId = await resolveOrgFundCurrencyCountry(db, organizationId);
  await col.updateOne(
    { organizationId },
    {
      $set: { duesRateAnnual: clampDuesRate(rate), updatedAt: new Date() },
      $setOnInsert: { _id: new ObjectId(), organizationId, balanceLocal: 0, currencyCountryId },
    },
    { upsert: true }
  );
}

/**
 * Charge per-turn dues from each member's treasury into the org fund. Each
 * member is debited its due in its OWN local currency; the fund is credited the
 * total converted into the FUND's (founding) currency. Returns the fund-currency
 * total charged.
 */
export async function chargeOrganizationDues(
  db: Db,
  organizationId: InternationalOrganizationId,
  memberGdpUsd: { countryId: CountryId; gdpUsd: number }[],
  options?: OrganizationCashOptions
): Promise<number> {
  if (memberGdpUsd.length === 0) return 0;
  const turn = options?.turn ?? options?.context?.turn ?? (await getCurrentTurn(db));
  const phase = `organization-dues-${createHash("sha256").update(organizationId).digest("hex")}`;
  return withTurnValueSettlement(db, phase, turn, (db) =>
    chargeOrganizationDuesWork(db, organizationId, memberGdpUsd, options)
  );
}
async function chargeOrganizationDuesWork(
  db: Db,
  organizationId: InternationalOrganizationId,
  memberGdpUsd: { countryId: CountryId; gdpUsd: number }[],
  options?: OrganizationCashOptions
): Promise<number> {
  const { duesRateAnnual, currencyCountryId } = await getOrganizationFund(db, organizationId);
  if (!(duesRateAnnual > 0) || memberGdpUsd.length === 0) return 0;
  const context = await organizationCashContext(db, options);
  return withOrganizationCashBatch(db, context, async (batch) => {
    const preset = context?.preset ?? (await loadWorldPreset(db));
    const now = new Date();
    const budget = federalBudgetCollection(db);
    let totalFund = 0;
    const fundedCash = batch?.treasuryCashLedgerEnabled === true;

    if (
      fundedCash &&
      batch &&
      memberGdpUsd.some((member) => {
        const due = memberDueUsd(member.gdpUsd, duesRateAnnual);
        return due > 0 && Math.round(due / getGdpAnchorRate(member.countryId, preset)) > 0;
      })
    ) {
      const fundCollection = await getOrganizationFundsCollection(db);
      await fundCollection.updateOne(
        { organizationId },
        {
          $setOnInsert: {
            _id: new ObjectId(),
            organizationId,
            balanceLocal: 0,
            duesRateAnnual,
            currencyCountryId,
          },
        },
        { upsert: true }
      );
    }
    const memberBudgets = await budget
      .find(
        { countryId: { $in: memberGdpUsd.map((member) => member.countryId) } },
        { projection: { _id: 1, countryId: 1, treasuryCashLocal: 1 } }
      )
      .toArray();
    const budgetByCountry = new Map(memberBudgets.map((row) => [row.countryId, row]));
    const legacyDebitOps: AnyBulkWriteOperation<FederalBudget>[] = [];
    const legacyCountries = new Set(memberBudgets.map((row) => row.countryId));
    const batchedCountries = new Set<CountryId>();
    const priorKeys =
      fundedCash && batch
        ? await loadOrganizationContributionReceipts(
            db,
            "dues",
            batch.turn,
            organizationId,
            memberGdpUsd.map((m) => m.countryId)
          )
        : new Set<string>();
    if (fundedCash && batch) {
      const fundRate = organizationLocalPerAnchor(batch, currencyCountryId);
      const members = memberGdpUsd.flatMap((member) => {
        const dueUsd = memberDueUsd(member.gdpUsd, duesRateAnnual);
        const dueLocal = Math.round(dueUsd / getGdpAnchorRate(member.countryId, preset));
        const row = budgetByCountry.get(member.countryId);
        if (
          !(dueLocal > 0) ||
          !row ||
          priorKeys.has(member.countryId) ||
          (row.treasuryCashLocal ?? 0) < dueLocal
        )
          return [];
        const treasuryRate = organizationTreasuryLocalPerAnchor(batch, member.countryId);
        return [
          { member, row, dueLocal, treasuryRate, fundAmount: (dueLocal / treasuryRate) * fundRate },
        ];
      });
      if (members.length > 0) {
        const fundAmount = members.reduce((sum, member) => sum + member.fundAmount, 0);
        const result = await settleTransition(db, {
          key: `organization-dues:${batch.turn}:${organizationId}:batch`,
          kind: "organization_dues",
          turn: batch.turn,
          currency: COUNTRY_CURRENCY_MAP[currencyCountryId] ?? "USD",
          batchIndependentDebits: true,
          legs: [
            ...members.map(({ member, row, dueLocal, treasuryRate }) => ({
              kind: "debit" as const,
              amount: dueLocal,
              valuation: {
                currencyCode:
                  batch.budgetCurrencies.get(member.countryId) ??
                  COUNTRY_CURRENCY_MAP[member.countryId] ??
                  "USD",
                localPerAnchor: treasuryRate,
              },
              collection: "federalBudget",
              filter: { _id: row._id, treasuryCashLocal: { $gte: dueLocal } },
              path: "treasuryCashLocal",
              note: "Fund organization dues from treasury cash",
            })),
            {
              kind: "credit" as const,
              amount: fundAmount,
              valuation: {
                currencyCode: COUNTRY_CURRENCY_MAP[currencyCountryId] ?? "USD",
                localPerAnchor: fundRate,
              },
              collection: "organizationFunds",
              filter: { organizationId },
              path: "balanceLocal",
              note: "Collect member dues",
            },
          ],
          projections: members.flatMap(({ member, dueLocal, treasuryRate, fundAmount }) => [
            ...fundedOrganizationCashWitnesses(
              {
                key: `organization-dues:${batch.turn}:${organizationId}:${member.countryId}`,
                kind: "organization_dues",
                source: {
                  collection: "federalBudget",
                  filter: { countryId: member.countryId },
                  path: "treasuryCashLocal",
                  amount: dueLocal,
                  currencyCode:
                    batch.budgetCurrencies.get(member.countryId) ??
                    COUNTRY_CURRENCY_MAP[member.countryId] ??
                    "USD",
                  localPerAnchor: treasuryRate,
                },
                destination: {
                  collection: "organizationFunds",
                  filter: { organizationId },
                  path: "balanceLocal",
                  amount: fundAmount,
                  currencyCode: COUNTRY_CURRENCY_MAP[currencyCountryId] ?? "USD",
                  localPerAnchor: fundRate,
                },
                sourceTreasuryCountry: member.countryId,
                command: "organization.dues.collect",
              },
              batch
            ),
            {
              collection: "federalBudget",
              filter: { countryId: member.countryId },
              update: { $inc: { treasuryBalance: -dueLocal } },
              note: "Update signed fiscal position after dues",
            },
          ]),
          event: {
            kind: "monetary.executed",
            command: "organization.dues.collect",
            amount: fundAmount,
          },
        });
        if (result.status === "applied" || result.status === "replayed") {
          totalFund += fundAmount;
          for (const { member } of members) batchedCountries.add(member.countryId);
        } else if (result.appliedLegs.length > 0 || result.appliedProjections.length > 0) {
          throw new Error(result.error ?? "Organization dues batch remains partial");
        }
      }
    }
    for (const m of memberGdpUsd) {
      if (batchedCountries.has(m.countryId)) continue;
      const dueUsd = memberDueUsd(m.gdpUsd, duesRateAnnual);
      if (dueUsd <= 0) continue;
      const rate = getGdpAnchorRate(m.countryId, preset);
      const dueLocal = Math.round(dueUsd / rate); // member's own currency (debit)
      if (dueLocal <= 0) continue;
      // CREDIT ONLY WHAT WAS ACTUALLY DEBITED. A member with no `federalBudget`
      // row matches nothing here; crediting the fund anyway would mint money
      // the reconciler cannot attribute. Non-voting members in organisations
      // that levy no tribute can reach this case, so an unmodelled member
      // simply does not contribute. Credit the fund in its (founding) currency.
      if (fundedCash && batch) {
        const row = budgetByCountry.get(m.countryId);
        if (!priorKeys.has(m.countryId) && (!row || (row.treasuryCashLocal ?? 0) < dueLocal))
          continue;
        const treasuryRate = organizationTreasuryLocalPerAnchor(batch, m.countryId);
        const fundRate = organizationLocalPerAnchor(batch, currencyCountryId);
        const fundAmount = (dueLocal / treasuryRate) * fundRate;
        const result = await settleOrganizationFundedCashMove(db, batch, {
          key: `organization-dues:${batch.turn}:${organizationId}:${m.countryId}`,
          kind: "organization_dues",
          source: {
            collection: "federalBudget",
            filter: { countryId: m.countryId, treasuryCashLocal: { $gte: dueLocal } },
            path: "treasuryCashLocal",
            amount: dueLocal,
            currencyCode:
              batch.budgetCurrencies.get(m.countryId) ?? COUNTRY_CURRENCY_MAP[m.countryId] ?? "USD",
            localPerAnchor: treasuryRate,
          },
          destination: {
            collection: "organizationFunds",
            filter: { organizationId },
            path: "balanceLocal",
            amount: fundAmount,
            currencyCode: COUNTRY_CURRENCY_MAP[currencyCountryId] ?? "USD",
            localPerAnchor: fundRate,
          },
          sourceTreasuryCountry: m.countryId,
          command: "organization.dues.collect",
        });
        if (result.status === "applied") {
          totalFund += fundAmount;
        }
      } else {
        if (!legacyCountries.has(m.countryId)) continue;
        legacyDebitOps.push({
          updateOne: {
            filter: { countryId: m.countryId },
            update: { $inc: { treasuryBalance: -dueLocal }, $set: { updatedAt: now } },
          },
        });
        await witnessOrganizationCash(db, batch, {
          kind: "government",
          ref: m.countryId,
          countryId: m.countryId,
          amount: -dueLocal,
          site: "dues_treasury",
          now,
        });
        const fundRate = getGdpAnchorRate(currencyCountryId, preset);
        totalFund += (dueLocal * rate) / fundRate;
      }
    }
    if (legacyDebitOps.length) {
      const debits = await budget.bulkWrite(legacyDebitOps);
      if (debits.matchedCount !== legacyDebitOps.length)
        throw new Error("Organization treasury changed during collection");
    }
    const totalFundRounded = Math.round(totalFund * 100) / 100;
    if (!fundedCash && totalFundRounded > 0) {
      const col = await getOrganizationFundsCollection(db);
      const credit = await col.updateOne(
        { organizationId },
        {
          $inc: { balanceLocal: totalFundRounded },
          $set: { updatedAt: now },
          $setOnInsert: { _id: new ObjectId(), organizationId, duesRateAnnual, currencyCountryId },
        },
        { upsert: true }
      );
      if (credit.modifiedCount > 0 || credit.upsertedCount > 0) {
        await witnessOrganizationCash(db, batch, {
          kind: "org",
          ref: organizationId,
          countryId: currencyCountryId,
          amount: totalFundRounded,
          site: "dues_fund",
          now,
        });
      }
    }
    return totalFundRounded;
  });
}

/** Credit `amountLocal` (already in the fund's currency) into the pooled fund. */
export async function creditOrganizationFund(
  db: Db,
  organizationId: InternationalOrganizationId,
  amountLocal: number,
  options?: OrganizationCashOptions
): Promise<void> {
  if (!(amountLocal > 0)) return;
  const context = await organizationCashContext(db, options);
  const now = new Date();
  const col = await getOrganizationFundsCollection(db);
  const currencyCountryId =
    context?.fundCountries.get(organizationId) ??
    (await resolveOrgFundCurrencyCountry(db, organizationId));
  const credit = await col.updateOne(
    { organizationId },
    {
      $inc: { balanceLocal: Math.round(amountLocal) },
      $set: { updatedAt: now },
      $setOnInsert: {
        _id: new ObjectId(),
        organizationId,
        duesRateAnnual: DEFAULT_ORG_DUES_RATE_ANNUAL,
        currencyCountryId,
      },
    },
    { upsert: true }
  );
  if (credit.modifiedCount > 0 || credit.upsertedCount > 0) {
    await witnessOrganizationCash(db, context, {
      kind: "org",
      ref: organizationId,
      countryId: currencyCountryId,
      amount: Math.round(amountLocal),
      site: "fund_credit",
      now,
    });
  }
}

/**
 * Disburse `amountLocal` (in the fund's currency) only if the balance covers it
 * (atomic guarded update - the fund never goes negative). Returns whether it paid.
 */
export async function disburseFromOrganizationFund(
  db: Db,
  organizationId: InternationalOrganizationId,
  amountLocal: number,
  options?: OrganizationCashOptions
): Promise<boolean> {
  const amount = Math.round(amountLocal);
  if (!(amount > 0)) return false;
  const context = await organizationCashContext(db, options);
  const now = new Date();
  const col = await getOrganizationFundsCollection(db);
  const res = await col.updateOne(
    { organizationId, balanceLocal: { $gte: amount } },
    { $inc: { balanceLocal: -amount }, $set: { updatedAt: now } }
  );
  if (res.modifiedCount > 0) {
    const countryId =
      context?.fundCountries.get(organizationId) ??
      (context ? await resolveOrgFundCurrencyCountry(db, organizationId) : "US");
    await witnessOrganizationCash(db, context, {
      kind: "org",
      ref: organizationId,
      countryId,
      amount: -amount,
      site: "fund_debit",
      now,
    });
  }
  return res.modifiedCount > 0;
}

/** Existing individual receipts retain ownership of their original cash legs. */
export async function loadOrganizationContributionReceipts(
  db: Db,
  kind: "dues" | "tribute",
  turn: number,
  organizationId: string,
  payers: readonly string[]
): Promise<Set<string>> {
  const prefix = `organization-${kind}:${turn}:${organizationId}:`;
  const receipts = await bankMoneyMovesCollection<{ _id: string }>(db)
    .find({ _id: { $in: payers.map((payer) => prefix + payer) } }, { projection: { _id: 1 } })
    .toArray();
  return new Set(receipts.map(({ _id }) => _id.slice(prefix.length)));
}
