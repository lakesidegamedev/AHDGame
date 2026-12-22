"use client";

import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { displayEffect } from "@/lib/country/rules/approvalBreakdown";
import { useState } from "react";
import { buildModifierExplanation, chipMargin, toneFor } from "./modifierTitle";
import { ApprovalEffectIcon } from "@/components/approval/ApprovalEffectIcon";
import { toneText } from "@/lib/ui/tone";

const TONE_CLASSES: Record<ReturnType<typeof toneFor>, string> = {
  positive: "border-success/35 bg-success/10",
  neutral: "border-card-border bg-card-elevated/60",
  negative: "border-error/35 bg-error/10",
};

const EFFECT_TEXT_TONE: Record<ReturnType<typeof toneFor>, string> = {
  positive: "text-success",
  neutral: "text-foreground",
  negative: "text-error",
};

function ModifierChip({ modifier }: { modifier: ActiveModifier }) {
  const [open, setOpen] = useState(false);
  const tone = toneFor(modifier.effect);
  const positive = tone === "positive";
  const isAddress = modifier.source === "address";
  const margin = chipMargin(modifier);
  const marginPositive = margin != null && margin > 0;
  const lines = buildModifierExplanation(modifier);

  return (
    <div
      className={`rounded-xl border transition-colors ${TONE_CLASSES[tone]} ${
        isAddress ? "border-dashed" : ""
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
        title={lines.join("\n")}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-card-border/60 bg-background/60 ${EFFECT_TEXT_TONE[tone]}`}
          >
            <ApprovalEffectIcon sizeClass="h-3.5 w-3.5" effect={modifier.effect} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-body font-medium text-foreground">{modifier.label}</div>
            {isAddress && <div className="text-body-sm text-muted">Speech boost</div>}
          </div>
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <div className={`text-body font-semibold ${EFFECT_TEXT_TONE[tone]}`}>
            {positive ? "+" : ""}
            {displayEffect(modifier.effect) ?? 0} approval
          </div>
          {margin != null && (
            <div
              className={`text-body-sm font-medium ${
                margin === 0 ? "text-muted" : toneText(marginPositive ? "gain" : "loss")
              }`}
            >
              {marginPositive ? "+" : ""}
              {margin} margin
            </div>
          )}
        </div>
      </button>
      {open && (
        <div className="space-y-1 border-t border-card-border/50 bg-background/40 px-3.5 py-2.5 text-body-sm text-muted">
          {lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
      )}
    </div>
  );
}

interface ModifierListProps {
  modifiers: ActiveModifier[];
  emptyText?: string;
}

export function ModifierList({
  modifiers: allModifiers,
  emptyText = "No active conditions.",
}: ModifierListProps) {
  // An effect that rounds to nothing (a bank backstop of -0.00005) is noise, not a chip.
  const modifiers = allModifiers.filter((m) => displayEffect(m.effect) !== null);
  if (modifiers.length === 0) {
    return <p className="text-body italic text-muted">{emptyText}</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {modifiers.map((m) => (
        <ModifierChip key={m.id} modifier={m} />
      ))}
    </div>
  );
}
