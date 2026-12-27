"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { JusticeActionDef } from "@/lib/constants/justiceActions";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { apiErrorText } from "@/lib/errors/catalog";
import type { OfficePoolTopUpStatus } from "@/lib/actions/officePoolTopUpRules";
import { OfficePoolTopUpButton } from "@/components/officials/OfficePoolTopUpButton";
import type {
  ChallengesResponse,
  SerializedConstitutionalChallenge,
} from "../../components/ConstitutionalChallengesPanel";

interface JusticeActionPanelProps {
  actions: JusticeActionDef[];
  actionsRemaining: number;
  resetHint: string;
  /** Pool cap; the top-up button only shows below it. */
  actionCap?: number;
  /** Holder-only state for buying +1 action with main AP. */
  topUp?: OfficePoolTopUpStatus | null;
  canAct: boolean;
  seatNumber: number | null;
  countryCode: string;
  onUpdate: () => void;
}

/**
 * Justice self-serve actions: a banked action counter, one card per action,
 * inline success/error feedback. Mirrors VpActionPanel.
 */
export function JusticeActionPanel({
  actions,
  actionsRemaining,
  resetHint,
  actionCap = 2,
  topUp = null,
  canAct,
  seatNumber,
  countryCode,
  onUpdate,
}: JusticeActionPanelProps) {
  const [acting, setActing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    actionId: string;
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [pendingChallenges, setPendingChallenges] = useState<SerializedConstitutionalChallenge[]>(
    []
  );
  const [votingChallengeId, setVotingChallengeId] = useState<string | null>(null);
  const [challengeFeedback, setChallengeFeedback] = useState<{
    id: string;
    type: "success" | "error";
    message: string;
  } | null>(null);

  const [challengeRevision, setChallengeRevision] = useState(0);
  const [challengeLoadError, setChallengeLoadError] = useState<string | null>(null);

  const isUS = countryHasFeature("supremeCourtDocket", countryCode.toUpperCase());
  const canSpend = canAct && seatNumber != null && actionsRemaining > 0;

  useEffect(() => {
    if (!canAct || !isUS) return;
    const controller = new AbortController();
    fetch(`/api/country/${countryCode}/supreme-court/challenges`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("failed"))))
      .then((json: ChallengesResponse) => {
        if (controller.signal.aborted) return;
        setChallengeLoadError(null);
        setPendingChallenges(json.challenges.filter((c) => c.status === "pending"));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setChallengeLoadError(
          err instanceof Error && err.message !== "failed"
            ? "Network error while loading pending challenges."
            : "Could not load pending challenges."
        );
      });
    return () => controller.abort();
  }, [canAct, countryCode, isUS, challengeRevision]);

  async function handleChallengeVote(challengeId: string, vote: "uphold" | "strike_down") {
    if (!canAct || votingChallengeId) return;
    setVotingChallengeId(challengeId);
    setChallengeFeedback(null);
    try {
      const response = await fetch(
        `/api/country/${countryCode}/supreme-court/challenges/${challengeId}/vote`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vote }),
        }
      );
      const json = (await response.json()) as { error?: string; message?: string };
      if (!response.ok) {
        setChallengeFeedback({
          id: challengeId,
          type: "error",
          message: apiErrorText(json, "Failed to record vote"),
        });
        return;
      }
      setChallengeFeedback({
        id: challengeId,
        type: "success",
        message: json.message ?? "Vote recorded.",
      });
      setChallengeRevision((v) => v + 1);
      onUpdate();
    } catch {
      setChallengeFeedback({ id: challengeId, type: "error", message: "Network error" });
    } finally {
      setVotingChallengeId(null);
    }
  }

  async function handleAct(actionId: string) {
    if (!canSpend || acting) return;
    setActing(actionId);
    setFeedback(null);
    try {
      const response = await fetch(`/api/country/${countryCode}/scotus/justice/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seatNumber, actionId }),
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
          <h2 className="text-heading font-semibold text-foreground">Judicial actions</h2>
          <p className="mt-0.5 text-body text-muted">
            Use the office between Docket cases to build your own standing.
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
          {canAct && seatNumber != null && (
            <OfficePoolTopUpButton
              className="mt-2"
              countryCode={countryCode}
              body={{ pool: "justice", seatNumber }}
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
          Only the sitting Justice for a seat can take these actions.
        </p>
      )}

      <div className="space-y-3">
        {actions.map((action) => {
          const isActingThis = acting === action.id;
          const actionFeedback = feedback?.actionId === action.id ? feedback : null;
          const disabled = !canSpend || isActingThis;

          return (
            <div
              key={action.id}
              className="rounded-lg border border-card-border bg-card-elevated p-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <h3 className="text-body-lg font-semibold text-foreground">{action.name}</h3>
                  <p className="mt-1 text-body-sm leading-snug text-muted">{action.description}</p>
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

      {canAct && isUS && challengeLoadError && (
        <p className="mt-4 text-body-sm text-error" role="alert">
          {challengeLoadError}
        </p>
      )}

      {canAct && isUS && pendingChallenges.length > 0 && (
        <div className="mt-6 border-t border-card-border pt-5">
          <h3 className="text-body-lg font-semibold text-foreground">
            Pending constitutional challenges
          </h3>
          <p className="mt-0.5 text-body-sm text-muted">
            Cast your vote to uphold or strike down challenged measures.
          </p>
          <div className="mt-3 space-y-3">
            {pendingChallenges.map((challenge) => {
              const myVote =
                seatNumber != null ? (challenge.votes[String(seatNumber)]?.vote ?? null) : null;
              const isVotingThis = votingChallengeId === challenge.id;
              const voteMsg = challengeFeedback?.id === challenge.id ? challengeFeedback : null;
              return (
                <div
                  key={challenge.id}
                  className="rounded-lg border border-card-border bg-card-elevated p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <p className="text-body font-semibold text-foreground">
                        {challenge.targetTitle}
                      </p>
                      <p className="mt-0.5 text-body-sm text-muted">{challenge.targetSummary}</p>
                      {myVote && (
                        <p className="mt-1 text-body-sm text-muted">
                          Current vote: {myVote === "uphold" ? "Uphold" : "Strike down"}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        variant={myVote === "uphold" ? "primary" : "secondary"}
                        disabled={isVotingThis}
                        isLoading={isVotingThis}
                        onClick={() => handleChallengeVote(challenge.id, "uphold")}
                      >
                        Uphold
                      </Button>
                      <Button
                        variant={myVote === "strike_down" ? "primary" : "secondary"}
                        disabled={isVotingThis}
                        isLoading={isVotingThis}
                        onClick={() => handleChallengeVote(challenge.id, "strike_down")}
                      >
                        Strike down
                      </Button>
                    </div>
                  </div>
                  {voteMsg && (
                    <p
                      className={`mt-2 text-body-sm ${voteMsg.type === "success" ? "text-success" : "text-error"}`}
                    >
                      {voteMsg.message}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
