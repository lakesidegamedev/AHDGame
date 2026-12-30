"use client";

import { useState } from "react";
import {
  CONSTITUTIONAL_REFORM_COOLDOWN_NOTE,
  CONSTITUTIONAL_REFORM_DESCRIPTIONS,
  CONSTITUTIONAL_REFORM_LABELS,
  CONSTITUTIONAL_REFORM_TARGETS,
  MONARCHY_CHANGE_NOTE,
} from "@/lib/constitution/constitutionalReformRules";
import type {
  ConstitutionalReformProvision,
  ConstitutionalReformTarget,
} from "@/lib/db/types/legislation";

export function constitutionalReformLabel({
  targetGovernmentType,
}: ConstitutionalReformProvision): string {
  return `Adopt ${CONSTITUTIONAL_REFORM_LABELS[targetGovernmentType]}`;
}

export function GuidedConstitutionalReformEditor({
  initial,
  onAdd,
}: {
  initial?: ConstitutionalReformProvision;
  onAdd: (provision: ConstitutionalReformProvision) => void;
}) {
  const [target, setTarget] = useState<ConstitutionalReformTarget>(
    initial?.targetGovernmentType ?? "parliamentaryRepublic"
  );

  return (
    <div className="space-y-4">
      <label className="block">
        Constitutional form of government
        <select
          value={target}
          onChange={(event) => setTarget(event.target.value as ConstitutionalReformTarget)}
          className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2"
        >
          {CONSTITUTIONAL_REFORM_TARGETS.map((value) => (
            <option key={value} value={value}>
              {CONSTITUTIONAL_REFORM_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      <p className="text-body-sm text-muted">
        {CONSTITUTIONAL_REFORM_DESCRIPTIONS[target]} Requires a two-thirds vote in every chamber and
        schedules transition elections after enactment.
      </p>
      <p className="text-body-sm text-muted">{MONARCHY_CHANGE_NOTE}</p>
      <p className="text-body-sm text-muted">{CONSTITUTIONAL_REFORM_COOLDOWN_NOTE}</p>
      <button
        type="button"
        className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
        onClick={() => onAdd({ type: "constitutional_reform", targetGovernmentType: target })}
      >
        Include constitutional reform
      </button>
    </div>
  );
}
