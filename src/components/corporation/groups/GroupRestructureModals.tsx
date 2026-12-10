"use client";
import { useMemo, useState } from "react";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import {
  GROUP_MERGE_MIN_TURNS,
  checkGroupMergeCooldown,
  quoteGroupMerge,
  quoteGroupSectorTransfer,
  quoteSubsidiaryFocusChange,
} from "@/lib/corporations/subsidiaries/rules/restructuring";
import { MergeBondPayoffPanel, type PayoffBondsFn } from "./MergeBondPayoffPanel";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import type { GroupManagementView } from "./useGroupManagement";
import { CancelMergeModal, ExpediteMergeModal } from "./GroupMergeActionsModals";
import { SellSubsidiaryModal } from "./SellSubsidiaryModal";
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  INPUT,
  ModalShell,
  type RestructureFn,
} from "./RestructureModalShell";

type Member = GroupManagementView["members"][number];

const BRAND_SWATCHES = [
  { label: "Cobalt", hex: "#3b82f6" },
  { label: "Emerald", hex: "#10b981" },
  { label: "Amber", hex: "#f59e0b" },
  { label: "Crimson", hex: "#ef4444" },
  { label: "Violet", hex: "#8b5cf6" },
  { label: "Slate", hex: "#64748b" },
];

export type RestructureModalState =
  | { kind: "merge"; fromId?: string }
  | { kind: "cancel_merge"; transitionId: string }
  | { kind: "expedite_merge"; transitionId: string }
  | { kind: "transfer"; fromId?: string; toId?: string }
  | { kind: "focus"; targetId: string }
  | { kind: "sell"; targetId?: string }
  | null;

