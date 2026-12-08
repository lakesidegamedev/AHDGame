"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { Button } from "@/components/ui/Button";
import { fetchJson, HttpError } from "@/lib/observability/fetchJson";
import { formatFundsCompact } from "@/lib/utils/formattersCore";
import type { WalletStimulusView } from "@/lib/walletStimulus/claims";
import type { WalletStimulusStageId } from "@/lib/walletStimulus/rules";

const endpoint = "/api/character/wallet-stimulus";
type StimulusResponse = { stimulus: WalletStimulusView | null };

export function WalletStimulus({ onClaimed }: { onClaimed: () => void }) {
  const [stimulus, setStimulus] = useState<WalletStimulusView | null>(null);
  const [pending, setPending] = useState<WalletStimulusStageId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const invalidateRefresh = useCallback(() => {
    requestId.current++;
  }, []);
  const locale = useLocale();

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const data = await fetchJson<StimulusResponse>(endpoint, {
        cache: "no-store",
        feature: "wallet-stimulus",
      });
      if (id !== requestId.current) return;
      setStimulus(data.stimulus);
      return data.stimulus;
    } catch {
      if (id === requestId.current) setError("Wallet stimulus could not load. Try again.");
    }
  }, []);

  useEffect(() => {
    void refresh();
    return invalidateRefresh;
  }, [refresh, invalidateRefresh]);

  useEffect(() => {
    if (!stimulus || pending !== null) return;
    const next = stimulus.stages.find(
      ({ status }) => status === "available" || status === "upcoming"
    );
    if (!next) return;
    const boundary = next.status === "available" ? next.closesAt : next.opensAt;
    const timer = window.setTimeout(
      () => void refresh(),
      Math.min(boundary - stimulus.serverTime, 2_147_483_647)
    );
    return () => window.clearTimeout(timer);
  }, [stimulus, pending, refresh]);

  async function claim(stage: WalletStimulusStageId) {
    if (pending !== null || !stimulus) return;
    invalidateRefresh();
    setPending(stage);
    setError(null);
    try {
      const data = await fetchJson<StimulusResponse>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, characterId: stimulus.characterId }),
        feature: "wallet-stimulus",
      });
      setStimulus(data.stimulus);
      onClaimed();
    } catch (error) {
      setError(
        error instanceof HttpError && error.serverMessage
          ? error.serverMessage
          : "Wallet stimulus could not be claimed. Try again."
      );
      const updated = await refresh();
      if (updated?.stages.find((payment) => payment.id === stage)?.status === "claimed") {
        setError(null);
        onClaimed();
      }
    } finally {
      setPending(null);
    }
  }

  if (!stimulus && !error) return null;
  const date = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const time = (timestamp: number) => (
    <time dateTime={new Date(timestamp).toISOString()}>{date.format(timestamp)}</time>
  );

  return (
    <section
      aria-label="Wallet stimulus"
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
    >
      <h2 className="font-semibold text-foreground">Wallet stimulus</h2>
      {stimulus && (
        <>
          <p className="text-body-sm text-muted">
            Claim each payment within its 72-hour window. Payment goes to your personal cash
            balance.
          </p>
          <ul aria-live="polite" className="divide-y divide-card-border">
            {stimulus.stages.map((stage) => {
              const amount = formatFundsCompact(stage.amountAnchor, "₳");
              return (
                <li
                  key={stage.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-body-sm"
                >
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="font-semibold text-foreground">{amount}</span>
                    <span className="text-muted">
                      {stage.status === "upcoming" && <>Opens {time(stage.opensAt)}</>}
                      {stage.status === "available" && <>Expires {time(stage.closesAt)}</>}
                      {stage.status === "claimed" && "Claimed"}
                      {stage.status === "expired" && "Expired"}
                    </span>
                  </div>
                  {stage.status === "available" && (
                    <Button disabled={pending !== null} onClick={() => void claim(stage.id)}>
                      {pending === stage.id ? "Claiming…" : `Claim ${amount}`}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
          <Button
            className="ml-2"
            variant="secondary"
            size="sm"
            onClick={() => {
              setError(null);
              void refresh();
            }}
          >
            Refresh
          </Button>
        </p>
      )}
    </section>
  );
}
