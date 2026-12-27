"use client";

import { useState } from "react";
import { Input } from "@/components/ui/Input";
import { apiErrorText } from "@/lib/errors/catalog";
import type { CorporationDetail } from "../CorporationPageTypes";
import {
  DenseSection,
  InlineStatus,
  KVList,
  KVRow,
  SmallButton,
  useCorpMoney,
} from "../dense/DenseKit";

export function OperatingReservePanel({
  corpId,
  corporation,
  onRefresh,
}: {
  corpId: string;
  corporation: CorporationDetail;
  onRefresh: () => void;
}) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const [transfer, setTransfer] = useState("");
  const [recurring, setRecurring] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ message: string; tone: "error" | "success" }>();
  const balance = corporation.operatingReserveBalance ?? 0;
  const perTurn = corporation.operatingReserveFundingPerTurn ?? 0;
  const isUnused = balance === 0 && perTurn === 0;
  const [expanded, setExpanded] = useState(!isUnused);
  const recurringValue = recurring ?? String(perTurn);
  const transferValue = Number(transfer);
  const canTransfer = Number.isFinite(transferValue) && transferValue > 0;

  async function save(kind: "fund" | "release" | "recurring", amount: number) {
    setSaving(true);
    setNotice(undefined);
    try {
      const response = await fetch(`/api/corporations/${corpId}/settings?view=operating-reserve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, amount }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setNotice({
          message: apiErrorText(payload, "Could not update the operating reserve."),
          tone: "error",
        });
        return;
      }
      if (kind === "recurring") setRecurring(undefined);
      else setTransfer("");
      setNotice({
        message: kind === "recurring" ? "Recurring funding saved." : "Transfer completed.",
        tone: "success",
      });
      onRefresh();
    } catch {
      setNotice({
        message: "Could not reach the server. Refresh to check the balances.",
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <DenseSection
      id="ceo-operating-reserve"
      title="Protected operating reserve"
      help="Covers wages, operating inputs and site upkeep when operating cash runs short."
      actions={
        isUnused ? (
          <SmallButton onClick={() => setExpanded((prev) => !prev)}>
            {expanded ? "Hide controls" : "Configure reserve"}
          </SmallButton>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <KVList>
          <KVRow label="Operating cash" value={money.fmt(corporation.liquidCapital)} />
          <KVRow label="Reserve balance" value={money.fmt(balance)} />
          {!isUnused && <KVRow label="Recurring funding" value={money.fmt(perTurn)} hint="/turn" />}
        </KVList>
        {(expanded || !isUnused) && (
          <>
            <fieldset className="space-y-1" disabled={saving}>
              <label htmlFor="operating-reserve-transfer" className="text-body-sm text-muted">
                Transfer amount
              </label>
              <Input
                id="operating-reserve-transfer"
                type="number"
                min="0"
                step="any"
                value={transfer}
                onChange={(event) => setTransfer(event.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <SmallButton
                  disabled={saving || !canTransfer || transferValue > corporation.liquidCapital}
                  onClick={() => void save("fund", transferValue)}
                >
                  Fund reserve
                </SmallButton>
                <SmallButton
                  disabled={saving || !canTransfer || transferValue > balance}
                  onClick={() => void save("release", transferValue)}
                >
                  Release to cash
                </SmallButton>
              </div>
            </fieldset>
            <form
              className="space-y-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (!saving && recurringValue.trim() !== "")
                  void save("recurring", Number(recurringValue));
              }}
            >
              <label htmlFor="operating-reserve-recurring" className="text-body-sm text-muted">
                Fund per turn
              </label>
              <Input
                id="operating-reserve-recurring"
                type="number"
                min="0"
                step="any"
                value={recurringValue}
                onChange={(event) => setRecurring(event.target.value)}
                disabled={saving}
                required
              />
              <SmallButton type="submit" disabled={saving}>
                Save recurring funding
              </SmallButton>
            </form>
          </>
        )}
        <InlineStatus message={notice?.message} tone={notice?.tone ?? "muted"} />
      </div>
    </DenseSection>
  );
}