export function GroupRestructureModal({
  modal,
  data,
  busy,
  onClose,
  onSubmit,
  onPayoffBonds,
  onRefresh,
}: {
  modal: RestructureModalState;
  data: GroupManagementView;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
  onPayoffBonds?: PayoffBondsFn;
  onRefresh?: () => Promise<void>;
}) {
  if (!modal) return null;
  if (modal.kind === "sell") {
    return (
      <SellSubsidiaryModal
        data={data}
        initialTargetId={modal.targetId}
        busy={busy}
        onClose={onClose}
        onCreated={async () => {
          await onRefresh?.();
        }}
      />
    );
  }
  if (modal.kind === "merge") {
    return (
      <MergeCompaniesModal
        data={data}
        initialFromId={modal.fromId}
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
        onPayoffBonds={onPayoffBonds}
      />
    );
  }
  if (modal.kind === "cancel_merge") {
    return (
      <CancelMergeModal
        data={data}
        transitionId={modal.transitionId}
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );
  }
  if (modal.kind === "expedite_merge") {
    return (
      <ExpediteMergeModal
        data={data}
        transitionId={modal.transitionId}
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );
  }
  if (modal.kind === "transfer") {
    return (
      <MoveSectorsModal
        data={data}
        initialFromId={modal.fromId}
        initialToId={modal.toId}
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );
  }
  return (
    <ChangeFocusModal
      data={data}
      targetId={modal.targetId}
      busy={busy}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

function ownershipPctOf(m: Member): number {
  return m.isRoot ? 100 : (m.parentControl?.votingPercent ?? 100);
}

function MergeCompaniesModal({
  data,
  initialFromId,
  busy,
  onClose,
  onSubmit,
  onPayoffBonds,
}: {
  data: GroupManagementView;
  initialFromId?: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
  onPayoffBonds?: PayoffBondsFn;
}) {
  const { formatAmount } = useCurrency();
  const subs = data.members.filter((m) => !m.isRoot);
  const defaultFrom =
    (initialFromId && subs.find((s) => s.id === initialFromId)?.id) ?? subs[0]?.id ?? "";
  const defaultTo =
    data.members.find((m) => m.id !== defaultFrom && !m.isRoot)?.id ??
    data.members.find((m) => m.id !== defaultFrom)?.id ??
    "";

  const [fromId, setFromId] = useState(defaultFrom);
  const [toId, setToId] = useState(defaultTo);
  const [dealMode, setDealMode] = useState<"stock" | "cash">("stock");
  const [targetTurns, setTargetTurns] = useState<number | null>(null);
  const [preset, setPreset] = useState<"to" | "from" | "custom">("to");
  const [localError, setLocalError] = useState("");
  const [payoffClearedForId, setPayoffClearedForId] = useState<string | null>(null);

  const fromCorp = data.members.find((m) => m.id === fromId);
  const toCorp = data.members.find((m) => m.id === toId);

  const [name, setName] = useState(toCorp?.name ?? "");
  const [takePrivate, setTakePrivate] = useState(toCorp?.isPrivate === true);
  const [ticker, setTicker] = useState(toCorp?.tickerSymbol ?? "");
  const [brandColor, setBrandColor] = useState(toCorp?.brandColor ?? "#3b82f6");
  const [primaryType, setPrimaryType] = useState<OperatingSectorType>(
    toCorp?.primaryType ?? "manufacturing"
  );
  const [secondaryType, setSecondaryType] = useState<OperatingSectorType | "">(
    toCorp?.secondaryType ?? ""
  );
  const [ceoSource, setCeoSource] = useState<"to" | "from">("to");
  const [directiveSource, setDirectiveSource] = useState<"to" | "from">("to");
  const [dividendFloorPct, setDividendFloorPct] = useState(toCorp?.parentDividendFloorPct ?? 0);

  function applyPreset(
    nextPreset: "to" | "from" | "custom",
    f: Member | undefined,
    t: Member | undefined
  ) {
    setPreset(nextPreset);
    if (!f || !t) return;
    const src = nextPreset === "from" ? f : t;
    const other = nextPreset === "from" ? t : f;
    setName(nextPreset === "custom" ? `${t.name.split(" ")[0]} Group` : src.name);
    setTicker(src.tickerSymbol ?? other.tickerSymbol ?? "");
    setBrandColor(src.brandColor ?? "#3b82f6");
    setPrimaryType(src.primaryType);
    const autoSec =
      src.secondaryType && src.secondaryType !== src.primaryType
        ? src.secondaryType
        : other.primaryType !== src.primaryType
          ? other.primaryType
          : "";
    setSecondaryType(autoSec);
    setCeoSource(nextPreset === "from" ? "from" : "to");
    setDirectiveSource(nextPreset === "from" ? "from" : "to");
    setDividendFloorPct(src.parentDividendFloorPct ?? 0);
    if (t.isRoot) setTakePrivate(t.isPrivate);
  }

  const quote = useMemo(() => {
    if (!fromCorp || !toCorp) return null;
    return quoteGroupMerge({
      fromValuationAnchor: fromCorp.marketCapAnchor ?? 0,
      toValuationAnchor: toCorp.marketCapAnchor ?? 0,
      fromOwnershipPct: ownershipPctOf(fromCorp),
      toOwnershipPct: ownershipPctOf(toCorp),
      toIsParent: toCorp.isRoot,
      takePrivate: toCorp.isRoot ? toCorp.isPrivate : takePrivate,
      requestedDealMode: dealMode,
      fromHasActiveBank: Boolean(fromCorp.bankCharter),
      toHasActiveBank: Boolean(toCorp.bankCharter),
      fromBankCurrency: fromCorp.bankCharter?.currency ?? null,
      toBankCurrency: toCorp.bankCharter?.currency ?? null,
      targetTurns,
    });
  }, [fromCorp, toCorp, dealMode, takePrivate, targetTurns]);

  if (!fromCorp || !toCorp || !quote) {
    return (
      <ModalShell title="Merge companies" onClose={onClose}>
        <p className="text-body-sm text-muted">At least one subsidiary is required to merge.</p>
      </ModalShell>
    );
  }

  const isSubToSub = !toCorp.isRoot;
  const effectivePrivate = quote.effectiveMode === "stock" ? false : takePrivate;
  const parentCash = data.parentCashAnchor ?? 0;
  const fromCash = fromCorp.liquidCapitalAnchor ?? 0;
  const fromBondCount =
    fromCorp.outstandingBondCount ?? ((fromCorp.currentDebtAnchor ?? 0) > 0 ? 1 : 0);
  const fromBondPayoff = fromCorp.bondPayoffAnchor ?? fromCorp.currentDebtAnchor ?? 0;
  const hasOutstandingBonds = fromBondCount > 0 || fromBondPayoff > 0;
  const fromImfDebt = fromCorp.imfDebtAnchor ?? 0;
  const fromImfBailout = fromCorp.imfBailoutActive === true;
  const canAfford = parentCash >= quote.totalUpfrontAnchor;
  const primaryChoices = [...new Set([toCorp.primaryType, fromCorp.primaryType])];
  const secondaryChoices = [
    ...new Set(
      [
        toCorp.primaryType,
        toCorp.secondaryType,
        fromCorp.primaryType,
        fromCorp.secondaryType,
      ].filter((v): v is OperatingSectorType => Boolean(v) && v !== primaryType)
    ),
  ];

  const cooldown = checkGroupMergeCooldown({
    fromName: fromCorp.name,
    fromLastMergeTurn: fromCorp.lastGroupMergeTurn,
    toName: toCorp.name,
    toLastMergeTurn: toCorp.lastGroupMergeTurn,
    currentTurn: data.currentTurn,
  });
  const missingPublicTicker =
    quote.effectiveMode === "stock" && toCorp.isPrivate && !ticker.trim() && !toCorp.tickerSymbol;

  const blocked =
    fromId === toId
      ? "Choose two different companies."
      : hasOutstandingBonds
        ? `Pay off ${fromCorp.name}'s outstanding bonds above before starting this merger.`
        : fromImfDebt > 0
          ? `${fromCorp.name} has an outstanding IMF facility (${formatAmount(fromImfDebt)}). Repay it before merging.`
          : fromCash < 0
            ? `${fromCorp.name} has negative cash (${formatAmount(fromCash)}). Clear the deficit before merging.`
            : cooldown.blocked
              ? cooldown.reason
              : quote.currencyConflict
                ? "Cannot combine active banks operating in different currencies."
                : isSubToSub && name.trim().length < 2
                  ? "Enter a name for the resulting corporation."
                  : missingPublicTicker
                    ? "Enter a 2 to 6 character ticker symbol to list a private surviving subsidiary publicly."
                    : !canAfford
                      ? `Parent needs ${formatAmount(quote.totalUpfrontAnchor)} cash.`
                      : null;

  const combinedDeposits =
    (fromCorp.bankCharter?.totalDeposits ?? 0) + (toCorp.bankCharter?.totalDeposits ?? 0);
  const combinedLoans =
    (fromCorp.bankCharter?.totalLoans ?? 0) + (toCorp.bankCharter?.totalLoans ?? 0);
  const combinedReserves =
    (fromCorp.bankCharter?.cashReserves ?? 0) + (toCorp.bankCharter?.cashReserves ?? 0);
  const combinedPosted =
    (fromCorp.bankCharter?.postedCapital ?? 0) + (toCorp.bankCharter?.postedCapital ?? 0);

  async function submit() {
    if (blocked) return;
    setLocalError("");
    const res = await onSubmit(
      {
        action: "merge",
        fromCorpId: fromId,
        toCorpId: toId,
        dealMode: quote!.effectiveMode === "stock" ? "stock" : "cash",
        targetTurns: quote!.turns,
        ...(isSubToSub
          ? {
              design: {
                name: name.trim(),
                isPrivate: effectivePrivate,
                tickerSymbol: effectivePrivate ? null : ticker.trim().toUpperCase() || null,
                brandColor,
                primaryType,
                secondaryType: secondaryType || null,
                ceoSource,
                dividendFloorPct,
                directiveSource,
              },
            }
          : {}),
      },
      data.rootId
    );
    if (res.ok) onClose();
    else setLocalError(res.error);
  }

  return (
    <ModalShell title="Merge companies" maxWidth="max-w-2xl" onClose={onClose}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-body-sm">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Absorb (closes)
          </span>
          <select
            className={INPUT}
            value={fromId}
            onChange={(e) => {
              const nextFrom = e.target.value;
              const nextTo =
                toId === nextFrom
                  ? (data.members.find((m) => m.id !== nextFrom)?.id ?? toId)
                  : toId;
              setFromId(nextFrom);
              setToId(nextTo);
              setTargetTurns(null);
              setLocalError("");
              applyPreset(
                "to",
                data.members.find((m) => m.id === nextFrom),
                data.members.find((m) => m.id === nextTo)
              );
            }}
          >
            {subs.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({formatPercent(ownershipPctOf(c), 1)} · {formatAmount(c.marketCapAnchor)}
                {c.mergeCooldownLeft > 0 ? ` · cooldown ${c.mergeCooldownLeft}t` : ""})
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-body-sm">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Merge into (survives)
          </span>
          <select
            className={INPUT}
            value={toId}
            onChange={(e) => {
              const nextTo = e.target.value;
              setToId(nextTo);
              setTargetTurns(null);
              applyPreset(
                "to",
                fromCorp,
                data.members.find((m) => m.id === nextTo)
              );
            }}
          >
            {data.members
              .filter((m) => m.id !== fromId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.isRoot ? "(Parent)" : `(${formatPercent(ownershipPctOf(c), 1)})`}
                  {c.mergeCooldownLeft > 0 ? ` · cooldown ${c.mergeCooldownLeft}t` : ""}
                </option>
              ))}
          </select>
        </label>
      </div>

      {hasOutstandingBonds && (
        <MergeBondPayoffPanel
          corpId={fromCorp.id}
          corpName={fromCorp.name}
          rootId={data.rootId}
          bondCount={fromBondCount}
          bondPayoffAnchor={fromBondPayoff}
          subsidiaryCashAnchor={fromCash}
          parentCashAnchor={parentCash}
          imfBailoutActive={fromImfBailout}
          busy={busy}
          onPayoffBonds={onPayoffBonds}
          onCleared={(clearedId) => {
            setLocalError("");
            setPayoffClearedForId(clearedId);
          }}
        />
      )}

      {!hasOutstandingBonds && payoffClearedForId === fromCorp.id && (
        <p
          role="status"
          className="rounded-[var(--corp-rad,6px)] border border-success/45 bg-card px-3 py-2 text-body-sm text-success"
        >
          Outstanding bonds on {fromCorp.name} were paid off. You can now start this merger.
        </p>
      )}

      {quote.hasMinority && (
        <div className="space-y-2 text-body-sm">
          <div className="flex items-center justify-between border-b border-card-border pb-1">
            <span className="font-semibold uppercase tracking-[0.08em] text-muted">
              Minority share treatment
            </span>
            <span className="font-mono tabular-nums text-muted">
              Ratio {formatScore(quote.exchangeRatio, 2)}x
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              disabled={!quote.stockAllowed}
              onClick={() => {
                setDealMode("stock");
                setTakePrivate(false);
              }}
              className={`rounded-[var(--corp-rad,6px)] border p-3 text-left space-y-1 ${
                quote.effectiveMode === "stock"
                  ? "border-primary bg-card"
                  : "border-card-border bg-background hover:bg-card"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">Stock-for-Stock</span>
                <span className="font-mono font-semibold text-success">0 buyout</span>
              </div>
              <p className="text-muted">
                Minority holders and float roll over into the merged public corporation.
              </p>
              <div className="font-mono tabular-nums text-foreground">
                {quote.stockAllowed
                  ? `Parent ${formatPercent(quote.stockParentPct, 1)} / Minority ${formatPercent(quote.stockMinorityPct, 1)}`
                  : quote.stockBlockReason}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDealMode("cash")}
              className={`rounded-[var(--corp-rad,6px)] border p-3 text-left space-y-1 ${
                quote.effectiveMode === "cash"
                  ? "border-primary bg-card"
                  : "border-card-border bg-background hover:bg-card"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">Cash Buyout (+10%)</span>
                <span className="font-mono font-semibold text-warning tabular-nums">
                  {formatAmount(quote.cashBuyoutTotalAnchor)}
                </span>
              </div>
              <p className="text-muted">
                Freeze-out buyout pays minority holders and cancels public float.
              </p>
              <div className="font-mono tabular-nums text-foreground">
                Parent 100.0% (unlocks Private)
              </div>
            </button>
          </div>
        </div>
      )}

      {isSubToSub ? (
        <div className="space-y-2.5 text-body-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-1">
            <span className="font-semibold uppercase tracking-[0.08em] text-muted">
              Resulting corporation
            </span>
            <div className="inline-flex items-center gap-1 rounded-full bg-card p-0.5">
              {(["to", "from", "custom"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyPreset(p, fromCorp, toCorp)}
                  className={`rounded-full px-2.5 py-0.5 text-body-sm ${
                    preset === p
                      ? "bg-primary font-semibold text-primary-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {p === "to"
                    ? `Keep ${toCorp.name.split(" ")[0]}`
                    : p === "from"
                      ? `Keep ${fromCorp.name.split(" ")[0]}`
                      : "Custom"}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="block space-y-1 sm:col-span-2">
              <span className="text-muted">Name</span>
              <input
                className={INPUT}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setPreset("custom");
                }}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-muted">Listing</span>
              <select
                className={INPUT}
                value={effectivePrivate ? "private" : "public"}
                onChange={(e) => {
                  const priv = e.target.value === "private";
                  setTakePrivate(priv);
                  if (priv && quote.hasMinority) setDealMode("cash");
                }}
              >
                <option value="public">Public</option>
                <option value="private" disabled={quote.resultingOwnershipPct < 100}>
                  Private {quote.resultingOwnershipPct < 100 ? "(100% only)" : ""}
                </option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-3">
            {!effectivePrivate ? (
              <label className="block space-y-1">
                <span className="text-muted">Ticker</span>
                <input
                  className={`${INPUT} font-mono uppercase`}
                  maxLength={6}
                  value={ticker}
                  onChange={(e) => setTicker(e.target.value.toUpperCase())}
                />
              </label>
            ) : (
              <p className="py-1.5 text-muted">Private subsidiary (unlisted)</p>
            )}
            <div className="space-y-1 sm:col-span-2">
              <span className="block text-muted">Brand color</span>
              <div className="flex flex-wrap gap-1">
                {BRAND_SWATCHES.map((sw) => (
                  <button
                    key={sw.hex}
                    type="button"
                    onClick={() => setBrandColor(sw.hex)}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-body-sm ${
                      brandColor === sw.hex
                        ? "border-foreground bg-card font-semibold text-foreground"
                        : "border-card-border text-muted"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: sw.hex }}
                    />
                    {sw.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <label className="block space-y-1">
              <span className="text-muted">Primary focus</span>
              <select
                className={INPUT}
                value={primaryType}
                onChange={(e) => {
                  const next = e.target.value as OperatingSectorType;
                  setPrimaryType(next);
                  if (secondaryType === next) setSecondaryType("");
                }}
              >
                {primaryChoices.map((k) => (
                  <option key={k} value={k}>
                    {OPERATING_SECTOR_TYPE_LABELS[k] ?? k}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted">Secondary focus</span>
              <select
                className={INPUT}
                value={secondaryType}
                onChange={(e) => setSecondaryType(e.target.value as OperatingSectorType | "")}
              >
                <option value="">None</option>
                {secondaryChoices.map((k) => (
                  <option key={k} value={k}>
                    {OPERATING_SECTOR_TYPE_LABELS[k] ?? k}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted">CEO &amp; directive</span>
              <select
                className={INPUT}
                value={ceoSource}
                onChange={(e) => {
                  const v = e.target.value as "to" | "from";
                  setCeoSource(v);
                  setDirectiveSource(v);
                }}
              >
                <option value="to">Keep {toCorp.name.split(" ")[0]}</option>
                <option value="from">Keep {fromCorp.name.split(" ")[0]}</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted">Div floor %</span>
              <input
                type="number"
                min={0}
                max={90}
                className={`${INPUT} font-mono tabular-nums`}
                value={dividendFloorPct}
                onChange={(e) =>
                  setDividendFloorPct(Math.max(0, Math.min(90, Number(e.target.value) || 0)))
                }
              />
            </label>
          </div>
        </div>
      ) : (
        <p className="text-body-sm text-muted">
          Absorbing directly into parent <strong className="text-foreground">{toCorp.name}</strong>.
          Parent identity and listing status remain unchanged.
        </p>
      )}

      {quote.twoBanks && !quote.currencyConflict && (
        <div className="rounded-[var(--corp-rad,6px)] border border-success/45 bg-card px-3 py-2.5 text-body-sm space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold uppercase tracking-[0.08em] text-success">
              Bank charter consolidation ({toCorp.bankCharter?.currency})
            </span>
            <span className="font-mono text-muted">+12 turns · +$5.0M</span>
          </div>
          <div className="grid grid-cols-2 gap-2 font-mono tabular-nums sm:grid-cols-4">
            <div>
              <span className="block text-muted">Posted cap</span>
              <strong>{formatAmount(combinedPosted)}</strong>
            </div>
            <div>
              <span className="block text-muted">Deposits</span>
              <strong>{formatAmount(combinedDeposits)}</strong>
            </div>
            <div>
              <span className="block text-muted">Loans</span>
              <strong>{formatAmount(combinedLoans)}</strong>
            </div>
            <div>
              <span className="block text-muted">Reserves</span>
              <strong>{formatAmount(combinedReserves)}</strong>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2 rounded-[var(--corp-rad,6px)] border border-card-border bg-card p-3 text-body-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Integration speed
          </span>
          <div className="flex flex-wrap gap-1">
            {(quote.twoBanks ? [36, 24, 18, 12] : [24, 18, 12]).map((turnsOpt) => (
              <button
                key={turnsOpt}
                type="button"
                onClick={() => setTargetTurns(turnsOpt === quote.baseTurns ? null : turnsOpt)}
                className={`rounded-[4px] border px-2 py-0.5 font-mono text-body-sm ${
                  quote.turns === turnsOpt
                    ? "border-primary bg-background font-semibold text-foreground"
                    : "border-card-border text-muted hover:text-foreground"
                }`}
              >
                {turnsOpt === quote.baseTurns
                  ? `Standard (${turnsOpt}t)`
                  : turnsOpt === GROUP_MERGE_MIN_TURNS
                    ? `Fastest (${turnsOpt}t)`
                    : `${turnsOpt}t`}
              </button>
            ))}
          </div>
        </div>
        <label className="block space-y-1">
          <span className="sr-only">Turns to cut</span>
          <input
            type="range"
            min={0}
            max={quote.baseTurns - GROUP_MERGE_MIN_TURNS}
            value={quote.expediteTurns}
            onChange={(e) => {
              const cut = Number(e.target.value) || 0;
              setTargetTurns(cut === 0 ? null : quote.baseTurns - cut);
            }}
            className="w-full accent-primary"
          />
          <div className="flex justify-between font-mono text-body-sm text-muted">
            <span>Standard ({quote.baseTurns}t)</span>
            <span>
              {quote.expediteTurns > 0
                ? `${quote.turns}t (-${quote.expediteTurns}t)`
                : "No speedup"}
            </span>
            <span>Min ({GROUP_MERGE_MIN_TURNS}t)</span>
          </div>
        </label>
        <p className="text-muted">
          Speedups buy extra financial services advisory capacity (100% financial services). Each
          additional turn cut costs increasingly more.
        </p>
      </div>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Duration</dt>
          <dd className="font-mono font-semibold tabular-nums">
            {quote.turns} turns
            {quote.expediteTurns > 0 ? ` (-${quote.expediteTurns}t from ${quote.baseTurns}t)` : ""}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Base integration fee (80% financial services / 20% filing)</dt>
          <dd className="font-mono tabular-nums">{formatAmount(quote.integrationFeeAnchor)}</dd>
        </div>
        {quote.speedupFeeAnchor > 0 && (
          <div className="flex justify-between py-1.5 text-info">
            <dt>Speedup advisory surcharge (100% financial services)</dt>
            <dd className="font-mono font-semibold tabular-nums">
              {formatAmount(quote.speedupFeeAnchor)}
            </dd>
          </div>
        )}
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Financial services advisory spend</dt>
          <dd className="font-mono tabular-nums">
            {formatAmount(Math.round(quote.advisory.advisoryPerTurnAnchor))}/t for {quote.turns}t
          </dd>
        </div>
        {quote.buyoutCostAnchor > 0 && (
          <div className="flex justify-between py-1.5 text-warning">
            <dt>Minority cash buyout (+10% premium)</dt>
            <dd className="font-mono font-semibold tabular-nums">
              {formatAmount(quote.buyoutCostAnchor)}
            </dd>
          </div>
        )}
        <div className="flex justify-between py-1.5 font-semibold">
          <dt>Total upfront (paid by parent)</dt>
          <dd className={`font-mono tabular-nums ${canAfford ? "" : "text-error"}`}>
            {formatAmount(quote.totalUpfrontAnchor)}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Margin penalty &amp; cooldown</dt>
          <dd className="font-mono tabular-nums text-warning">
            {quote.marginPenaltyPts} pts on both ({quote.turns}t) · {quote.cooldownTurns}t cooldown
          </dd>
        </div>
      </dl>

      {(blocked || localError) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="font-mono text-body-sm tabular-nums text-muted">
          Parent cash: {formatAmount(parentCash)}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || Boolean(blocked)}
            onClick={submit}
            className={BTN_PRIMARY}
          >
            {busy ? "Starting..." : `Start merger (${quote.turns}t)`}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function MoveSectorsModal({
  data,
  initialFromId,
  initialToId,
  busy,
  onClose,
  onSubmit,
}: {
  data: GroupManagementView;
  initialFromId?: string;
  initialToId?: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
}) {
  const { formatAmount } = useCurrency();
  const [fromId, setFromId] = useState(initialFromId ?? data.rootId);
  const [toId, setToId] = useState(
    initialToId && initialToId !== (initialFromId ?? data.rootId)
      ? initialToId
      : (data.members.find((m) => m.id !== (initialFromId ?? data.rootId))?.id ?? "")
  );
  const [picked, setPicked] = useState<string[]>([]);
  const [localError, setLocalError] = useState("");

  const fromCorp = data.members.find((m) => m.id === fromId);
  const toCorp = data.members.find((m) => m.id === toId);
  const inTransit = new Set(
    (data.pendingTransitions ?? []).flatMap((t) => (t.kind === "transfer" ? t.sectorIds : []))
  );
  const available = (fromCorp?.sectors ?? []).filter((s) => !inTransit.has(s.id));
  const validPicked = picked.filter((id) => available.some((s) => s.id === id));
  const quote = quoteGroupSectorTransfer(validPicked.length);
  const parentCash = data.parentCashAnchor ?? 0;

  if (!fromCorp || !toCorp) return null;

  const fromPct = ownershipPctOf(fromCorp);
  const toPct = ownershipPctOf(toCorp);
  const blocked =
    fromId === toId
      ? "Choose two different companies."
      : !fromCorp.isRoot && fromPct < 99.99
        ? `${fromCorp.name} must be 100% wholly owned to move sectors out.`
        : !toCorp.isRoot && toPct < 99.99
          ? `${toCorp.name} must be 100% wholly owned to receive sectors.`
          : fromCorp.transferCooldownLeft > 0
            ? `${fromCorp.name} transfer cooldown: ${fromCorp.transferCooldownLeft}t left.`
            : toCorp.transferCooldownLeft > 0
              ? `${toCorp.name} transfer cooldown: ${toCorp.transferCooldownLeft}t left.`
              : validPicked.length === 0
                ? "Select at least one sector."
                : parentCash < quote.feeAnchor
                  ? `Parent needs ${formatAmount(quote.feeAnchor)} cash.`
                  : null;

  async function submit() {
    if (blocked) return;
    setLocalError("");
    const res = await onSubmit(
      { action: "transfer", fromCorpId: fromId, toCorpId: toId, sectorIds: validPicked },
      data.rootId
    );
    if (res.ok) onClose();
    else setLocalError(res.error);
  }

  return (
    <ModalShell title="Move sectors" onClose={onClose}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-body-sm">
        <label className="block space-y-1">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">From</span>
          <select
            className={INPUT}
            value={fromId}
            onChange={(e) => {
              const next = e.target.value;
              setFromId(next);
              setPicked([]);
              if (toId === next) {
                setToId(data.members.find((m) => m.id !== next)?.id ?? toId);
              }
            }}
          >
            {data.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({(m.sectors ?? []).length}
                {ownershipPctOf(m) < 99.99 ? ` · ${formatPercent(ownershipPctOf(m), 1)}` : ""})
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">To</span>
          <select className={INPUT} value={toId} onChange={(e) => setToId(e.target.value)}>
            {data.members
              .filter((m) => m.id !== fromId)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({OPERATING_SECTOR_TYPE_LABELS[m.primaryType] ?? m.primaryType}
                  {ownershipPctOf(m) < 99.99 ? ` · ${formatPercent(ownershipPctOf(m), 1)}` : ""})
                </option>
              ))}
          </select>
        </label>
      </div>

      <div className="space-y-1.5 text-body-sm">
        <div className="flex items-center justify-between">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Sectors in {fromCorp.name}
          </span>
          {available.length > 0 && (
            <button
              type="button"
              className="text-info hover:underline"
              onClick={() =>
                setPicked(validPicked.length === available.length ? [] : available.map((s) => s.id))
              }
            >
              {validPicked.length === available.length ? "Clear" : "Select all"}
            </button>
          )}
        </div>
        <div className="max-h-52 divide-y divide-card-border/60 overflow-y-auto rounded-[var(--corp-rad,6px)] border border-card-border">
          {available.length === 0 ? (
            <p className="p-3 text-muted">No available sectors to transfer.</p>
          ) : (
            available.map((s) => {
              const checked = validPicked.includes(s.id);
              const match =
                s.sectorType === toCorp.primaryType
                  ? { label: "Primary (+5 pts)", cls: "text-success" }
                  : toCorp.secondaryType && s.sectorType === toCorp.secondaryType
                    ? { label: "Secondary (+2.5 pts)", cls: "text-info" }
                    : { label: "Off-focus (-15 pts)", cls: "text-warning" };
              return (
                <label
                  key={s.id}
                  className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 hover:bg-card"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setPicked((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                        )
                      }
                    />
                    <span className="truncate font-medium text-foreground">{s.name}</span>
                  </span>
                  <span className={`shrink-0 font-mono tabular-nums ${match.cls}`}>
                    {match.label}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </div>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Duration</dt>
          <dd className="font-mono font-semibold tabular-nums">{quote.turns} turns</dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Fee (80% financial services / 20% filing)</dt>
          <dd className="font-mono font-semibold tabular-nums">
            {formatAmount(quote.feeAnchor)}
            {quote.feeAnchor > 0 &&
              ` (${formatAmount(Math.round(quote.advisory.advisoryPerTurnAnchor))}/t)`}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Margin penalty &amp; cooldown</dt>
          <dd className="font-mono tabular-nums text-warning">
            {quote.marginPenaltyPts} pts ({quote.turns}t) · {quote.cooldownTurns}t transfer cooldown
          </dd>
        </div>
      </dl>

      {(blocked || localError) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="font-mono text-body-sm tabular-nums text-muted">
          Parent cash: {formatAmount(parentCash)}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || Boolean(blocked)}
            onClick={submit}
            className={BTN_PRIMARY}
          >
            {busy ? "Starting..." : `Start transfer (${quote.turns}t)`}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function ChangeFocusModal({
  data,
  targetId,
  busy,
  onClose,
  onSubmit,
}: {
  data: GroupManagementView;
  targetId: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
}) {
  const { formatAmount } = useCurrency();
  const corp = data.members.find((m) => m.id === targetId);
  const [primaryType, setPrimaryType] = useState<OperatingSectorType>(
    corp?.primaryType ?? "manufacturing"
  );
  const [secondaryType, setSecondaryType] = useState<OperatingSectorType | "">(
    corp?.secondaryType ?? ""
  );
  const [localError, setLocalError] = useState("");

  if (!corp) return null;

  const quote = quoteSubsidiaryFocusChange({
    currentPrimary: corp.primaryType,
    currentSecondary: corp.secondaryType,
    nextPrimary: primaryType,
    nextSecondary: secondaryType || null,
  });
  const parentCash = data.parentCashAnchor ?? 0;
  const pct = ownershipPctOf(corp);

  const blocked =
    !corp.isRoot && pct < 99.99
      ? `${corp.name} must be 100% wholly owned to change specialization.`
      : corp.focusCooldownLeft > 0
        ? `Focus switch on cooldown (${corp.focusCooldownLeft}t remaining).`
        : secondaryType && secondaryType === primaryType
          ? "Primary and secondary focus must be different."
          : !quote.primaryChanged && !quote.secondaryChanged
            ? "Choose a different primary or secondary focus."
            : parentCash < quote.feeAnchor
              ? `Parent needs ${formatAmount(quote.feeAnchor)} cash.`
              : null;

  async function submit() {
    if (blocked) return;
    setLocalError("");
    const res = await onSubmit(
      {
        action: "focus",
        targetCorpId: corp!.id,
        primaryType,
        secondaryType: secondaryType || null,
      },
      data.rootId
    );
    if (res.ok) onClose();
    else setLocalError(res.error);
  }

  return (
    <ModalShell
      title={`Change specialization · ${corp.name}`}
      maxWidth="max-w-md"
      onClose={onClose}
    >
      <div className="space-y-3 text-body-sm">
        <label className="block space-y-1">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Primary focus (+5 pts margin)
          </span>
          <select
            className={INPUT}
            value={primaryType}
            onChange={(e) => setPrimaryType(e.target.value as OperatingSectorType)}
          >
            {OPERATING_SECTOR_TYPES.map((t) => (
              <option key={t} value={t}>
                {OPERATING_SECTOR_TYPE_LABELS[t] ?? t}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-semibold uppercase tracking-[0.08em] text-muted">
            Secondary focus (+2.5 pts · optional)
          </span>
          <select
            className={INPUT}
            value={secondaryType}
            onChange={(e) => setSecondaryType(e.target.value as OperatingSectorType | "")}
          >
            <option value="">None</option>
            {OPERATING_SECTOR_TYPES.map((t) => (
              <option key={t} value={t}>
                {OPERATING_SECTOR_TYPE_LABELS[t] ?? t}
              </option>
            ))}
          </select>
        </label>
      </div>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Fee (80% financial services / 20% filing)</dt>
          <dd className="font-mono font-semibold tabular-nums">{formatAmount(quote.feeAnchor)}</dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Penalty &amp; cooldown</dt>
          <dd className="font-mono tabular-nums text-warning">
            {quote.marginPenaltyPts} pts ({quote.penaltyTurns}t) · {quote.cooldownTurns}t cooldown
          </dd>
        </div>
      </dl>

      {quote.primaryChanged && (
        <p className="text-body-sm text-warning">
          Changing primary focus resets industry-specific tech unlocks from{" "}
          {OPERATING_SECTOR_TYPE_LABELS[corp.primaryType] ?? corp.primaryType}.
        </p>
      )}

      {(blocked || localError) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Cancel
        </button>
        <button
          type="button"
          disabled={busy || Boolean(blocked)}
          onClick={submit}
          className={BTN_PRIMARY}
        >
          {busy ? "Saving..." : "Apply change"}
        </button>
      </div>
    </ModalShell>
  );
}
