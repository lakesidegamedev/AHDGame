"use client";

import {
  SUSPENSIVE_VETO_TURNS_MAX,
  SUSPENSIVE_VETO_TURNS_MIN,
  UPPER_CHAMBER_CLASS_COUNTS,
  UPPER_CHAMBER_CLASS_GROUPINGS,
  UPPER_CHAMBER_CLASS_GROUPING_LABELS,
  UPPER_CHAMBER_CLASS_INTERVAL_MAX_TURNS,
  UPPER_CHAMBER_CLASS_INTERVAL_MIN_TURNS,
  UPPER_CHAMBER_CLASS_INTERVAL_STEP_TURNS,
  UPPER_CHAMBER_DEADLOCK_MODES,
  UPPER_CHAMBER_DEADLOCK_MODE_LABELS,
  UPPER_CHAMBER_ELECTORAL_SYSTEMS,
  UPPER_CHAMBER_ELECTORAL_SYSTEM_LABELS,
  UPPER_CHAMBER_SEAT_ALLOCATIONS,
  UPPER_CHAMBER_SEAT_ALLOCATION_LABELS,
  UPPER_CHAMBER_TERM_YEARS_MAX,
  UPPER_CHAMBER_TERM_YEARS_MIN,
  describeUpperChamberReform,
  type UpperChamberReformConfig,
} from "@/lib/constitution/upperChamberAmendment";

interface Props {
  include: boolean;
  onIncludeChange: (include: boolean) => void;
  config: UpperChamberReformConfig;
  onChange: (next: UpperChamberReformConfig) => void;
}

/**
 * Drafting controls for an `upper_chamber_reform` constitutional amendment:
 * activates an elected upper chamber and sets how it is elected and how it
 * resolves deadlocks with the lower house.
 */
export default function UpperChamberReformEditor({
  include,
  onIncludeChange,
  config,
  onChange,
}: Props) {
  const update = <K extends keyof UpperChamberReformConfig>(
    key: K,
    value: UpperChamberReformConfig[K]
  ) => onChange({ ...config, [key]: value });

  return (
    <div className="rounded-lg border border-card-border bg-background/60 p-3 space-y-3">
      <label className="flex items-start gap-2 text-body-sm">
        <input
          type="checkbox"
          checked={include}
          onChange={(e) => onIncludeChange(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <span className="font-medium text-foreground">
            Reform the upper chamber (constitutional amendment)
          </span>
          <span className="block text-muted">
            Turn the appointed Senate into an elected chamber. Needs two-thirds in each chamber and
            ratification by the regions.
          </span>
        </span>
      </label>

      {include && (
        <div className="space-y-3 border-t border-card-border pt-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-body-sm">
              <span className="text-muted">Senate electoral system</span>
              <select
                value={config.electoralSystem}
                onChange={(e) =>
                  update(
                    "electoralSystem",
                    e.target.value as UpperChamberReformConfig["electoralSystem"]
                  )
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-body"
              >
                {UPPER_CHAMBER_ELECTORAL_SYSTEMS.map((value) => (
                  <option key={value} value={value}>
                    {UPPER_CHAMBER_ELECTORAL_SYSTEM_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-body-sm">
              <span className="text-muted">Seat allocation</span>
              <select
                value={config.seatAllocation}
                onChange={(e) =>
                  update(
                    "seatAllocation",
                    e.target.value as UpperChamberReformConfig["seatAllocation"]
                  )
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-body"
              >
                {UPPER_CHAMBER_SEAT_ALLOCATIONS.map((value) => (
                  <option key={value} value={value}>
                    {UPPER_CHAMBER_SEAT_ALLOCATION_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-body-sm">
              <span className="text-muted">Term length: {config.termYears} years</span>
              <input
                type="range"
                min={UPPER_CHAMBER_TERM_YEARS_MIN}
                max={UPPER_CHAMBER_TERM_YEARS_MAX}
                step={1}
                value={config.termYears}
                onChange={(e) => update("termYears", Number(e.target.value))}
                className="mt-2 w-full"
              />
            </label>

            <label className="block text-body-sm">
              <span className="text-muted">Classes</span>
              <select
                value={config.classCount}
                onChange={(e) =>
                  update(
                    "classCount",
                    Number(e.target.value) as UpperChamberReformConfig["classCount"]
                  )
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-body"
              >
                {UPPER_CHAMBER_CLASS_COUNTS.map((value) => (
                  <option key={value} value={value}>
                    {value} {value === 1 ? "class" : "classes"}
                  </option>
                ))}
              </select>
            </label>

            {config.classCount > 1 && (
              <>
                <label className="block text-body-sm">
                  <span className="text-muted">Class grouping</span>
                  <select
                    value={config.classGrouping}
                    onChange={(e) =>
                      update(
                        "classGrouping",
                        e.target.value as UpperChamberReformConfig["classGrouping"]
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-body"
                  >
                    {UPPER_CHAMBER_CLASS_GROUPINGS.map((value) => (
                      <option key={value} value={value}>
                        {UPPER_CHAMBER_CLASS_GROUPING_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-body-sm">
                  <span className="text-muted">
                    Class election interval: every {config.classElectionIntervalTurns} turns
                  </span>
                  <input
                    type="range"
                    min={UPPER_CHAMBER_CLASS_INTERVAL_MIN_TURNS}
                    max={UPPER_CHAMBER_CLASS_INTERVAL_MAX_TURNS}
                    step={UPPER_CHAMBER_CLASS_INTERVAL_STEP_TURNS}
                    value={config.classElectionIntervalTurns}
                    onChange={(e) => update("classElectionIntervalTurns", Number(e.target.value))}
                    className="mt-2 w-full"
                  />
                </label>
              </>
            )}

            <label className="block text-body-sm">
              <span className="text-muted">Deadlock rule</span>
              <select
                value={config.deadlockMode}
                onChange={(e) =>
                  update("deadlockMode", e.target.value as UpperChamberReformConfig["deadlockMode"])
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-background px-2 py-1.5 text-body"
              >
                {UPPER_CHAMBER_DEADLOCK_MODES.map((value) => (
                  <option key={value} value={value}>
                    {UPPER_CHAMBER_DEADLOCK_MODE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>

            {config.deadlockMode === "suspensive_veto" && (
              <label className="block text-body-sm">
                <span className="text-muted">
                  Suspensive veto: lower house may repass after {config.suspensiveVetoTurns} turns
                </span>
                <input
                  type="range"
                  min={SUSPENSIVE_VETO_TURNS_MIN}
                  max={SUSPENSIVE_VETO_TURNS_MAX}
                  step={4}
                  value={config.suspensiveVetoTurns}
                  onChange={(e) => update("suspensiveVetoTurns", Number(e.target.value))}
                  className="mt-2 w-full"
                />
              </label>
            )}
          </div>

          <p className="text-body-sm text-muted">{describeUpperChamberReform(config)}</p>
        </div>
      )}
    </div>
  );
}
