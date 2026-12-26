"use client";

/**
 * Progressive wizard shell over the canonical creator steps.
 *
 * One step is active at a time; completed answers collect in a compact
 * transcript above it and any reached step can be reopened directly. The shell
 * owns progression only: step content, completion flags, and summaries all come
 * from the parent, which keeps rendering the exact same controls and the exact
 * same submit path as the classic form. No values are invented here and
 * nothing is submitted from here.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { ConversationStep, ConversationStepId } from "./conversationSteps";

interface ConversationProgress {
  activeId: ConversationStepId;
  reached: ConversationStepId[];
}

interface ConversationShellProps {
  steps: ConversationStep[];
  renderStep: (id: ConversationStepId) => ReactNode;
  /** Optional alert (for example a submit error) shown above the active step. */
  alert?: ReactNode;
  /** Destination of the outer Back action while on the first step. */
  startHref?: string;
  startLabel?: string;
  /**
   * Parked progression from a previous mount. The page holds these while the
   * shell is unmounted (classic form shown) and hands them back on remount,
   * so toggling flows never forces a re-walk. Unknown ids are ignored.
   */
  initialActiveId?: string;
  initialReached?: string[];
  /** Observed on every navigation so the page can park the latest pointers. */
  onProgressChange?: (progress: ConversationProgress) => void;
}

