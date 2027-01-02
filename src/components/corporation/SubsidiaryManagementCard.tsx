"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { MAX_DIVIDEND_RATE } from "@/lib/constants/corporationsClient";
import type { CorporationDetail, SectorDetail } from "./CorporationPageTypes";
import { AppointSubsidiaryCeoModal } from "./AppointSubsidiaryCeoModal";
import { FormalizeSubsidiaryModal } from "./FormalizeSubsidiaryModal";
import { SpinOffModal } from "./SpinOffModal";
import { SubsidiaryAutoFundPanel } from "./SubsidiaryAutoFundPanel";
import { KVList, KVRow } from "./dense/DenseKit";
import { GroupChart } from "./structure/GroupChart";

const SubsidiaryOwnerTools = dynamic(
  () => import("./SubsidiaryOwnerTools").then((m) => m.SubsidiaryOwnerTools),
  { ssr: false }
);

interface SubsidiaryManagementCardProps {
  corporation: CorporationDetail;
  /** The corp's sector types and per-type counts (for the spin-off picker + cost). */
  sectors?: SectorDetail[];
  onChanged: () => void;
}

/**
 * Subsidiary-corporations Phase 1 UI (feature-gated — the parent props are only
 * populated when the flag is on). Renders, for the viewed corp:
 *  - a "Subsidiary of [Parent]" badge when it is a formalized subsidiary;
 *  - a Formalize action when the viewer controls >50% and may formalize it;
 *  - parent management controls (appoint CEO, capital injection, dividend floor,
 *    release) when the viewer is the controlling parent's CEO.
 */
export function SubsidiaryManagementCard({
  corporation,
  sectors = [],
  onChanged,
}: SubsidiaryManagementCardProps) {
  const [showAppoint, setShowAppoint] = useState(false);
  const [showFormalize, setShowFormalize] = useState(false);
  const [showSpinOff, setShowSpinOff] = useState(false);
  const [amount, setAmount] = useState("");
  const [floorPct, setFloorPct] = useState(String(corporation.parentDividendFloorPct ?? 0));
  const [dismissCaretaker, setDismissCaretaker] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");

  const parent = corporation.parentCorporation;
  const showBadge = corporation.isFormalizedSubsidiary && parent;
  const showFormalizeAction = corporation.canFormalizeAsSubsidiary && parent;
  const showManage = corporation.canManageAsParent;
  const showSpinOffAction = corporation.canSpinOff;
  // The group chart is worth showing to anyone once there is a group.
  const hasGroup = !!parent || (corporation.subsidiaries?.length ?? 0) > 0;
  const overheadPp = corporation.managementOverheadPp ?? 0;

  if (!hasGroup && !showBadge && !showFormalizeAction && !showManage && !showSpinOffAction)
    return null;

  async function post(path: string, body: unknown, key: string) {
    setBusy(key);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/subsidiary/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(apiErrorText(data, "Action failed"));
        return;
      }
      onChanged();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex min-h-8 items-baseline border-b border-card-border pb-1.5">
        <h2 className="text-body font-semibold text-foreground">Corporate structure</h2>
      </div>
      <GroupChart
        corporation={corporation}
        onSpinOff={showSpinOffAction ? () => setShowSpinOff(true) : undefined}
        spinOffCooldownTurns={corporation.spinOffCooldownTurnsRemaining ?? 0}
      />
      {overheadPp > 0 && (
        <div className="max-w-md">
          <h3 className="pb-1 text-body-lg font-semibold uppercase tracking-[0.1em] text-muted">
            Group effects
          </h3>
          <KVList>
            <KVRow
              label="Management overhead"
              value={`${overheadPp.toFixed(1)} pts of margin`}
              hint="grows with every plant the whole group runs, subsidiaries included"
            />
          </KVList>
        </div>
      )}
      {showBadge && parent && (
        <div className="flex items-center gap-2 text-body-sm">
          <span className="text-muted">
            Subsidiary of{" "}
            <Link
              href={`/corporation/${parent.sequentialId ?? parent._id}`}
              className="font-medium text-foreground hover:underline"
            >
              {parent.name}
            </Link>{" "}
            ({parent.ownershipPct.toFixed(1)}% voting)
          </span>
        </div>
      )}

      {showFormalizeAction && parent && (
        <div className="space-y-2">
          <p className="text-body-sm text-muted">
            Your corporation controls a majority of this company&apos;s voting power. You can
            formalize it as a managed subsidiary.
          </p>
          <button
            type="button"
            onClick={() => setShowFormalize(true)}
            className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Formalize as subsidiary
          </button>
        </div>
      )}

      {showManage && (
        <div className="space-y-4">
          <h3 className="text-body-lg font-medium text-muted">Manage subsidiary</h3>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowAppoint(true)}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
            >
              Appoint CEO
            </button>
          </div>

          {/* Capital injection */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-body-sm text-muted">Capital injection (parent currency)</label>
              <input
                type="number"
                min={0}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={busy !== null || !(Number(amount) > 0)}
              onClick={() => post("capital-injection", { amount: Number(amount) }, "inject")}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === "inject" ? "Working…" : "Inject"}
            </button>
          </div>

          {/* Dividend floor */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-body-sm text-muted">
                Dividend floor (%, max {MAX_DIVIDEND_RATE})
              </label>
              <input
                type="number"
                min={0}
                max={MAX_DIVIDEND_RATE}
                value={floorPct}
                onChange={(e) => setFloorPct(e.target.value)}
                className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => post("dividend-floor", { floorPct: Number(floorPct) }, "floor")}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === "floor" ? "Working…" : "Set floor"}
            </button>
          </div>

          <SubsidiaryAutoFundPanel corporation={corporation} onChanged={onChanged} />

          {/* Release */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-body-sm text-muted">
              <input
                type="checkbox"
                checked={dismissCaretaker}
                onChange={(e) => setDismissCaretaker(e.target.checked)}
              />
              Dismiss NPP caretaker on release
            </label>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => post("release", { dismissCaretaker }, "release")}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-warning/50 px-2.5 text-body-sm font-medium text-warning hover:bg-warning/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === "release" ? "Working…" : "Release subsidiary"}
            </button>
          </div>
        </div>
      )}

      <SubsidiaryOwnerTools corporation={corporation} onChanged={onChanged} />

      {err && <p className="text-body-sm text-error">{err}</p>}

      {showSpinOff && (
        <SpinOffModal
          corporationId={corporation._id}
          sectors={sectors}
          subsidiaries={corporation.subsidiaries}
          cooldownTurnsRemaining={corporation.spinOffCooldownTurnsRemaining ?? 0}
          parentSectorType={corporation.type}
          transferableTech={corporation.transferableTech}
          onClose={() => setShowSpinOff(false)}
          onSpunOff={() => {
            setShowSpinOff(false);
            onChanged();
          }}
        />
      )}
      {showAppoint && (
        <AppointSubsidiaryCeoModal
          corporationId={corporation._id}
          corporationName={corporation.name}
          onClose={() => setShowAppoint(false)}
          onAppointed={() => {
            setShowAppoint(false);
            onChanged();
          }}
        />
      )}
      {showFormalize && parent && (
        <FormalizeSubsidiaryModal
          corporationId={corporation._id}
          corporationName={corporation.name}
          parentCorporationId={parent._id}
          parentName={parent.name}
          onClose={() => setShowFormalize(false)}
          onFormalized={() => {
            setShowFormalize(false);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
