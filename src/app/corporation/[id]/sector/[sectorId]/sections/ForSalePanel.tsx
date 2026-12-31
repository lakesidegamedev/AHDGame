"use client";

import { useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { SectorData, CorporationRef, ForSaleInfo } from "../types";

interface ForSalePanelProps {
  sector: SectorData;
  corporation: CorporationRef;
  isCeo: boolean;
  forSaleInfo: ForSaleInfo | null;
  listing: boolean;
  unlisting: boolean;
  buying: boolean;
  message: { type: "error" | "success"; text: string } | null;
  onList: (priceAnchor?: number) => void;
  onUnlist: () => void;
  onBuy: (expectedPriceAnchor: number) => void;
  /** Quote for the listing confirmation, loaded by the page when it opens. */
  listQuote?: { priceAnchor: number; npvAnchor: number } | null;
  listQuoteError?: string | null;
  onRequestListQuote?: () => void;
}

const BLOCK_REASON_TEXT: Record<NonNullable<ForSaleInfo["blockReason"]>, string> = {
  invalid_price: "The listing price is invalid. Ask the seller to relist it.",
  insufficient_funds: "Your corporation does not have enough liquid capital for this price.",
  merge_blocked:
    "You already run this sector here, and your site there has an unfinished secured construction loan or is mid-change, so the two cannot be merged yet.",
  related_price: "Related companies can buy only at the suggested listing price.",
  strategy_mismatch:
    "Your site in this market runs a different strategy, so the two cannot be merged yet.",
  construction:
    "This site's construction loan is still being set up or settled, so it cannot be bought yet.",
  not_ceo: "Only the CEO of a corporation can buy listed sectors.",
  actions_paused: "Corporate actions are paused right now. Try again once they resume.",
  state_controlled: "This market is state-controlled and closed to private acquisition.",
};

export default function ForSalePanel({
  sector,
  corporation,
  isCeo,
  forSaleInfo,
  listing,
  unlisting,
  buying,
  message,
  onList,
  onUnlist,
  onBuy,
  listQuote,
  listQuoteError,
  onRequestListQuote,
}: ForSalePanelProps) {
  const { formatAmount, toInternalFrom } = useCurrency();
  const [confirmList, setConfirmList] = useState(false);
  const [askingPrice, setAskingPrice] = useState("");
  const [confirmBuy, setConfirmBuy] = useState(false);
  const sellerCurrency = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const isListed = !!sector.forSale;
  const price = askingPrice.trim() ? Number(askingPrice) : undefined;
  const priceValid = price === undefined || (Number.isSafeInteger(price) && price > 0);

  const conversion = forSaleInfo?.conversion;
  const local = (amount: number) =>
    amount.toLocaleString(undefined, { maximumFractionDigits: 4 }) +
    " " +
    conversion?.terms.currency;
  const breakdown = conversion && forSaleInfo && (
    <dl className="mt-3 space-y-1 rounded-lg border border-card-border bg-card p-3 text-body-sm tabular-nums">
      <div className="flex justify-between gap-2">
        <dt>Purchase including currency fees</dt>
        <dd>{local(conversion.purchaseLocal)}</dd>
      </div>
      <div className="flex justify-between gap-2">
        <dt>Convert to {conversion.name}</dt>
        <dd>{local(conversion.terms.costLocal)}</dd>
      </div>
      <div className="flex justify-between gap-2 border-t border-card-border pt-1 font-semibold">
        <dt>Total from your treasury</dt>
        <dd>{local(forSaleInfo.priceInViewerCapital)}</dd>
      </div>
    </dl>
  );

  // ── Buyer view ────────────────────────────────────────────────────────────
  if (!isCeo && isListed && forSaleInfo?.eligible && forSaleInfo.hasFunds) {
    const buyerCurrency =
      (forSaleInfo.viewerLiquidCurrencyCode as CurrencyCode | undefined) ?? undefined;

    return (
      <div className="rounded-xl border border-success/30 bg-success/5 p-6">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wider text-success">
            For sale
          </span>
          <h3 className="text-body-lg font-semibold text-foreground">Buy this sector</h3>
        </div>
        <p className="mt-2 text-body-sm text-muted">
          The seller set the asking price when this sector was listed. Related corporations may
          purchase only at the suggested listing price.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-body-sm">
          <div>
            <div className="text-muted">Asking price</div>
            <div className="text-body-lg font-bold text-foreground tabular-nums">
              {formatAmount(sector.forSale!.priceAnchor, buyerCurrency)}
            </div>
          </div>
          <div>
            <div className="text-muted">Estimated worth at listing</div>
            <div className="text-body tabular-nums text-foreground">
              {formatAmount(sector.forSale!.npvAnchor, buyerCurrency)}
            </div>
          </div>
        </div>
        {message && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-body-sm ${
              message.type === "error"
                ? "border-error/30 bg-error/10 text-error"
                : "border-success/30 bg-success/10 text-success"
            }`}
          >
            {message.text}
          </div>
        )}
        {forSaleInfo.securedLoan && (
          <div className="mt-3 rounded-lg border border-card-border p-3 text-body-sm text-muted">
            This site carries a secured construction loan of{" "}
            <strong className="text-foreground">
              {formatAmount(forSaleInfo.securedLoan.outstandingAnchor, buyerCurrency)}
            </strong>
            . Your price pays the lender{" "}
            {formatAmount(forSaleInfo.securedLoan.repaidFromPriceAnchor, buyerCurrency)} first, so
            you take on no debt
            {forSaleInfo.securedLoan.remainingAfterSaleAnchor > 0
              ? `; the remaining ${formatAmount(forSaleInfo.securedLoan.remainingAfterSaleAnchor, buyerCurrency)} stays with the seller.`
              : "."}
          </div>
        )}
        {breakdown}
        {conversion && (
          <p className="mt-2 text-body-sm">
            Your existing site in {sector.stateName} runs {conversion.name}, so merging this
            purchase charges a one-time conversion fee. Purchased capacity phases in over{" "}
            {conversion.terms.turns} turns while your current line keeps running.
          </p>
        )}
        {forSaleInfo.conflict && (
          <div className="mt-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-body-sm text-primary">
            {sector.forSale?.pledged
              ? `You already operate this market in ${sector.stateName}. Your purchase price goes to the lender first, and this site merges into yours.`
              : `You already operate this market in ${sector.stateName}. Purchasing will merge its revenue and workers into your existing site.`}
          </div>
        )}
        <div className="mt-4">
          {confirmBuy ? (
            <div className="space-y-3">
              <p className="text-body text-foreground">
                {forSaleInfo.conflict ? (
                  <>
                    Merge this sector into your existing one for{" "}
                    <strong>
                      {conversion
                        ? local(forSaleInfo.priceInViewerCapital)
                        : formatAmount(sector.forSale!.priceAnchor, buyerCurrency)}
                    </strong>
                    ? Revenue and workers will be combined. Funds come from your corporation&apos;s
                    treasury.
                  </>
                ) : (
                  <>
                    Buy this sector for{" "}
                    <strong>{formatAmount(sector.forSale!.priceAnchor, buyerCurrency)}</strong>?
                    Funds come from your corporation&apos;s treasury.
                  </>
                )}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmBuy(false);
                    onBuy(sector.forSale!.priceAnchor);
                  }}
                  disabled={buying}
                  className="flex-1 rounded-lg border border-success/40 bg-success px-3 py-2 text-body font-semibold text-white transition-colors hover:bg-success/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {buying
                    ? forSaleInfo.conflict
                      ? "Merging…"
                      : "Buying…"
                    : forSaleInfo.conflict
                      ? "Confirm merge"
                      : "Confirm purchase"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBuy(false)}
                  disabled={buying}
                  className="rounded-lg border border-card-border px-3 py-2 text-body font-medium text-muted hover:bg-card-elevated"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmBuy(true)}
              disabled={buying}
              className="w-full rounded-lg border border-success/30 bg-success/10 px-4 py-2 text-body font-semibold text-success transition-colors hover:bg-success/20 disabled:cursor-not-allowed disabled:opacity-50"
              title={forSaleInfo.conflict ? "Merge into your existing sector" : "Buy this sector"}
            >
              {forSaleInfo.conflict ? "Buy & merge sector" : "Buy sector"}
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── Blocked buyer: say why instead of showing nothing ─────────────────────
  if (!isCeo && isListed && forSaleInfo) {
    const reason = forSaleInfo.blockReason ?? (!forSaleInfo.hasFunds ? "insufficient_funds" : null);
    const buyerCurrency =
      (forSaleInfo.viewerLiquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
    return (
      <div className="rounded-xl border border-card-border bg-card p-6">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-card-border px-2 py-0.5 text-body-sm font-bold uppercase tracking-wider text-muted">
            For sale
          </span>
          <h3 className="text-body-lg font-semibold text-foreground">
            You can&apos;t buy this sector yet
          </h3>
        </div>
        <p className="mt-2 text-body-sm text-muted">
          {reason
            ? (forSaleInfo.blockDetail ?? BLOCK_REASON_TEXT[reason])
            : "This listing is not available to your corporation."}
        </p>
        {breakdown}
        {!conversion && reason === "insufficient_funds" && (
          <p className="mt-2 text-body-sm text-muted tabular-nums">
            Cost to you:{" "}
            {formatAmount(
              buyerCurrency
                ? toInternalFrom(forSaleInfo.priceInViewerCapital, buyerCurrency)
                : forSaleInfo.priceInViewerCapital,
              buyerCurrency
            )}
          </p>
        )}
      </div>
    );
  }

  // ── Seller view (CEO only) ─────────────────────────────────────────────────
  if (!isCeo) return null;

  if (sector.forSale?.foreclosed) {
    return <p className="text-body text-muted">This sector is listed for secured recovery.</p>;
  }

  if (isListed && sector.forSale) {
    return (
      <div className="rounded-xl border border-success/30 bg-success/5 p-6">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wider text-success">
            Listed
          </span>
          <h3 className="text-body-lg font-semibold text-foreground">
            For Sale on the secondary market
          </h3>
        </div>
        <p className="mt-2 text-body-sm text-muted">
          Other CEOs can purchase this sector from their corporation treasury. The listing price is
          locked at posting and won&apos;t change as the sector&apos;s profit fluctuates.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-body-sm">
          <div>
            <div className="text-muted">Asking price</div>
            <div className="text-body-lg font-bold text-foreground tabular-nums">
              {formatAmount(sector.forSale.priceAnchor, sellerCurrency)}
            </div>
          </div>
          <div>
            <div className="text-muted">Estimated worth at listing</div>
            <div className="text-body tabular-nums text-foreground">
              {formatAmount(sector.forSale.npvAnchor, sellerCurrency)}
            </div>
          </div>
        </div>
        {message && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-body-sm ${
              message.type === "error"
                ? "border-error/30 bg-error/10 text-error"
                : "border-success/30 bg-success/10 text-success"
            }`}
          >
            {message.text}
          </div>
        )}
        <button
          type="button"
          onClick={onUnlist}
          disabled={unlisting}
          className="mt-4 w-full rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-body font-semibold text-warning transition-colors hover:bg-warning/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {unlisting ? "Unlisting…" : "Unlist sector"}
        </button>
      </div>
    );
  }

  // ── Seller, not listed yet — show "List for sale" CTA ─────────────────────
  return (
    <div className="rounded-xl border border-card-border bg-card p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">List sector for sale</h3>
          <p className="mt-1 text-body-sm text-muted">
            Set an asking price for another CEO. The suggested price considers profits and plant
            value.
          </p>
        </div>
        {!confirmList && (
          <button
            type="button"
            onClick={() => {
              setConfirmList(true);
              onRequestListQuote?.();
            }}
            disabled={listing}
            className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-body font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            List for sale
          </button>
        )}
      </div>
      {message && (
        <div
          className={`mt-3 rounded-lg border px-3 py-2 text-body-sm ${
            message.type === "error"
              ? "border-error/30 bg-error/10 text-error"
              : "border-success/30 bg-success/10 text-success"
          }`}
        >
          {message.text}
        </div>
      )}
      {confirmList && (
        <div className="mt-4 rounded-lg border border-primary/20 bg-primary/5 p-4 space-y-3">
          <p className="text-body text-foreground">
            Choose an asking price. Related corporations may purchase only at the suggested price.
          </p>
          {listQuote ? (
            <div className="grid grid-cols-2 gap-3 text-body-sm">
              <div>
                <div className="text-muted">Estimated worth now</div>
                <div className="text-body tabular-nums text-foreground">
                  {formatAmount(listQuote.npvAnchor, sellerCurrency)}
                </div>
              </div>
              <div>
                <div className="text-muted">Suggested price</div>
                <div className="text-body-lg font-bold tabular-nums text-foreground">
                  {formatAmount(listQuote.priceAnchor, sellerCurrency)}
                </div>
              </div>
            </div>
          ) : listQuoteError ? (
            <p className="text-body-sm text-error">{listQuoteError}</p>
          ) : (
            <p className="text-body-sm text-muted">Working out the price…</p>
          )}
          {listQuote && (
            <label className="block text-body-sm text-foreground">
              Asking price (₳)
              <input
                type="number"
                min="1"
                step="1"
                value={askingPrice}
                placeholder={String(listQuote.priceAnchor)}
                onChange={(event) => setAskingPrice(event.target.value)}
                className="mt-1 block w-full rounded border border-card-border bg-background px-3 py-2"
              />
              <span className="text-muted">
                Leave blank to use the suggested price. Enter a whole number in ₳.
              </span>
            </label>
          )}
          <p className="text-body-sm text-muted">
            The buyer pays any acquisition costs on top. For a secured site, the lender is paid
            first from the sale price; any remainder goes to your corporation. The price is fixed
            when you list. You can unlist at any time until then.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirmList(false);
                if (priceValid) onList(price);
              }}
              disabled={listing || !listQuote || !priceValid}
              className="flex-1 rounded-lg border border-primary/40 bg-primary px-3 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            >
              {listing ? "Listing…" : "Confirm listing"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmList(false)}
              disabled={listing}
              className="rounded-lg border border-card-border px-3 py-2 text-body font-medium text-muted hover:bg-card-elevated"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
