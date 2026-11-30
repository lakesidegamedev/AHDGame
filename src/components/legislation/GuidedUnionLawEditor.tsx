import { useState } from "react";
import type { UnionLawProvision } from "@/lib/db/types/legislation";

const unionLawActions = {
  bias: "Set union-law bias",
  ban: "Ban unions nationally",
  repeal_ban: "Repeal the union ban",
};

export function unionLawLabel({ bias, banAction }: UnionLawProvision): string {
  if (banAction) return unionLawActions[banAction];
  if (bias === 0) return "Reset union-law bias to neutral";
  return bias > 0 ? `Collective bargaining +${bias}` : `Right-to-work ${bias}`;
}

export function GuidedUnionLawEditor({
  initial,
  onAdd,
}: {
  initial?: UnionLawProvision;
  onAdd: (provision: UnionLawProvision) => void;
}) {
  const [action, setAction] = useState<keyof typeof unionLawActions>(initial?.banAction ?? "bias");
  const [bias, setBias] = useState(initial?.bias ?? 0);

  return (
    <div className="space-y-4">
      <label className="block">
        Union-law action
        <select
          value={action}
          onChange={(event) => setAction(event.target.value as keyof typeof unionLawActions)}
          className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2"
        >
          {Object.entries(unionLawActions).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {action === "bias" && (
        <label className="block">
          Union-law bias
          <input
            type="range"
            min={-50}
            max={50}
            value={bias}
            onChange={(event) => setBias(event.target.valueAsNumber)}
            className="block w-full"
          />
          <span className="text-body-sm text-muted">
            {unionLawLabel({ type: "union_law", bias })}
          </span>
        </label>
      )}
      <button
        type="button"
        className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
        onClick={() =>
          onAdd(
            action === "bias"
              ? { type: "union_law", bias }
              : { type: "union_law", bias: 0, banAction: action }
          )
        }
      >
        Add to draft bill
      </button>
    </div>
  );
}
