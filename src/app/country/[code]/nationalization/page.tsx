"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Button, Skeleton } from "@/components/ui";
import BackButton from "@/components/BackButton";
import {
  AuctionsSection,
  useCountryNameFromCode,
  type Auction,
  type ViewerCorp,
} from "./AuctionsSection";
import { PendingTakingsSection, type Pending } from "./PendingTakingsSection";
import { natMoney } from "@/components/national/natMoney";

interface AuctionsResponse {
  currentTurn: number;
  auctions: Auction[];
  viewerCorporations: ViewerCorp[];
  viewerIsResident: boolean;
  viewerPersonalBalance: number | null;
  viewerCharacterId: string | null;
}
interface PendingResponse {
  currentTurn: number;
  treasuryReserve: number;
  currencyCode: string;
  treasuryCashLocal: number | null;
  treasuryCashCurrencyCode: string;
  pending: Pending[];
}

export default function NationalizationSurfacePage() {
  const countryNameFromCode = useCountryNameFromCode();
  const params = useParams();
  const code = (params.code as string).toLowerCase();
  const [auctionsData, setAuctionsData] = useState<AuctionsResponse | null>(null);
  const [pendingData, setPendingData] = useState<PendingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [aRes, pRes] = await Promise.all([
        fetch(`/api/country/${code}/nationalization-auctions`),
        fetch(`/api/country/${code}/pending-nationalizations`),
      ]);
      if (!aRes.ok || !pRes.ok) {
        setError("Failed to load nationalization data. Please try again.");
        return;
      }
      setAuctionsData((await aRes.json()) as AuctionsResponse);
      setPendingData((await pRes.json()) as PendingResponse);
    } catch {
      setError("Network error - could not reach the server.");
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <h1 className="text-heading font-semibold text-foreground">Nationalization</h1>
      <p className="mt-1 text-body-sm text-muted">
        Privatization auctions and pending takings for {code.toUpperCase()}.
      </p>

      {loading ? (
        <div className="mt-6 space-y-4">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      ) : error ? (
        <div className="mt-6 rounded-xl border border-card-border bg-card p-8 text-center">
          <p className="mb-4 text-muted">{error}</p>
          <Button variant="primary" onClick={load}>
            Retry
          </Button>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {(() => {
            const balance = pendingData?.treasuryReserve ?? 0;
            const inDebt = balance < 0;
            const cash = pendingData?.treasuryCashLocal;
            const currency =
              pendingData?.treasuryCashCurrencyCode ?? pendingData?.currencyCode ?? "USD";
            return (
              <dl className="grid gap-4 rounded-xl border border-gold/30 bg-gold/5 p-4 sm:grid-cols-2">
                <div>
                  <dt className="text-body-sm font-medium text-muted">Spendable Treasury cash</dt>
                  <dd className="text-heading font-semibold">
                    {cash == null ? "Unavailable" : natMoney(cash, currency)}
                  </dd>
                  <dd className="text-body-sm text-muted">
                    Cash available for funded compensation.
                  </dd>
                </div>
                <div>
                  <dt className="text-body-sm font-medium text-muted">Signed fiscal balance</dt>
                  <dd
                    className={`text-heading font-semibold ${inDebt ? "text-error" : "text-success"}`}
                  >
                    {natMoney(balance, currency)}
                    <span className="ml-2 text-body-sm font-normal text-muted">
                      {inDebt ? "national debt" : balance > 0 ? "surplus" : "balanced"}
                    </span>
                  </dd>
                </div>
              </dl>
            );
          })()}
          <AuctionsSection
            auctions={auctionsData?.auctions ?? []}
            currentTurn={auctionsData?.currentTurn ?? 0}
            viewerCorporations={auctionsData?.viewerCorporations ?? []}
            viewerIsResident={auctionsData?.viewerIsResident ?? false}
            viewerPersonalBalance={auctionsData?.viewerPersonalBalance ?? null}
            viewerCharacterId={auctionsData?.viewerCharacterId ?? null}
            countryName={countryNameFromCode(code)}
            onChanged={load}
          />
          <PendingTakingsSection
            pending={pendingData?.pending ?? []}
            currentTurn={pendingData?.currentTurn ?? 0}
          />
        </div>
      )}

      <div className="mt-6">
        <BackButton />
      </div>
    </div>
  );
}
