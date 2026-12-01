"use client";

import { useState } from "react";
import ImpeachmentPanel, { type ImpeachmentPanelProps } from "@/app/whitehouse/ImpeachmentPanel";

function targetKey(target: ImpeachmentPanelProps) {
  return `${target.office ?? "president"}:${target.targetCabinetMemberId ?? target.targetCharacterId}`;
}

export function NationalImpeachmentControls({ targets }: { targets: ImpeachmentPanelProps[] }) {
  const [filingOpen, setFilingOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const filingTargets = targets.filter((target) => !target.isViewerTarget);

  if (!targets.length) return null;

  return (
    <div className="mx-auto max-w-7xl space-y-3 px-4 pt-6 sm:px-8">
      {filingTargets.length > 0 && (
        <button
          type="button"
          aria-expanded={filingOpen}
          onClick={() => setFilingOpen(!filingOpen)}
          className="rounded-lg border border-card-border px-4 py-2 text-body-sm font-semibold text-error hover:border-error"
        >
          File impeachment
        </button>
      )}
      {filingOpen && filingTargets.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-body-sm">
          Choose an official
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            className="max-w-full rounded-lg border border-card-border bg-card px-3 py-2 text-foreground"
          >
            <option value="">Select an official</option>
            {filingTargets.map((target) => (
              <option key={targetKey(target)} value={targetKey(target)}>
                {target.targetName}
              </option>
            ))}
          </select>
        </label>
      )}
      {targets.map((target) => (
        <ImpeachmentPanel
          key={targetKey(target)}
          {...target}
          showFiling={filingOpen && !target.isViewerTarget && selected === targetKey(target)}
        />
      ))}
    </div>
  );
}