export function ConversationShell({
  steps,
  renderStep,
  alert,
  startHref = "/dashboard",
  startLabel = "Back to dashboard",
  initialActiveId,
  initialReached,
  onProgressChange,
}: ConversationShellProps) {
  const isStepId = (id: string | undefined): id is ConversationStepId =>
    id !== undefined && steps.some((step) => step.id === id);
  const [activeId, setActiveId] = useState<ConversationStepId | "">(() =>
    isStepId(initialActiveId) ? initialActiveId : (steps[0]?.id ?? "")
  );
  const [reached, setReached] = useState<ConversationStepId[]>(() => {
    const known = new Set(steps.map((s) => s.id));
    const parked = (initialReached ?? []).filter((id): id is ConversationStepId =>
      known.has(id as ConversationStepId)
    );
    const first = steps[0]?.id;
    if (first && !parked.includes(first)) parked.unshift(first);
    const active = isStepId(initialActiveId) ? initialActiveId : first;
    if (active && !parked.includes(active)) parked.push(active);
    return parked;
  });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mountedRef = useRef(false);

  const activeIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === activeId)
  );
  const active = steps[activeIndex] ?? null;
  const next = steps[activeIndex + 1] ?? null;
  const isLast = activeIndex === steps.length - 1;
  const blocker = !active?.complete && !isLast ? active?.blocker : undefined;

  // Move keyboard focus to the new prompt on every step change, so screen
  // reader and keyboard users land on the question, not the top of the page.
  // Skipped on first render: a restored wizard session must not yank focus
  // past the page heading and the flow toggle on load.
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    headingRef.current?.focus();
  }, [activeId]);

  if (!active) return null;

  const goTo = (id: ConversationStepId) => {
    const nextReached = reached.includes(id) ? reached : [...reached, id];
    setActiveId(id);
    setReached(nextReached);
    onProgressChange?.({ activeId: id, reached: nextReached });
  };

  const completedCount = steps.filter((s) => s.complete).length;
  const progressPercent = Math.round(((activeIndex + 1) / steps.length) * 100);
  const answered = steps.filter((s) => s.id !== active.id && s.complete && s.summary);
  const upcoming = steps.filter((s) => !reached.includes(s.id) && s.id !== active.id);

  return (
    <div className="w-full space-y-4">
      {/* Progress bar & step indicators */}
      <div className="rounded-xl border border-card-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body-sm font-semibold text-foreground" aria-live="polite">
            Step {activeIndex + 1} of {steps.length}
          </p>
          <span className="font-mono text-body-sm text-muted">
            {completedCount} / {steps.length} complete
          </span>
        </div>

        <div
          className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-track"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-full bg-primary transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {/* Stepper: direct navigation to any reached step. */}
        <ol aria-label="Creation steps" className="mt-3.5 flex flex-wrap gap-1.5">
          {steps.map((s, i) => {
            const isActive = s.id === active.id;
            const canOpen = reached.includes(s.id);
            const indicator = (
              <span
                aria-hidden
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-body-xs font-bold ${
                  s.complete
                    ? "bg-success/20 text-success"
                    : isActive
                      ? "bg-primary text-primary-foreground"
                      : "bg-card-muted text-muted"
                }`}
              >
                {s.complete && !isActive ? <Check className="h-3 w-3" /> : i + 1}
              </span>
            );

            return (
              <li key={s.id}>
                {canOpen && !isActive ? (
                  <button
                    type="button"
                    onClick={() => goTo(s.id)}
                    aria-label={`Go to ${s.title}`}
                    className={`flex min-h-9 items-center gap-2 rounded-full border pl-1.5 pr-3 text-body-sm transition-colors ${
                      s.complete
                        ? "border-success/35 bg-success/10 text-success hover:border-success/60"
                        : "border-card-border bg-card-muted/50 text-muted hover:border-primary/40 hover:text-foreground"
                    }`}
                  >
                    {indicator}
                    <span className="font-medium">{s.title}</span>
                  </button>
                ) : (
                  <span
                    aria-current={isActive ? "step" : undefined}
                    className={`flex min-h-9 items-center gap-2 rounded-full border pl-1.5 pr-3 text-body-sm ${
                      isActive
                        ? "border-primary bg-primary/15 font-semibold text-foreground"
                        : "border-card-border/50 bg-transparent text-muted/60"
                    }`}
                  >
                    {indicator}
                    <span>{s.title}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      {/* Compact transcript of answered steps, each directly editable. */}
      {answered.length > 0 && (
        <ol aria-label="Your answers so far" className="flex flex-wrap gap-2">
          {answered.map((s) => (
            <li
              key={s.id}
              className="flex max-w-full items-center gap-2 rounded-full border border-card-border bg-card-muted/70 py-1 pl-3 pr-1.5 text-body-sm"
            >
              <span className="truncate text-muted">
                <span className="font-medium text-foreground">{s.title}:</span> {s.summary}
              </span>
              {reached.includes(s.id) && (
                <button
                  type="button"
                  onClick={() => goTo(s.id)}
                  aria-label={`Edit ${s.title}`}
                  className="shrink-0 rounded-full border border-card-border bg-card px-2.5 py-0.5 text-body-sm font-medium text-muted transition-colors hover:border-primary/40 hover:text-foreground"
                >
                  Edit
                </button>
              )}
            </li>
          ))}
        </ol>
      )}

      {/* Active step stage card. Only this step renders inputs. */}
      <section
        aria-labelledby="conversation-step-heading"
        className="overflow-hidden rounded-xl border border-card-border bg-card"
      >
        <div className="border-b border-card-border/70 bg-card-muted/40 px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="conversation-step-heading"
              ref={headingRef}
              tabIndex={-1}
              className="text-heading-lg font-bold tracking-tight text-foreground outline-none"
            >
              {active.title}
            </h2>
            {upcoming.length > 0 && (
              <span className="text-body-sm text-muted">
                Next: <span className="font-medium text-foreground/80">{upcoming[0].title}</span>
              </span>
            )}
          </div>
          <p className="mt-1 text-body text-muted">{active.prompt}</p>
        </div>

        <div className="p-5 sm:p-6">
          {alert && <div className="mb-4">{alert}</div>}
          {renderStep(active.id)}
        </div>

        {/* Navigation footer. Continue stays shut until the parent marks the step
            complete under the existing validation rules. */}
        <div className="border-t border-card-border/70 bg-card-muted/30 px-5 py-4 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            {activeIndex === 0 ? (
              <a
                href={startHref}
                className="inline-flex min-h-[2.75rem] items-center gap-2 rounded-xl border border-card-border bg-card px-4 text-body-sm font-medium text-muted transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
                {startLabel}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => goTo(steps[activeIndex - 1].id)}
                className="inline-flex min-h-[2.75rem] items-center gap-2 rounded-xl border border-card-border bg-card px-4 text-body-sm font-medium text-muted transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
                Back
              </button>
            )}
            {!isLast && next && (
              <button
                type="button"
                onClick={() => goTo(next.id)}
                disabled={!active.complete}
                aria-describedby={blocker ? "conversation-step-blocker" : undefined}
                className="inline-flex min-h-[2.75rem] items-center gap-2 rounded-xl bg-primary px-6 text-body-sm font-semibold text-primary-foreground transition-all hover:bg-primary-dark disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted"
              >
                <span>{next.id === "review" ? "Review your choices" : "Continue"}</span>
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
          {blocker && (
            <p id="conversation-step-blocker" className="mt-2.5 text-right text-body-sm text-muted">
              {blocker}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
