"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CountryFlag } from "@/components/CountryFlag";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import BackButton from "@/components/BackButton";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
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
  const [activeTab, setActiveTab] = useState<"all" | "auctions" | "pending">("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const countryId = code.toUpperCase() as CountryId;
  const countryName = countryNameFromCode(code);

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

  const openAuctionsCount = auctionsData?.auctions.length ?? 0;
  const pendingTakingsCount = pendingData?.pending.length ?? 0;

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 pb-16 sm:px-6">
      <nav
        className="mb-2 flex items-center gap-1.5 text-body-sm text-muted"
        aria-label="Breadcrumb"
      >
        <Link
          href={countryUrl(countryId)}
          className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
        >
          <CountryFlag country={countryId} size="sm" />
          <span>{countryName}</span>
        </Link>
        <span aria-hidden>/</span>
        <span className="font-medium text-foreground">Nationalization</span>
      </nav>
      <h1 className="text-display font-bold tracking-tight text-foreground">Nationalization</h1>
      <p className="mt-1 text-body text-muted">
        Privatization auctions and pending takings for {countryName}.
      </p>

      {loading ? (
        <div className="mt-6 space-y-4">
          <Skeleton className="h-24 w-full rounded-xl" />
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
              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-4">
                <div className="bg-card px-4 py-3">
                  <div className="text-body-sm font-medium text-muted">Spendable Treasury cash</div>
                  <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
                    {cash == null ? "Unavailable" : natMoney(cash, currency)}
                  </div>
                  <div className="mt-0.5 text-body-sm text-muted">
                    Cash available for funded compensation.
                  </div>
                </div>
                <div className="bg-card px-4 py-3">
                  <div className="text-body-sm font-medium text-muted">Signed fiscal balance</div>
                  <div
                    className={`mt-1 font-mono text-heading font-semibold tabular-nums ${inDebt ? "text-error" : "text-success"}`}
                  >
                    {natMoney(balance, currency)}
                  </div>
                  <span className="mt-0.5 block text-body-sm font-normal text-muted">
                    {inDebt ? "national debt" : balance > 0 ? "surplus" : "balanced"}
                  </span>
                </div>
                <div className="bg-card px-4 py-3">
                  <div className="text-body-sm font-medium text-muted">Open auctions</div>
                  <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
                    {openAuctionsCount}
                  </div>
                  <div className="mt-0.5 text-body-sm text-muted">Active bidding rounds</div>
                </div>
                <div className="bg-card px-4 py-3">
                  <div className="text-body-sm font-medium text-muted">Pending takings</div>
                  <div className="mt-1 font-mono text-heading font-semibold tabular-nums text-foreground">
                    {pendingTakingsCount}
                  </div>
                  <div className="mt-0.5 text-body-sm text-muted">Inside notice window</div>
                </div>
              </div>
            );
          })()}

          <div
            role="tablist"
            aria-label="Nationalization sections"
            className="flex gap-5 overflow-x-auto border-b border-card-border"
          >
            {(
              [
                { id: "all", label: "All", count: openAuctionsCount + pendingTakingsCount },
                { id: "auctions", label: "Open auctions", count: openAuctionsCount },
                { id: "pending", label: "Pending takings", count: pendingTakingsCount },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-body-sm tabular-nums text-muted">
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {(activeTab === "all" || activeTab === "auctions") && (
            <AuctionsSection
              auctions={auctionsData?.auctions ?? []}
              currentTurn={auctionsData?.currentTurn ?? 0}
              viewerCorporations={auctionsData?.viewerCorporations ?? []}
              viewerIsResident={auctionsData?.viewerIsResident ?? false}
              viewerPersonalBalance={auctionsData?.viewerPersonalBalance ?? null}
              viewerCharacterId={auctionsData?.viewerCharacterId ?? null}
              countryName={countryName}
              onChanged={load}
            />
          )}
          {(activeTab === "all" || activeTab === "pending") && (
            <PendingTakingsSection
              pending={pendingData?.pending ?? []}
              currentTurn={pendingData?.currentTurn ?? 0}
            />
          )}
        </div>
      )}

      <div className="mt-6">
        <BackButton />
      </div>
    </div>
  );
}
