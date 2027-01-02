import {
  accountCurrency,
  accountId,
  counterpartyAccount,
  isCampaignWalletTx,
  mintSinkAccount,
  subjectAccount,
  toCampaignWalletAccount,
} from "@/lib/ledger/accounts";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { LedgerEntryInput, LedgerLeg } from "@/lib/ledger/types";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";

/**
 * Phase 1 double-emit shim: derive a shadow ledger entry from a single-entry
 * financialTxLog row.
 *
 * Each tx row is ONE directed movement, producing one 2-leg entry:
 *   - primary leg = the subject's real account (amount = row amount)
 *   - contra leg  = the real counterparty account when derivable (two-sided
 *                   rows), otherwise a mint:/sink: bucket (single-sided rows).
 *
 * Single-sided rows book against `mint:unattributed` / `sink:unattributed` on
 * purpose; that bucket IS the Phase 3 coverage backlog. The shim exists so the
 * reconciler's per-entry conservation check runs over the derivable subset.
 */

const UNATTRIBUTED_REASON = "unattributed";

/**
 * Semantic mint/sink reasons for single-sided rows.
 *
 * A single-entry tx row has no counterparty account, so the shim books its
 * balancing contra leg against a system `mint:`/`sink:` bucket. Assigning a
 * semantic reason moves the top flows out of `unattributed` and gives the
 * money-supply check a per-reason breakdown.
 *
 * Reasons are SHARED across both sides of a real transfer so the money-supply
 * reconciler nets them per currency instead of double-reporting:
 *   - a sovereign coupon/maturity payout (`gov_*_payment`, sink) pairs with
 *     holders' `bond_coupon`/`bond_maturity` receipts (mint) →
 *     `bond_settlement` / `bond_coupon_settlement`;
 *   - a corporation's `corp_tax_paid` (sink) pairs with the government's
 *     `gov_tax_revenue` receipt (mint) → `taxation`.
 * `corp_revenue` is a genuine one-directional inflow from the unmodeled demand
 * side, so it has no matching sink: a `sector_revenue` mint.
 *
 * Anything not listed falls through to `unattributed`.
 */
