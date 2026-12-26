"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { VpActionDef } from "@/lib/constants/vicePresidentActions";
import { apiErrorText } from "@/lib/errors/catalog";
import type { OfficePoolTopUpStatus } from "@/lib/actions/officePoolTopUpRules";
import { OfficePoolTopUpButton } from "@/components/officials/OfficePoolTopUpButton";

interface VpActionPanelProps {
  actions: VpActionDef[];
  actionsRemaining: number;
  resetHint: string;
  /** Pool cap; the top-up button only shows below it. */
  actionCap?: number;
  /** Holder-only state for buying +1 action with main AP. */
  topUp?: OfficePoolTopUpStatus | null;
  canAct: boolean;
  /** True when there is a character-backed president to campaign for. */
  hasPresident: boolean;
  countryCode: string;
  onUpdate: () => void;
}

/**
 * Vice-president self-serve actions (#67). Mirrors the cabinet
 * MinisterialOrderPanel: a per-turn action counter, one card per action, and
 * inline success/error feedback. Each action costs one VP action.
 */
export function VpActionPanel({
  actions,
  actionsRemaining,
  resetHint,
  actionCap = 2,
  topUp = null,
  canAct,
  hasPresident,
  countryCode,
  onUpdate,
}: VpActionPanelProps) {
  const [acting, setActing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    actionId: string;
    type: "success" | "error";
    message: string;
  } | null>(null);

  const canSpend = canAct && actionsRemaining > 0;

  async function handleAct(actionId: string) {
    if (!canSpend || acting) return;
    setActing(actionId);
    setFeedback(null);
    try {
      const response = await fetch(`/api/country/${countryCode}/executive/vice-president/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actionId }),
      });
      const json = (await response.json()) as { error?: string; message?: string };
      if (!response.ok) {
        setFeedback({
          actionId,
          type: "error",
          message: apiErrorText(json, "Failed to take action"),
        });
        return;
      }
      setFeedback({ actionId, type: "success", message: json.message ?? "Action taken." });
      onUpdate();
    } catch {
      setFeedback({ actionId, type: "error", message: "Network error" });
    } finally {
      setActing(null);
    }
  }

  return (
    <div className="rounded-xl border border-card-border bg-card p-6">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-heading font-semibold text-foreground">Vice-presidential actions</h2>
          <p className="mt-0.5 text-body text-muted">
            Use the office to steady the administration and build your own standing.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <span
            className={`text-body font-semibold ${actionsRemaining > 0 ? "text-foreground" : "text-muted"}`}
          >
            {actionsRemaining} {actionsRemaining !== 1 ? "actions" : "action"} remaining
          </span>
          {actionsRemaining < actionCap && (
            <p className="mt-1 text-body-sm text-muted">{resetHint}</p>
          )}
          {canAct && (
            <OfficePoolTopUpButton
              className="mt-2"
              countryCode={countryCode}
              body={{ pool: "vp" }}
              remaining={actionsRemaining}
              cap={actionCap}
              topUp={topUp}
              onUpdate={onUpdate}
            />
          )}
        </div>
      </div>

      {!canAct && (
        <p className="mb-4 rounded-lg border border-card-border bg-card-muted p-3 text-body text-muted">
          Only the sitting vice-president can take these actions.
        </p>
      )}

      <div className="space-y-3">
        {actions.map((action) => {
          const isActingThis = acting === action.id;
          const actionFeedback = feedback?.actionId === action.id ? feedback : null;
          const needsPresident = action.id === "surrogate_address" && !hasPresident;
          const disabled = !canSpend || isActingThis || needsPresident;

          return (
            <div
              key={action.id}
              className="rounded-lg border border-card-border bg-card-elevated p-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <h3 className="text-body-lg font-semibold text-foreground">{action.name}</h3>
                  <p className="mt-1 text-body-sm leading-snug text-muted">{action.description}</p>
                  {needsPresident && (
                    <p className="mt-1 text-body-sm text-warning">
                      No sitting president to campaign for.
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-end">
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    isLoading={isActingThis}
                    onClick={() => handleAct(action.id)}
                  >
                    Take action
                  </Button>
                </div>
              </div>
              {actionFeedback && (
                <p
                  className={`mt-2 text-body-sm ${actionFeedback.type === "success" ? "text-success" : "text-error"}`}
                >
                  {actionFeedback.message}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
