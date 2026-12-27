"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { privateEnterpriseBlockedByYear } from "@/lib/economy/queries/privateEnterpriseRegime";
import { getFoundingFxRate } from "@/lib/corporations/foundingCosts";
import { fetchJson } from "@/lib/observability/fetchJson";
import { requestCharacterStatsRefetch } from "@/lib/characterStatsSync";
import { clearMarketJsonCache } from "./useMarketJson";

const FoundCorporationModal = dynamic(
  () =>
    import("@/app/country/[code]/stockmarket/components/FoundCorporationModal").then(
      (m) => m.FoundCorporationModal
    ),
  { ssr: false }
);

export function MarketCorporationAction({
  onCorporationFounded,
}: {
  onCorporationFounded?: () => void;
} = {}) {
  const { navData, refetch: refetchNav } = useAuthMe();
  const { currencySymbol, countryId, forexEnabled, baseRates } = useCurrency();
  const turn = useGameTurnStatus();
  const [open, setOpen] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [foundedId, setFoundedId] = useState<number | null>(null);
  const corporationId = foundedId ?? navData?.myCorporationId;

  useEffect(() => {
    if (corporationId) return;
    let cancelled = false;
    fetchJson<{
      foundingCooldownTurnsRemaining?: number;
      corporation?: { sequentialId: number } | null;
    }>("/api/character/me", {
      cache: "no-store",
      feature: "character-me",
    })
      .then((data) => {
        if (cancelled || !data) return;
        if (typeof data.corporation?.sequentialId === "number") {
          setFoundedId(data.corporation.sequentialId);
          refetchNav?.();
          return;
        }
        setCooldown(data.foundingCooldownTurnsRemaining ?? 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [corporationId, turn?.currentTurn, refetchNav]);

  const className =
    "inline-flex items-center rounded-lg bg-primary px-3 py-2 text-body font-semibold text-primary-foreground hover:bg-primary/90 transition-colors";
  if (corporationId) {
    return (
      <Link href={`/corporation/${corporationId}`} className={className}>
        My corporation
      </Link>
    );
  }
  if (privateEnterpriseBlockedByYear(countryId?.toUpperCase(), turn?.currentYear)) return null;

  return (
    <>
      <div className="flex flex-col items-start">
        <button
          type="button"
          data-coach="nav-corporations"
          className={className}
          onClick={() => setOpen(true)}
        >
          Found corporation
        </button>
        {cooldown > 0 && (
          <p className="mt-1 text-body-sm text-muted" role="status">
            Available to found in {cooldown} turns
          </p>
        )}
      </div>
      {open && (
        <FoundCorporationModal
          open={open}
          onClose={() => setOpen(false)}
          currencySymbol={currencySymbol}
          countryId={countryId ?? undefined}
          foundingRate={getFoundingFxRate(countryId, forexEnabled, baseRates)}
          foundingCooldownTurnsRemaining={cooldown}
          onSuccess={(created) => {
            if (typeof created?.sequentialId === "number") {
              setFoundedId(created.sequentialId);
            }
            refetchNav?.();
            requestCharacterStatsRefetch();
            clearMarketJsonCache();
            onCorporationFounded?.();
            if (typeof created?.sequentialId !== "number") {
              fetchJson<{ corporation?: { sequentialId: number } }>("/api/character/me", {
                cache: "no-store",
                feature: "character-me",
              })
                .then((data) => {
                  if (data?.corporation) setFoundedId(data.corporation.sequentialId);
                })
                .catch(() => {});
            }
          }}
        />
      )}
    </>
  );
}
