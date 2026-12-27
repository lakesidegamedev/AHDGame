"use client";

import { useState } from "react";
import {
  MAX_GROWTH_RATE,
  MIN_GROWTH_RATE,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { scaleMoney } from "@/lib/constants/moneyTimescale";
import { InlineStatus, SmallButton } from "../dense/DenseKit";
import { BulkWageControl } from "./BulkWageControl";
import type { BulkOperationsFn } from "./CeoOperationsTable";

export interface OperationsScope {
  key: string;
  country: string;
  sectorType: OperatingSectorType | null;
  label: string;
  count: number;
}

const POLICY_MIN = -25;
const POLICY_MAX = 25;
const POSTURE_STEPS = [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2] as const;

function postureLabel(p: number | null): string {
  if (p == null) return "Auto";
  if (p === 0) return "Market";
  return `${p > 0 ? "+" : ""}${Math.round(p * 100)}%`;
}

function signedPct(n: number): string {
  return `${n > 0 ? "+" : ""}${n}%`;
}

const clampPolicy = (n: number) => Math.max(POLICY_MIN, Math.min(POLICY_MAX, Math.round(n)));
const perTurn = (daily: number) => Math.round(scaleMoney(daily, "turn"));

const cellInput =
  "h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border bg-background px-1 text-right font-mono text-body-sm tabular-nums text-foreground focus:border-foreground focus:outline-none disabled:opacity-50";

type BulkActionKind = "price" | "output" | "wage" | "capacity" | "growth";

export function BulkOperationsBar({
  scopes,
  selectedIds,
  onClearSelection,
  selectionActions,
  plantsMode,
  labourEnabled,
  pricingEnabled,
  onBulkOperations,
  fmt,
  fmtSigned,
}: {
  scopes: OperationsScope[];
  selectedIds: string[];
  onClearSelection: () => void;
  selectionActions?: React.ReactNode;
  plantsMode: boolean;
  labourEnabled: boolean;
  pricingEnabled: boolean;
  onBulkOperations: BulkOperationsFn;
  fmt: (local: number) => string;
  fmtSigned: (local: number) => string;
}) {
  const [scopeKey, setScopeKey] = useState(scopes[0]?.key ?? "");
  const scope = scopes.find((s) => s.key === scopeKey) ?? scopes[0];
  const [actionKind, setActionKind] = useState<BulkActionKind>(pricingEnabled ? "price" : "output");
  const [policy, setPolicy] = useState("0");
  const [growth, setGrowth] = useState("0");
  const [posture, setPosture] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [preview, setPreview] = useState<{
    target: number;
    matched: number;
    projected: number;
    current: number;
    delta: number;
  } | null>(null);
  const [capacityPreview, setCapacityPreview] = useState<{
    action: "mothball" | "reactivate";
    eligible: number;
    locked: number;
  } | null>(null);

  if (!scope) return null;

  const usingSelection = selectedIds.length > 0;
  const targetCountry = usingSelection ? null : scope.country;
  const targetSectorType = usingSelection ? null : scope.sectorType;
  const targetIds = usingSelection ? selectedIds : undefined;
  const targetCount = usingSelection ? selectedIds.length : scope.count;

  async function previewCapacity(action: "mothball" | "reactivate") {
    setBusy(true);
    setMessage(null);
    const r = await onBulkOperations(targetCountry, targetSectorType, {
      ...(targetIds ? { sectorIds: targetIds } : {}),
      capacity: action,
      preview: true,
    });
    setBusy(false);
    if (!r.ok || !r.capacity) {
      setMessage({ tone: "error", text: r.error ?? "Failed to preview" });
      return;
    }
    if (r.capacity.eligibleCount === 0) {
      setMessage({
        tone: "error",
        text:
          action === "mothball"
            ? "No running sectors in this scope can be mothballed."
            : "No mothballed sectors in this scope.",
      });
      return;
    }
    setCapacityPreview({
      action,
      eligible: r.capacity.eligibleCount,
      locked: r.capacity.lockedCount,
    });
  }

  async function apply(
    body: Parameters<BulkOperationsFn>[2],
    describe: (matched: number) => string
  ) {
    setBusy(true);
    setMessage(null);
    const r = await onBulkOperations(targetCountry, targetSectorType, {
      ...(targetIds ? { sectorIds: targetIds } : {}),
      ...body,
    });
    setBusy(false);
    setMessage(
      r.ok
        ? { tone: "success", text: describe(r.matchedCount ?? 0) }
        : { tone: "error", text: r.error ?? "Failed" }
    );
    return r;
  }

  async function previewGrowth() {
    const target = Math.max(MIN_GROWTH_RATE, Math.min(MAX_GROWTH_RATE, Number(growth) || 0));
    setBusy(true);
    setMessage(null);
    const r = await onBulkOperations(targetCountry, targetSectorType, {
      ...(targetIds ? { sectorIds: targetIds } : {}),
      targetGrowthRate: target,
      preview: true,
    });
    setBusy(false);
    if (r.ok && r.growth) {
      setPreview({
        target,
        matched: r.matchedCount ?? 0,
        projected: r.growth.projectedTotalCostPerTurn,
        current: r.growth.currentTotalCostPerTurn,
        delta: r.growth.costDeltaPerTurn,
      });
    } else {
      setMessage({ tone: "error", text: r.error ?? "Failed to preview" });
    }
  }

  const selectCls =
    "h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none";

  return (
    <div className="space-y-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border/80 bg-card-elevated/30 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-body-sm">
        {usingSelection ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              Target: {selectedIds.length} selected
            </span>
            {selectionActions}
            <SmallButton onClick={onClearSelection}>Clear</SmallButton>
          </div>
        ) : (
          <label className="flex items-center gap-1.5 text-muted">
            Apply to
            <select
              aria-label="Bulk scope"
              value={scope.key}
              onChange={(e) => {
                setScopeKey(e.target.value);
                setPreview(null);
                setCapacityPreview(null);
                setMessage(null);
              }}
              className={`${selectCls} max-w-[15rem]`}
            >
              {scopes.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label} ({s.count})
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="flex items-center gap-1.5 text-muted">
          Action
          <select
            aria-label="Bulk action"
            value={actionKind}
            onChange={(e) => {
              setActionKind(e.target.value as BulkActionKind);
              setPreview(null);
              setCapacityPreview(null);
              setMessage(null);
            }}
            className={selectCls}
          >
            {pricingEnabled && <option value="price">Market price</option>}
            <option value="output">Output target</option>
            {labourEnabled && <option value="wage">Wage level</option>}
            {plantsMode && <option value="capacity">Mothball / Reactivate</option>}
            {!plantsMode && <option value="growth">Growth target</option>}
          </select>
        </label>

        {actionKind === "price" && pricingEnabled && (
          <span className="inline-flex items-center gap-1.5">
            <select
              id="bulk-pricing"
              aria-label="Bulk market price"
              title="Sets every targeted sector. Auto lets the market set the price."
              value={posture}
              onChange={(e) => setPosture(e.target.value)}
              className={selectCls}
            >
              <option value="auto">Auto</option>
              {POSTURE_STEPS.map((p) => (
                <option key={p} value={String(p)}>
                  {postureLabel(p)}
                </option>
              ))}
            </select>
            <SmallButton
              disabled={busy}
              onClick={() => {
                const value = posture === "auto" ? null : Number(posture);
                void apply(
                  { pricingPosture: value },
                  (n) => `Market price ${postureLabel(value)} on ${n} sectors`
                );
              }}
            >
              Set price ({targetCount})
            </SmallButton>
          </span>
        )}

        {actionKind === "output" && (
          <span className="inline-flex items-center gap-1.5">
            <input
              id="bulk-output"
              type="number"
              min={POLICY_MIN}
              max={POLICY_MAX}
              step={1}
              aria-label="Bulk output target"
              value={policy}
              onChange={(e) => setPolicy(e.target.value)}
              className={`${cellInput} w-14 border-card-border`}
            />
            <span className="text-muted">%</span>
            <SmallButton
              disabled={busy}
              onClick={() => {
                const value = clampPolicy(Number(policy) || 0);
                void apply(
                  { productionPolicy: value },
                  (n) => `Output target ${signedPct(value)} on ${n} sectors`
                );
              }}
            >
              Set output ({targetCount})
            </SmallButton>
          </span>
        )}

        {actionKind === "growth" && !plantsMode && (
          <span className="inline-flex items-center gap-1.5">
            <input
              id="bulk-growth"
              type="number"
              min={MIN_GROWTH_RATE}
              max={MAX_GROWTH_RATE}
              step={0.5}
              aria-label="Bulk growth target"
              value={growth}
              onChange={(e) => {
                setGrowth(e.target.value);
                setPreview(null);
              }}
              className={`${cellInput} w-14 border-card-border`}
            />
            <span className="text-muted">%</span>
            <SmallButton disabled={busy || preview !== null} onClick={() => void previewGrowth()}>
              Set growth
            </SmallButton>
          </span>
        )}

        {actionKind === "capacity" && plantsMode && (
          <span className="inline-flex items-center gap-1.5">
            <SmallButton
              disabled={busy || capacityPreview !== null}
              onClick={() => void previewCapacity("mothball")}
            >
              Mothball ({targetCount})
            </SmallButton>
            <SmallButton
              disabled={busy || capacityPreview !== null}
              onClick={() => void previewCapacity("reactivate")}
            >
              Reactivate ({targetCount})
            </SmallButton>
          </span>
        )}

        {actionKind === "wage" && labourEnabled && (
          <BulkWageControl
            key={usingSelection ? selectedIds.join(",") : scope.key}
            country={targetCountry}
            sectorType={targetSectorType}
            sectorIds={targetIds}
            onBulkOperations={onBulkOperations}
            fmtMoney={fmt}
          />
        )}
      </div>

      {preview && (
        <div className="flex flex-wrap items-center gap-2 text-body-sm" role="status">
          <span className="text-foreground">
            Growth {preview.target}% on {preview.matched} sectors: about{" "}
            {fmt(perTurn(preview.projected))}/turn once ramped, now {fmt(perTurn(preview.current))}
            /turn ({fmtSigned(perTurn(preview.delta))}).
          </span>
          <SmallButton
            tone="primary"
            disabled={busy}
            onClick={async () => {
              const target = preview.target;
              setPreview(null);
              await apply(
                { targetGrowthRate: target },
                (n) => `Growth target ${target}% on ${n} sectors`
              );
            }}
          >
            Confirm
          </SmallButton>
          <SmallButton disabled={busy} onClick={() => setPreview(null)}>
            Cancel
          </SmallButton>
        </div>
      )}
      {capacityPreview && (
        <div className="flex flex-wrap items-center gap-2 text-body-sm" role="status">
          <span className="text-foreground">
            {capacityPreview.action === "mothball" ? "Mothball" : "Reactivate"}{" "}
            {capacityPreview.eligible} sectors. Production and upkeep adjust next turn.
            {capacityPreview.locked > 0 &&
              ` ${capacityPreview.locked} listed or financing sectors are left as they are.`}
          </span>
          <SmallButton
            tone="primary"
            disabled={busy}
            onClick={async () => {
              const action = capacityPreview.action;
              setCapacityPreview(null);
              await apply(
                { capacity: action },
                (n) => `${action === "mothball" ? "Mothballed" : "Reactivated"} ${n} sectors`
              );
            }}
          >
            Confirm
          </SmallButton>
          <SmallButton disabled={busy} onClick={() => setCapacityPreview(null)}>
            Cancel
          </SmallButton>
        </div>
      )}
      <InlineStatus message={message?.text} tone={message?.tone ?? "muted"} />
    </div>
  );
}
