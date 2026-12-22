"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useState } from "react";
import { MapPin } from "lucide-react";
import { trackAction } from "@/lib/observability/actionBreadcrumb";
import { useRouter } from "next/navigation";
import { StatePickerModal } from "./StatePickerModal";
import { apiErrorText } from "@/lib/errors/catalog";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { formatCount } from "@/lib/ui/numbers";

interface StateOption {
  id: string;
  name: string;
  actionCost: number;
}

interface PrimaryCampaignControlsProps {
  electionId: string;
  currentCampaignState: string | null;
  currentTicks: number;
  tickCap: number;
  homeState: string | null;
  surgeUsed: boolean;
  playerActions: number;
  playerFunds: number;
  surgeCostFunds: number;
  surgeCostActions: number;
  surgeBoost: number;
  states: StateOption[];
  /**
   * Called after an action lands, for a host that keeps this panel's data in
   * client state. `router.refresh()` alone only re-runs the server render, so a
   * screen that fetched its campaign state itself would keep showing the state
   * from before the action.
   */
  onChanged?: () => void;
  /**
   * A state the reader is looking at (the map's state panel). Adds a one-click
   * camp there and keeps the home-state surge to the home state's own panel.
   */
  focusState?: { id: string; name: string };
}

export function PrimaryCampaignControls({
  electionId,
  currentCampaignState,
  currentTicks,
  tickCap,
  homeState,
  surgeUsed,
  playerActions,
  playerFunds,
  surgeCostFunds,
  surgeCostActions,
  surgeBoost,
  states,
  onChanged,
  focusState,
}: PrimaryCampaignControlsProps) {
  const router = useRouter();
  const { confirm: showConfirm, dialog: confirmDialogNode } = useConfirmDialog();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const selectState = async (stateId: string) => {
    setBusy("camp");
    setMessage("");
    try {
      trackAction("election.primary-campaign", { electionId, stateId });
      const res = await fetch(`/api/elections/${electionId}/primary-campaign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateId }),
      });
      const data = await res.json();
      if (res.ok) {
        setMessage(`✓ ${data.message}`);
        setPickerOpen(false);
        router.refresh();
        onChanged?.();
      } else {
        setMessage(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setMessage("✗ Network error");
    } finally {
      setBusy(null);
    }
  };

  const triggerSurge = async () => {
    const confirmed = await showConfirm({
      title: "Surge home state",
      message: `Surge your home state (${displayCanadianRegionCode(homeState)})? Cost: $${formatCount(surgeCostFunds)} in your campaign funds + ${surgeCostActions} personal actions. Adds +${surgeBoost}% to your own vote there for the rest of this primary. One-time per cycle.`,
      confirmLabel: "Surge",
    });
    if (!confirmed) return;
    setBusy("surge");
    setMessage("");
    try {
      trackAction("election.home-state-surge", { electionId });
      const res = await fetch(`/api/elections/${electionId}/home-state-surge`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setMessage(`✓ ${data.message}`);
        router.refresh();
        onChanged?.();
      } else {
        setMessage(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setMessage("✗ Network error");
    } finally {
      setBusy(null);
    }
  };

  const tickBar = Array.from({ length: tickCap }, (_, i) => i < currentTicks);
  const focusCost = focusState ? states.find((s) => s.id === focusState.id)?.actionCost : undefined;
  const campedHere = focusState != null && focusState.id === currentCampaignState;
  const showSurge = Boolean(homeState) && (!focusState || focusState.id === homeState);
  const canSurge = !surgeUsed && playerFunds >= surgeCostFunds && playerActions >= surgeCostActions;

  return (
    <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 sm:p-5 space-y-3">
      {confirmDialogNode}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">Your primary campaign</h3>
          <p className="text-body-sm text-muted mt-0.5">
            Camp in a state to boost your projection there. Ticks accrue each turn while camped (cap
            +{tickCap}). Ticks reset on state change.
          </p>
        </div>
      </div>

      {/* Campaign-in-state badge + action */}
      <div className="flex items-center flex-wrap gap-3">
        <div className="flex-1 min-w-[200px]">
          <div className="text-body-sm font-medium text-muted">Campaigning in</div>
          {currentCampaignState ? (
            <div className="flex items-center gap-2 mt-1">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/15 px-2.5 py-1 text-body font-semibold text-warning">
                <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {currentCampaignState}
              </span>
              <div
                className="flex items-center gap-0.5"
                title={`Ticks: ${currentTicks}/${tickCap}`}
              >
                {tickBar.map((filled, i) => (
                  <span
                    key={i}
                    className={`h-2 w-3 rounded-sm ${filled ? "bg-warning" : "bg-card-border"}`}
                  />
                ))}
              </div>
              <span className="text-body-sm text-muted">
                {currentTicks}/{tickCap} ticks
              </span>
            </div>
          ) : (
            <div className="text-body text-muted mt-1">No state selected</div>
          )}
        </div>
        {focusState && focusCost !== undefined && !campedHere ? (
          <button
            type="button"
            disabled={busy !== null || playerActions < focusCost}
            onClick={() => void selectState(focusState.id)}
            title={playerActions < focusCost ? `Needs ${focusCost} personal actions` : undefined}
            className="rounded-lg border border-warning/40 bg-warning/15 px-3 py-1.5 text-body-sm font-medium text-warning hover:bg-warning/25 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Camp in {focusState.name} ({focusCost} personal {focusCost === 1 ? "action" : "actions"}
            )
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="rounded-lg border border-warning/40 bg-warning/15 px-3 py-1.5 text-body-sm font-medium text-warning hover:bg-warning/25 transition-colors"
        >
          {focusState && !campedHere
            ? "Another state"
            : currentCampaignState
              ? "Change state"
              : "Pick state"}
        </button>
      </div>

      {/* Surge action */}
      {showSurge && (
        <div className="flex items-center flex-wrap gap-3 border-t border-card-border pt-3">
          <div className="flex-1 min-w-[200px]">
            <div className="text-body-sm font-medium text-muted">Home-state surge</div>
            <div className="text-body text-foreground mt-1">
              {surgeUsed ? (
                <span className="text-muted">Used this cycle ✓</span>
              ) : (
                <>
                  Add +{surgeBoost}% to your vote in{" "}
                  <span className="font-semibold">{displayCanadianRegionCode(homeState)}</span> for
                  ${formatCount(surgeCostFunds)} in your campaign funds + {surgeCostActions}{" "}
                  personal actions
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={!canSurge || busy !== null}
            onClick={triggerSurge}
            className="rounded-lg border border-success/40 bg-success/10 px-3 py-1.5 text-body-sm font-medium text-success hover:bg-success/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            title={
              surgeUsed
                ? "Already used this primary cycle"
                : !canSurge
                  ? "Not enough of your campaign funds or personal actions"
                  : `Surge ${displayCanadianRegionCode(homeState)}`
            }
          >
            {busy === "surge" ? "…" : "Surge home state"}
          </button>
        </div>
      )}

      {message && (
        <div
          className={`rounded-md px-2.5 py-1.5 text-body-sm ${
            message.startsWith("✓") ? "bg-success/10 text-success" : "bg-error/10 text-error"
          }`}
        >
          {message}
        </div>
      )}

      {pickerOpen && (
        <StatePickerModal
          title="Pick a state to campaign in"
          states={states}
          currentStateId={currentCampaignState}
          playerActions={playerActions}
          busy={busy !== null}
          onPick={selectState}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}