const REASON_BY_TX_TYPE: Partial<Record<FinancialTxLogEntry["type"], string>> = {
  sponsored_post_payment: "sponsored_news_placement",
  corp_sector_founding: "sector_founding_cash",
  org_cash: "organization_fund_cash",
  org_tribute_mint: "organization_tribute_unmodeled",
  // State-enterprise treasury flows: both sides of a transfer share the flow's
  // reason; a capex grant sinks into the plant it buys.
  soe_remittance: "soe_remittance",
  soe_treasury_draw: "soe_treasury_draw",
  soe_loss_backing: "soe_loss_backing",
  soe_capex_grant: "soe_capex_grant",
  nationalization_compensation: "nationalization_compensation",
  // A fine leaves the corporation into the treasury, which witnesses the same reason.
  corp_fine: "regulatory_fine",
  // A spawned corporation's system-granted treasury has no in-world payer.
  corp_starting_grant: "corporation_starting_grant",
  gov_bond_maturity_payment: "bond_settlement",
  bond_maturity: "bond_settlement",
  // An issuer buyback is early redemption: it pairs with the pool's retiredIn receipt.
  bond_buyback: "bond_settlement",
  gov_coupon_payment: "bond_coupon_settlement",
  bond_coupon: "bond_coupon_settlement",
  bond_pool_inflow: "bond_pool_excluded_liquidity",
  bond_pool_sweep: "bond_pool_excluded_liquidity",
  gov_defense_overdraft: "defense_appropriation_overdraft",
  // This is the issuer-side settlement row paired with dissolution payouts.
  // It records a modeled default loss, not an unexplained money-supply leak.
  bond_default: "bond_default_settlement",
  corp_tax_paid: "taxation",
  gov_tax_revenue: "taxation",
  corp_revenue: "sector_revenue",
  corp_operating_loss: "corporate_operating_loss",
  // The buyer is the defence appropriation sub-account, which the stock-check ledger does
  // not yet model as a real account. Name the contra instead of reporting an unexplained mint.
  defence_contract_payment: "defence_procurement",
  party_dues_received: "party_dues",
  // Org building buys organization, not cash held by anyone: a named sink.
  party_org_building: "organization_building",
  // Genuine one-directional system mint: the new-player checklist completion
  // bonus has no in-world payer, so it is an attributed mint rather than
  // Phase-3 `unattributed` backlog.
  referral_reward: "referral_reward",
  onboarding_reward: "onboarding_reward",
  wallet_stimulus: "wallet_stimulus",
  // The weekly contest prize is the same kind of system mint: no in-world payer.
  contest_prize: "contest_prize",
  // The Discord casino house is a system bank: stakes sink into it and
  // winnings mint out of it under one shared reason, so its net is the house take.
  casino_wager: "casino",
  casino_payout: "casino",
  // World event treasury and wallet payouts and charges have no in-world payer
  // or recipient.
  world_event_payout: "world_event",
  // A petition paid to the treasury: the corporation's row sinks under the same
  // reason the treasury witness mints, since government counterparties have no
  // account id on the row.
  index_listing_lobbying: "index_listing_lobbying",
  // Resource prospecting + extraction contracts. These are single-sided from
  // the payer's perspective - the survey cost / contract fee / royalty leaves
  // the corp (or government treasury) into the state/national budget, which is
  // moved by creditTreasury / a stateBudgets $inc rather than a paired tx row.
  // Attribute the sink so the money-supply check reports them per-reason instead
  // of pooling them in `unattributed`.
  corp_prospecting_cost: "prospecting_cost",
  // Sector tech-tree unlocks. Same shape as prospecting: the cash leaves the
  // corp into R&D spend with no ledger-backed recipient account, so the debit
  // is an attributed sink rather than `unattributed` backlog.
  corp_tech_unlock: "tech_research",
  // Retool and retool-cancel fees leave the corp with no ledger-backed recipient
  // (the foreign-sector spread is routed separately), so attribute the sink.
  corp_sector_retool: "sector_retool",
  govt_prospecting_cost: "prospecting_cost",
  contract_signing_fee: "extraction_contract_fee",
  contract_royalty_payment: "extraction_royalty",
  // Government-side receipts pair the two corp sinks above under the SAME
  // reasons (the corp_tax_paid ↔ gov_tax_revenue "taxation" convention) so the
  // money-supply reconciler nets each transfer instead of double-reporting.
  // Emitted only for national-treasury credits: the government:<countryId>
  // ledger account is backed by federalBudget.treasuryBalance alone
  // (balanceSnapshot.ts), so state-budget credits stay single-sided.
  govt_signing_fee_receipt: "extraction_contract_fee",
  govt_royalty_receipt: "extraction_royalty",
  // Capacity builds (P3a). The contra side of a build debit is the sector's
  // capitalized construction-in-progress, which is an ASSET account the shadow
  // ledger does not (yet) carry - it stock-checks money balances only. Both
  // directions therefore share ONE reason so the money-supply reconciler nets a
  // build against its own refund per currency instead of reporting two
  // unrelated single-sided flows, and so the standing CIP balance shows up as a
  // named, auditable `sink:capacity_capex` bucket rather than sinking into the
  // `unattributed` Phase-3 backlog.
  corp_capacity_build: "capacity_capex",
  corp_capacity_build_refund: "capacity_capex",
  corp_sector_split_cost: "sector_split_campaign",
  corp_union_busting_cost: "union_busting",
  // Prop trading is the same shape as capacity capex: the contra side of a buy
  // is the bank's own trading book, an ASSET account the shadow ledger does not
  // carry. Both directions share ONE reason so the reconciler nets a purchase
  // against its own sale per currency, and the standing book value shows up as
  // a named `sink:prop_book` bucket instead of `unattributed` backlog.
  bank_prop_trade_buy: "prop_book",
  bank_prop_trade_sell: "prop_book",
  // CB margin principal is created/destroyed at the central bank (LOC-style),
  // so both directions share ONE reason and the reconciler nets a draw against
  // its own repayment per currency instead of two unattributed flows.
  bank_cb_margin_draw: "cb_margin",
  bank_cb_margin_repay: "cb_margin",
  // Remediation payback. A genuine one-directional mint with no in-world payer,
  // exactly like onboarding_reward: naming it keeps a heal's credits out of the
  // Phase-3 `unattributed` backlog and makes the money-supply check report the
  // repaid value under its own reason.
  restitution_credit: "restitution",
  // Union PAC payouts: campaign-fund credits from a union treasury. The union
  // is not a ledger account yet, so the character credit is attributed rather
  // than left in the unattributed backlog.
  union_contribution: "union_pac",
  pac_contribution: "pac_fund",
  // Asset exchanges and modeled transfers whose contra account is outside the
  // current money-balance snapshot. Naming them keeps the money-supply report
  // honest without pretending the unmodeled asset account is a mint or sink.
  bond_purchase: "bond_principal_investment",
  corp_dividend: "corporate_dividend",
  corp_salary: "corporate_salary",
  loc_repay: "credit_principal",
  loc_interest: "credit_interest",
  index_fund_subscribe: "fund_subscription",
  // Queue-paid NPP redemptions mirror like any holder redeem when currencies
  // match; this is only the fail-closed fallback for a cross-currency pair.
  index_fund_redeem: "fund_redemption",
  index_fund_dividend: "fund_distribution",
  npp_investment_income: "npp_investment_income",
  // The fund's retained dividend slice: single-sided by construction (the
  // corp evidences net-of-dividend revenue), so this is an attributed mint
  // completing earnings to gross, never unattributed.
  dividend_reinvest: "fund_dividend_retained",
  // #992 tranche 3: cross-fund moves mirror via meta, so the reason is only
  // the fail-closed fallback (cross-currency pair or missing meta).
  fund_transfer: "fund_transfer",
  // A bond sale is the reverse of a purchase (cash from the bond position asset). Share one reason so sales net against purchases per currency. Fund-subject purchase/sale rows land here too, single-sided (bond position is unmodeled) and never mirrored.
  bond_sell: "bond_principal_investment",
  // Capital seeding a new entity. The charter corp debit and the wind-up
  // sponsor return are single-sided by construction (the debit covers seed +
  // fee while the fund receives the seed alone), and the charter path books
  // the fund's seed receipt as its own fund-subject row under this same type,
  // so both directions share ONE reason and the money-supply check nets a
  // seeding against its return per currency instead of pooling both in
  // `unattributed`.
  corp_capital_seed: "seed_capital",
  sovereign_bailout_disbursement: "sovereign_bailout_funding",
  sovereign_monetization: "sovereign_monetization",
  // Order-book escrow. The debit is a reservation, not destruction: the
  // standing escrow reads as a named sink bucket (same convention as
  // capacity_capex), and the refund shares the reason so a placement nets
  // against its own cancel per currency instead of pooling in `unattributed`.
  stock_order_escrow: "order_escrow",
  stock_order_refund: "order_escrow",
  corp_escrow_funding: "escrow_transfer",
  corp_escrow_withdrawal: "escrow_transfer",
  corp_group_relief: "corporate_group_transfer",
  caucus_tax_debit: "party_internal_transfer",
  pension_benefit: "pension_transfer",
  // One-directional modeled income channels with no payer account in the
  // current balance-snapshot scope.
  office_income: "public_salary",
  savings_interest: "deposit_interest",
  fundraise_credit: "political_fundraising",
  // New-character endowment: no in-world payer.
  starting_capital: "starting_capital",
  // Both directions share one reason so a deposit nets against a withdrawal per
  // currency; the savings side of the move has no leg of its own here.
  savings_deposit: "savings_account_transfer",
  savings_withdrawal: "savings_account_transfer",
  // The issuer's receipt is the same principal the buyers' bond_purchase rows
  // pay, so it shares their reason and the two net per currency.
  bond_issuance: "bond_principal_investment",
  // The row witnesses only the sold currency. The bought side has no row, so the
  // reason names the conversion instead of pooling it as unattributed.
  forex_trade: "forex_conversion",
  // Cash from the equity market pool, an unmodeled asset account.
  ipo_proceeds: "equity_issuance_proceeds",
  // Equity transfers whose contra is an unmodeled asset account (public float, fund holdings).
  // Fund-subject buy and sell rows share this reason so a buy nets against its own sale
  // per currency instead of pooling in `unattributed`. Fund-subject rows never mirror.
  stock_trade_buy: "equity_transfer",
  stock_trade_sell: "equity_transfer",
};

