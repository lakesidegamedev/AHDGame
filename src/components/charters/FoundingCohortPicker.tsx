"use client";

import { useMemo, useState } from "react";
import { Label } from "@/components/ui/Label";
import { Slider } from "@/components/ui/Slider";
import { adjacentStates } from "@/lib/constants/stateAdjacency";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { FoundingCohortPick } from "@/lib/db/types/partyCharter";
import { sortByRegionLabel } from "@/lib/regionOptions";

/**
 * F4 founding-cohort picker: chair distributes 2 player-controlled NPPs
 * across states adjacent to their home state. The 3rd NPP is implicit and
 * spawns in the chair's home state.
 *
 * Pickers default to the chair's home state. Picking the same state in
 * both slots is allowed (concentrates 2 NPPs). Per-NPP positions default to
 * the charter platform mapped to the party grid and can be tuned via
 * sliders (-5..+5, step 0.5).
 */

/** Charter axis [-60, +60] → party-grid position [-5, +5]. Mirrors `ratifyCharter.axisToPartyPosition`. */
function axisToPartyPosition(axis: number): number {
  return Math.max(-5, Math.min(5, axis / 12));
}

export interface FoundingCohortPickerProps {
  countryId: CountryId;
  /** Chair's home state. Always the first option in each picker; the 3rd implicit NPP spawns here. */
  chairHomeState: string;
  /** Display-name map for the country's states/regions. Caller passes the full set. */
  stateNames: Readonly<Record<string, string>>;
  /** Charter platform's current economic axis — used to (re)default per-NPP position sliders. */
  platformEconomic: number;
  /** Charter platform's current social axis — used to (re)default per-NPP position sliders. */
  platformSocial: number;
  /** Current cohort value (lifted to parent for submission). Defaults built by `defaultCohort` helper. */
  value: [FoundingCohortPick, FoundingCohortPick];
  onChange: (next: [FoundingCohortPick, FoundingCohortPick]) => void;
}

/**
 * Build the default cohort from the chair's home state and the current
 * charter platform. Both picks point at the home state with platform-
 * derived positions — matches legacy 3-in-home-state behavior when the
 * player doesn't touch the picker.
 */
export function defaultCohort(
  chairHomeState: string,
  platformEconomic: number,
  platformSocial: number
): [FoundingCohortPick, FoundingCohortPick] {
  const econ = axisToPartyPosition(platformEconomic);
  const soc = axisToPartyPosition(platformSocial);
  const pick: FoundingCohortPick = {
    stateId: chairHomeState,
    economicPosition: econ,
    socialPosition: soc,
  };
  return [pick, { ...pick }];
}

export function FoundingCohortPicker({
  countryId,
  chairHomeState,
  stateNames,
  platformEconomic,
  platformSocial,
  value,
  onChange,
}: FoundingCohortPickerProps) {
  // Per-slot "edit mode" — collapsed by default to keep the form compact.
  const [openSlots, setOpenSlots] = useState<{ 0: boolean; 1: boolean }>({ 0: false, 1: false });

  const dropdownOptions = useMemo(() => {
    const ids = [chairHomeState, ...adjacentStates(countryId, chairHomeState)];
    return sortByRegionLabel(
      ids.map((id) => ({ id, name: stateNames[id] ?? id })),
      (opt) => opt.name
    );
  }, [countryId, chairHomeState, stateNames]);

  const isSingleRegion = dropdownOptions.length <= 1;

  const updateSlot = (slot: 0 | 1, patch: Partial<FoundingCohortPick>) => {
    const next: [FoundingCohortPick, FoundingCohortPick] = [{ ...value[0] }, { ...value[1] }];
    next[slot] = { ...next[slot], ...patch };
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <p className="text-body-sm text-muted">
        {isSingleRegion
          ? `Your party starts with 3 founding NPPs. Because your country has one region, all three spawn in ${stateNames[chairHomeState] ?? chairHomeState}.`
          : "Your party starts with 3 founding NPPs. The first always spawns in your home state with the charter platform's positions. Place the other two anywhere your home state borders - picking the same state twice concentrates both there."}
      </p>

      <div className="rounded-md border border-card-border bg-card/40 p-3 text-body-sm">
        <span className="font-semibold">Fixed:</span>{" "}
        <span>NPP 1 - {stateNames[chairHomeState] ?? chairHomeState}</span>
        <span className="ml-2 text-muted">(your home, platform positions)</span>
      </div>

      {([0, 1] as const).map((slot) => {
        const pick = value[slot];
        const isOpen = openSlots[slot];
        const npcNumber = slot + 2; // "NPP 2" / "NPP 3"

        return (
          <div key={slot} className="rounded-md border border-card-border bg-card/40 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <Label htmlFor={`cohort-state-${slot}`} className="text-body-sm w-16 shrink-0">
                NPP {npcNumber}
              </Label>
              {isSingleRegion ? (
                <div className="flex-1 rounded-md border border-card-border bg-background/60 px-2 py-1 text-body text-muted">
                  {stateNames[chairHomeState] ?? chairHomeState} (only region)
                </div>
              ) : (
                <select
                  id={`cohort-state-${slot}`}
                  value={pick.stateId}
                  onChange={(e) => updateSlot(slot, { stateId: e.target.value })}
                  className="flex-1 rounded-md border border-card-border bg-background px-2 py-1 text-body"
                >
                  {dropdownOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name}
                      {opt.id === chairHomeState ? " (home)" : ""}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setOpenSlots((p) => ({ ...p, [slot]: !p[slot] }))}
                className="text-body-sm text-muted underline hover:text-foreground"
                aria-expanded={isOpen}
              >
                {isOpen ? "Hide positions" : "Edit positions"}
              </button>
            </div>

            {isOpen && (
              <div className="space-y-2 pl-16">
                <div>
                  <Label htmlFor={`cohort-econ-${slot}`} className="text-body-sm">
                    Economic: {pick.economicPosition.toFixed(1)}
                  </Label>
                  <Slider
                    id={`cohort-econ-${slot}`}
                    min={-5}
                    max={5}
                    step={0.1}
                    value={pick.economicPosition}
                    onChange={(e) =>
                      updateSlot(slot, { economicPosition: parseFloat(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <Label htmlFor={`cohort-soc-${slot}`} className="text-body-sm">
                    Social: {pick.socialPosition.toFixed(1)}
                  </Label>
                  <Slider
                    id={`cohort-soc-${slot}`}
                    min={-5}
                    max={5}
                    step={0.1}
                    value={pick.socialPosition}
                    onChange={(e) =>
                      updateSlot(slot, { socialPosition: parseFloat(e.target.value) })
                    }
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    updateSlot(slot, {
                      economicPosition: axisToPartyPosition(platformEconomic),
                      socialPosition: axisToPartyPosition(platformSocial),
                    })
                  }
                  className="text-body-sm text-muted underline hover:text-foreground"
                >
                  Reset to platform
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
