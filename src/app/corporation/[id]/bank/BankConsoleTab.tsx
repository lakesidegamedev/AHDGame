"use client";

import { useCallback, useEffect, useReducer } from "react";
import { BankFundsPanel } from "@/components/corporation/BankFundsPanel";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/contexts/ToastContext";
import type { ConsolePayload } from "./types";
import { mergeState } from "./lib/helpers";
import { ActiveCharterPanel } from "./sections/ActiveCharterPanel";
import { CapsPanel } from "./sections/CapsPanel";
import { CharterIssueForm } from "./sections/CharterIssueForm";
import { apiErrorText } from "@/lib/errors/catalog";

interface Props {
  corporationId: string;
  isCeo: boolean;
  /** The bank corporation currency, for amounts the CEO types. */
  liquidCurrencyCode?: string | null;
  countryId?: string | null;
}

interface ConsoleLoadState {
  data: ConsolePayload | null;
  loading: boolean;
  error: string | null;
}

export function BankConsoleTab({ corporationId, isCeo, liquidCurrencyCode, countryId }: Props) {
  const { showToast } = useToast();
  const [{ data, loading, error }, updateLoadState] = useReducer(mergeState<ConsoleLoadState>, {
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(async () => {
    updateLoadState({ loading: true });
    try {
      const res = await fetch(`/api/banking/corporation/${corporationId}`);
      const json = (await res.json().catch(() => ({}))) as ConsolePayload & { error?: string };
      if (!res.ok) {
        updateLoadState({
          error: apiErrorText(json, "Failed to load bank console"),
          data: null,
        });
        return;
      }
      updateLoadState({ error: null, data: json });
    } catch {
      updateLoadState({ error: "Failed to load bank console", data: null });
    } finally {
      updateLoadState({ loading: false });
    }
  }, [corporationId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <p role="alert" className="py-2 text-body-sm text-error">
        Bank console unavailable{error ? `: ${error}` : "."}
      </p>
    );
  }

  if (!data.visible) return null;

  const canMutate = data.canMutate && isCeo;

  return (
    <div className="space-y-6">
      {data.charter ? (
        <>
          <ActiveCharterPanel
            data={data}
            canMutate={canMutate}
            onChanged={load}
            showToast={showToast}
          />
          {canMutate && <CapsPanel data={data} />}
          <BankFundsPanel
            corporationId={corporationId}
            liquidCurrencyCode={liquidCurrencyCode}
            countryId={countryId}
          />
          {data.primaryUnderwritingEnabled &&
            (data.charter.type !== "retail" || (data.underwritingReceipts?.length ?? 0) > 0) && (
              <section className="space-y-3 rounded-lg border border-card-border bg-card-elevated p-4">
                <div>
                  <h3 className="text-body-lg font-semibold">Funded underwriting receipts</h3>
                  <p className="mt-1 text-body-sm text-muted">
                    Fees are recorded only after the market pays for equity or corporate bond units.
                  </p>
                </div>
                {data.underwritingReceipts?.length ? (
                  <ul className="divide-y divide-border">
                    {[...data.underwritingReceipts].reverse().map((receipt) => (
                      <li
                        key={receipt.key}
                        className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 text-body-sm"
                      >
                        <span>
                          {receipt.issuerName} ·{" "}
                          {receipt.instrumentType === "equity" ? "Shares" : "Corporate bond"} · T
                          {receipt.turn}
                        </span>
                        <span className="tabular-nums">
                          Gross{" "}
                          {formatUnderwritingMoney(receipt.grossPlacedLocal, receipt.currencyCode)}
                          {" · "}fee{" "}
                          {formatUnderwritingMoney(receipt.feeLocal, receipt.currencyCode)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-body-sm text-muted">No funded placements yet.</p>
                )}
              </section>
            )}
        </>
      ) : canMutate ? (
        <CharterIssueForm
          data={data}
          canMutate={canMutate}
          onChanged={load}
          showToast={showToast}
        />
      ) : null}
    </div>
  );
}

function formatUnderwritingMoney(amount: number, currencyCode: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currencyCode} ${amount.toLocaleString()}`;
  }
}