/** Semantic mint/sink reason for a single-sided row; `unattributed` when unmapped. */
export function reasonForTxType(txType: FinancialTxLogEntry["type"]): string {
  return REASON_BY_TX_TYPE[txType] ?? UNATTRIBUTED_REASON;
}

/**
 * Holder↔fund movements whose tx row carries the fund identity in `meta`
 * (player subscribe/redeem via fundTxLog, scheme subscribe via
 * schemeInvesting). The fund cash leg moves synchronously with the holder leg
 * in the same operation, so the row evidences BOTH sides.
 */
const FUND_MIRROR_TX_TYPES: ReadonlySet<string> = new Set([
  "index_fund_subscribe",
  "index_fund_redeem",
  // Cross-fund buyer rows carry the seller in meta; the sponsor fee receipt and
  // the wind-up seed return carry the fund in meta. Each fires only with
  // matching meta.fundId + meta.fundCurrency, so corp_revenue rows and the
  // charter corp_capital_seed row (fundId without fundCurrency) never mirror.
  "fund_transfer",
  "corp_revenue",
  "corp_capital_seed",
]);
// index_fund_dividend is deliberately excluded: the holder payout never leaves
// fund cash (the corp dividend splits 75% retained / 25% pass-through, and the
// undistributed remainder is retained too), so a mirror leg would misstate the
// fund cash delta. Dividend fund inflows stay honest amber findings.

