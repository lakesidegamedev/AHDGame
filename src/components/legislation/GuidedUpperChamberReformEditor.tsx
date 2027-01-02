"use client";

import { useState } from "react";
import UpperChamberReformEditor from "@/components/bills/UpperChamberReformEditor";
import type { UpperChamberReformProvision } from "@/lib/db/types/legislation";
import {
  DEFAULT_UPPER_CHAMBER_REFORM_CONFIG,
  describeUpperChamberReform,
  type UpperChamberReformConfig,
} from "@/lib/constitution/upperChamberAmendment";

export function upperChamberReformLabel({ config }: UpperChamberReformProvision): string {
  return `Reform the upper chamber: ${describeUpperChamberReform(config)}`;
}

export function GuidedUpperChamberReformEditor({
  initial,
  onAdd,
}: {
  initial?: UpperChamberReformProvision;
  onAdd: (provision: UpperChamberReformProvision) => void;
}) {
  const [config, setConfig] = useState<UpperChamberReformConfig>(
    initial?.config ?? DEFAULT_UPPER_CHAMBER_REFORM_CONFIG
  );

  return (
    <div className="space-y-4">
      <UpperChamberReformEditor
        include
        onIncludeChange={() => {}}
        config={config}
        onChange={setConfig}
      />
      <p className="text-body-sm text-muted">
        Requires a two-thirds vote in each chamber, then ratification by the regions. The elected
        Senate takes its seats at the next upper-chamber election.
      </p>
      <button
        type="button"
        className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
        onClick={() => onAdd({ type: "upper_chamber_reform", config })}
      >
        Include upper-chamber reform
      </button>
    </div>
  );
}
