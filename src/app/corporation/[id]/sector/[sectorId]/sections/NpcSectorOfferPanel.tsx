"use client";

import { useState } from "react";
import { formatCurrencyCodeAmount } from "@/lib/currency/formatCurrencyCodeAmount";
import { MAX_NPC_SECTOR_PREMIUM_PERCENT } from "@/lib/corporations/rules/npcSectorOffer";
import type { ForSaleInfo } from "../types";

export default function NpcSectorOfferPanel({
  info,
  buying,
  message,
  onQuote,
  onBuy,
}: {
  info: ForSaleInfo;
  buying: boolean;
  message: string | null;
  onQuote: (premiumPercent: number) => Promise<void>;
  onBuy: (priceAnchor: number) => void;
}) {
  const [premiumPercent, setPremiumPercent] = useState(String(info.npcOffer?.premiumPercent ?? 0));
  const [quoting, setQuoting] = useState(false);
  const offer = info.npcOffer;
  if (!offer) return null;

  const premium = Number(premiumPercent);
  const validPremium =
    premiumPercent.trim() !== "" &&
    Number.isInteger(premium) &&
    premium >= 0 &&
    premium <= MAX_NPC_SECTOR_PREMIUM_PERCENT;
  const needsQuote = !validPremium || premium !== offer.premiumPercent;
  const busy = quoting || buying;
  const money = (amount: number) =>
    formatCurrencyCodeAmount(amount, info.viewerLiquidCurrencyCode ?? "₳");

  async function getQuote() {
    setQuoting(true);
    try {
      await onQuote(premium);
    } finally {
      setQuoting(false);
    }
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
      aria-label="Direct purchase offer"
    >
      <h3 className="font-semibold text-foreground">Make an offer for this sector</h3>
      <label className="flex flex-wrap items-center gap-2 text-body-sm">
        Premium above sector value (%)
        <input
          type="number"
          min={0}
          max={MAX_NPC_SECTOR_PREMIUM_PERCENT}
          step={1}
          value={premiumPercent}
          onChange={(event) => setPremiumPercent(event.target.value)}
          disabled={busy}
          className="w-20 rounded border border-card-border bg-background px-2 py-1"
        />
      </label>
      <dl className="space-y-1 text-body-sm tabular-nums">
        <div className="flex justify-between gap-3">
          <dt>Sector value</dt>
          <dd>{money(offer.sectorValueLocal)}</dd>
        </div>
        {offer.premiumLocal > 0 && (
          <div className="flex justify-between gap-3">
            <dt>Offer premium</dt>
            <dd>{money(offer.premiumLocal)}</dd>
          </div>
        )}
        {offer.currencyFeeLocal > 0 && (
          <div className="flex justify-between gap-3">
            <dt>Currency fee</dt>
            <dd>{money(offer.currencyFeeLocal)}</dd>
          </div>
        )}
        {info.conversion && (
          <div className="flex justify-between gap-3">
            <dt>Site conversion to {info.conversion.name}</dt>
            <dd>{money(info.conversion.terms.costLocal)}</dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt>Total from your treasury</dt>
          <dd>{money(info.priceInViewerCapital)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt>Chance the seller accepts</dt>
          <dd>{offer.acceptancePercent}%</dd>
        </div>
      </dl>
      {!info.eligible && (
        <p className="text-body-sm text-muted">
          {info.blockDetail ??
            (!info.hasFunds
              ? "Your company does not have enough cash for this offer."
              : "This sector cannot be purchased right now.")}
        </p>
      )}
      {message && (
        <p role="status" className="text-body-sm text-error">
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!validPremium || busy}
          onClick={() => void getQuote()}
          className="rounded border border-card-border px-3 py-1.5 text-body-sm disabled:opacity-50"
        >
          {quoting ? "Getting quote…" : "Get quote"}
        </button>
        <button
          type="button"
          disabled={needsQuote || !info.eligible || busy}
          onClick={() => onBuy(offer.priceAnchor)}
          className="rounded bg-primary px-3 py-1.5 text-body-sm text-primary-foreground disabled:opacity-50"
        >
          {buying ? "Sending offer…" : "Send offer"}
        </button>
      </div>
    </section>
  );
}
