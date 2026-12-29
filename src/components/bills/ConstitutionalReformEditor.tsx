"use client";

import {
  CONSTITUTIONAL_REFORM_COOLDOWN_NOTE,
  CONSTITUTIONAL_REFORM_DESCRIPTIONS,
  CONSTITUTIONAL_REFORM_LABELS,
  CONSTITUTIONAL_REFORM_TARGETS,
  MONARCHY_CHANGE_NOTE,
} from "@/lib/constitution/constitutionalReformRules";
import type { ConstitutionalReformTarget } from "@/lib/db/types/legislation";

/**
 * Opt-in editor for the `constitutional_reform` bill provision on social
 * category bills. Lets legislators across different forms of government propose
 * a supermajority constitutional transition between systems.
 */
export function ConstitutionalReformEditor({
  include,
  onIncludeChange,
  target,
  onTargetChange,
}: {
  include: boolean;
  onIncludeChange: (next: boolean) => void;
  target: ConstitutionalReformTarget;
  onTargetChange: (next: ConstitutionalReformTarget) => void;
}) {
  return (
    <div className="rounded-lg border border-dashed border-warning/35 bg-warning/5 p-3 space-y-3">
      <p className="text-body-sm font-medium text-muted">
        Constitutional reform (optional, requires two-thirds supermajority)
      </p>
      <label className="flex cursor-pointer items-center gap-2 text-body-sm text-muted">
        <input
          type="checkbox"
          checked={include}
          onChange={(e) => onIncludeChange(e.target.checked)}
          className="rounded"
        />
        Change the constitutional form of government
      </label>
      <div className="flex flex-wrap items-center gap-3 text-body-sm text-muted">
        {CONSTITUTIONAL_REFORM_TARGETS.map((option) => (
          <label key={option} className="flex cursor-pointer items-center gap-1.5">
            <input
              type="radio"
              name="constitutional-reform-target"
              checked={target === option}
              disabled={!include}
              onChange={() => onTargetChange(option)}
            />
            {CONSTITUTIONAL_REFORM_LABELS[option]}
          </label>
        ))}
      </div>
      <p className="text-body-sm italic text-muted/60">
        {include
          ? `${CONSTITUTIONAL_REFORM_DESCRIPTIONS[target]} Requires a two-thirds vote in every chamber and triggers transition elections after enactment. ${MONARCHY_CHANGE_NOTE} ${CONSTITUTIONAL_REFORM_COOLDOWN_NOTE}`
          : "No constitutional reform provision will be included in this bill."}
      </p>
    </div>
  );
}