/**
 * The fund cash account a holder row settles against, or null when the row
 * does not evidence the fund side. Fail-closed: the fund account key must
 * carry the fund's own anchor currency, and the row must be denominated in
 * exactly that currency - otherwise the mirror would book against a key the
 * snapshot never holds (e.g. a GBP scheme buying a USD fund). The exception is
 * an anchor-backed NPP holder: its row states the ₳ value outright in both
 * fields, which is exactly the fund's credit, so it settles against the fund's
 * own currency key with no exchange-rate guess.
 */
export function fundMirrorAccount(tx: DerivableTx): string | null {
  if (!FUND_MIRROR_TX_TYPES.has(tx.type)) return null;
  // A fund-subject row already evidences the fund side, so mirroring
  // would double-book the fund. fund_transfer is the exception: its
  // subject is the buyer fund, so the mirror is the seller's side.
  if (tx.subjectType === "fund" && tx.type !== "fund_transfer") return null;
  const meta = tx.meta;
  const fundId = meta?.fundId;
  const fundCurrency = meta?.fundCurrency;
  if (typeof fundId !== "string" || fundId.length === 0) return null;
  if (typeof fundCurrency !== "string" || fundCurrency.length === 0) return null;
  if (fundCurrency === tx.currencyCode) return `fund:${fundId}:${tx.currencyCode}`;
  return isAnchorStatedNppRow(tx) ? `fund:${fundId}:${fundCurrency}` : null;
}

/** NPP investment cash is ₳-denominated; its rows carry the same value in both fields. */
function isAnchorStatedNppRow(tx: DerivableTx): boolean {
  return tx.subjectType === "npp" && Number.isFinite(tx.amount) && tx.amount === tx.anchorAmount;
}

/**
 * National↔state-party transfer contra routing. `party_transfer` rows are
 * emitted in pairs (executeTransferToStateParty): the national outflow names
 * the state key, the state inflow names the national party id. Either side
 * without its meta linkage falls back to the mint/sink path, never to a guess.
 */
function partyTransferContra(tx: DerivableTx): string | null {
  if (tx.type !== "party_transfer") return null;
  const meta = tx.meta;
  if (meta?.side === "state_inflow" && typeof meta.partyId === "string" && meta.partyId) {
    return `party:${meta.partyId}:${tx.currencyCode}`;
  }
  if (
    meta?.side === "national_outflow" &&
    typeof meta.statePartyKey === "string" &&
    meta.statePartyKey
  ) {
    return `state_party:${meta.statePartyKey}:${tx.currencyCode}`;
  }
  return null;
}

