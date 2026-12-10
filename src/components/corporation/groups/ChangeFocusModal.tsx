"use client";
import { useState } from "react";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { quoteSubsidiaryFocusChange } from "@/lib/corporations/subsidiaries/rules/restructuring";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { GroupManagementView } from "./useGroupManagement";
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  INPUT,
  ModalShell,
  type RestructureFn,
} from "./RestructureModalShell";

type Member = GroupManagementView["members"][number];

function ownershipPctOf(m: Member): number {
  return m.isRoot ? 100 : (m.parentControl?.votingPercent ?? 100);
}

export function ChangeFocusModal({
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