/** The tx-log fields the shim needs; anchorAmount must already be stamped. */
export type DerivableTx = Pick<
  FinancialTxLogEntry,
  | "type"
  | "turn"
  | "createdAt"
  | "subjectType"
  | "subjectId"
  | "countryId"
  | "amount"
  | "currencyCode"
  | "anchorAmount"
  | "counterpartyType"
  | "counterpartyId"
  | "meta"
>;

export function deriveLedgerEntry(
  tx: DerivableTx,
  emitSite = "financialTxLog/emit.ts:shim"
): LedgerEntryInput | null {
  if (
    tx.meta?.ledgerOwnedBySettlement === true &&
    (tx.type === "corp_revenue" ||
      tx.type === "corp_operating_loss" ||
      tx.type === "corp_tax_paid" ||
      tx.type === "corp_dividend" ||
      tx.type === "bond_default")
  )
    return null;
  if (
    (tx.type === "player_income_tax" ||
      tx.type === "player_capital_gains_tax" ||
      (tx.type === "gov_tax_revenue" &&
        (tx.meta?.source === "player_income_tax" ||
          tx.meta?.source === "player_capital_gains_tax"))) &&
    tx.meta?.ledgerOwnedBySettlement === true
  )
    return null;
  // These marked rows describe tax-base or holder-service statistics. Their
  // emitters never move treasury cash; the fiscal accrual owner witnesses that.
  if (
    (tx.type === "gov_tax_revenue" ||
      tx.type === "gov_coupon_payment" ||
      tx.type === "gov_bond_maturity_payment" ||
      (tx.type === "corp_dissolution_distribution" && tx.subjectType === "government")) &&
    tx.meta?.treasuryCashMovement === false
  )
    return null;
  // Securitizing historical principal changes its instrument, never treasury cash.
  if (tx.type === "gov_bond_issuance" && tx.meta?.reconcile === true) return null;
  // The settlement already owns a durable multi-leg witness for this receipt.
  if (tx.type === "gov_bond_issuance" && tx.meta?.ledgerOwnedBySettlement === true) return null;
  // The treasury writer witnesses a petition's treasury receipt; its row is the record.
  if (tx.type === "index_listing_lobbying" && tx.meta?.ledgerOwnedByWitness === true) return null;
  // Charter vaults are separate from corporate liquid capital. These marked
  // receipts retain the native settlement without inventing a stock witness
  // for an account the balance snapshot does not currently include.
  if (
    tx.meta?.bankVaultMovement === true &&
    (tx.type === "bank_cb_advance" ||
      tx.type === "bank_npc_loan_interest" ||
      tx.type === "bank_prop_trade_buy" ||
      tx.type === "bank_prop_trade_sell")
  )
    return null;
  // A bank's own bonds pay into the same vault, never the company's liquid capital.
  if (
    tx.meta?.bankPropBook === true &&
    tx.subjectType === "corporation" &&
    (tx.type === "bond_coupon" || tx.type === "bond_maturity" || tx.type === "bond_buyback")
  )
    return null;
  const anchor = tx.anchorAmount;
  // No anchor value → not derivable in ₳ terms; skip rather than guess a rate
  // (deriving anchor from the live FX table causes historical drift - plan §5).
  if (anchor === undefined || !Number.isFinite(anchor)) return null;

  // State-party rows have no ObjectId subjectId; their identity is the composite
  // statePartyKey stamped in `meta` at emit time (see nppFundGeneration.ts).
  const statePartyKey =
    typeof tx.meta?.statePartyKey === "string" ? tx.meta.statePartyKey : undefined;
  const escrowKey =
    tx.subjectType === "system" &&
    (tx.type === "index_fund_subscribe" || tx.type === "index_fund_redeem") &&
    typeof tx.meta?.subscriptionEscrowId === "string"
      ? tx.meta.subscriptionEscrowId
      : null;
  const campaignId = typeof tx.meta?.campaignId === "string" ? tx.meta.campaignId : "";
  const campaignWallet = isCampaignWalletTx(tx);
  const baseSubject = escrowKey
    ? `fund_subscription_escrow:${escrowKey}:${tx.currencyCode}`
    : subjectAccount(
        tx.subjectType,
        { subjectId: tx.subjectId?.toString(), countryId: tx.countryId, statePartyKey },
        tx.currencyCode
      );
  // Fundraising lands in the election campaign's own funds, never in a character
  // wallet, so the credit books to that war chest rather than a wallet it never touched.
  const subject =
    tx.type === "fundraise_credit" && tx.subjectType === "character" && campaignId
      ? accountId("campaign_fund", campaignId, tx.currencyCode)
      : baseSubject && campaignWallet
        ? toCampaignWalletAccount(baseSubject)
        : baseSubject;
  if (!subject) return null;

  const primary: LedgerLeg = {
    account: subject,
    amount: tx.amount,
    currencyCode: tx.currencyCode,
    anchorAmount: anchor,
    role: "primary",
  };

  // A salary's payer is attribution only: the company's cash already moves in
  // its operating result row, so a corporation leg here would charge it twice.
  const counterparty =
    tx.type === "corp_salary"
      ? null
      : counterpartyAccount(tx.counterpartyType, tx.counterpartyId?.toString(), tx.currencyCode);
  // A derivable counterparty always wins. Failing that, a linked transfer
  // account from the row's own meta (fund cash, transfer counterparty) wins
  // over the mint/sink fallback - these are real transfers, not creation.
  const linked =
    (counterparty && campaignWallet ? toCampaignWalletAccount(counterparty) : counterparty) ??
    fundMirrorAccount(tx) ??
    partyTransferContra(tx);
  const contraAccount =
    linked ?? mintSinkAccount(anchor, reasonForTxType(tx.type), tx.currencyCode);

  const contra: LedgerLeg = {
    account: contraAccount,
    amount: -tx.amount,
    currencyCode: tx.currencyCode,
    anchorAmount: -anchor,
    role: "contra",
  };

  return {
    turn: tx.turn,
    createdAt: tx.createdAt,
    txType: tx.type,
    legs: [primary, contra],
    emitSite,
  };
}

export function deriveLedgerEntries(txs: DerivableTx[], emitSite?: string): LedgerEntryInput[] {
  const out: LedgerEntryInput[] = [];
  for (const tx of txs) {
    const entry = deriveLedgerEntry(tx, emitSite);
    if (!entry) continue;
    out.push(entry);
    const mirror = deriveFundMirrorEntry(tx, entry.legs[0].account, emitSite);
    if (mirror) out.push(mirror);
  }
  return out;
}

/**
 * The fund's own primary entry for a holder↔fund row. Mirrors the holder
 * anchor exactly (the two cash legs are the same ₳ by construction at every
 * mirrored site), booked in fund-books ₳ on both legs so the entry nets
 * natively and in anchor. Carries no mint/sink leg: a subscription is a
 * transfer, and the money-supply check must not read it as creation.
 */
function deriveFundMirrorEntry(
  tx: DerivableTx,
  holderAccount: string,
  emitSite = "financialTxLog/emit.ts:shim"
): LedgerEntryInput | null {
  // Only mirror when the base entry actually routed its contra at the fund -
  // otherwise the row never evidenced the fund side (currency mismatch, no
  // fund meta) and a mirror would invent it.
  const fundAccount = fundMirrorAccount(tx);
  if (!fundAccount) return null;
  const anchor = tx.anchorAmount;
  if (anchor === undefined || !Number.isFinite(anchor)) return null;
  if (Math.abs(anchor) < Number.EPSILON) return null;
  return {
    turn: tx.turn,
    createdAt: tx.createdAt,
    txType: tx.type,
    legs: [
      {
        account: fundAccount,
        amount: -anchor,
        // The fund key's own currency; equal to the row's except for an
        // anchor-stated NPP holder of a fund in another currency.
        currencyCode: accountCurrency(fundAccount) as CurrencyCode,
        anchorAmount: -anchor,
        role: "primary",
      },
      {
        account: holderAccount,
        amount: anchor,
        currencyCode: tx.currencyCode,
        anchorAmount: anchor,
        role: "contra",
      },
    ],
    emitSite: `${emitSite}:fund-mirror`,
  };
}
