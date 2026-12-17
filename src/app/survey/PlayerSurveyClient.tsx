"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Survey, SurveyQuestion } from "posthog-js";
import { Button } from "@/components/ui/Button";
import {
  capturePlayerSurveyShown,
  dismissPlayerSurvey,
  submitPlayerSurvey,
  usePlayerSurvey,
} from "@/lib/analytics/playerSurvey";
import {
  isQuestionAnswered,
  questionAnswerKey,
  ratingScaleValues,
  type PlayerSurveyAnswer,
  type PlayerSurveyAnswers,
} from "@/lib/analytics/playerSurveyModel";

function createSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function SurveyNotice({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-xl border border-card-border bg-card p-6 shadow-md">
      <h1 className="text-heading font-bold tracking-tight text-foreground">Player survey</h1>
      <div className="mt-2 text-body text-muted">{children}</div>
    </section>
  );
}

function SurveyThankYou() {
  return (
    <section className="rounded-xl border border-card-border bg-card p-6 shadow-md">
      <h1 className="text-heading font-bold tracking-tight text-foreground">
        Thank you for your feedback!
      </h1>
      <p className="mt-2 text-body text-muted">Your answers were sent.</p>
      <Link
        href="/profile"
        className="mt-4 inline-flex text-body font-medium text-primary hover:underline"
      >
        Back to the game
      </Link>
    </section>
  );
}

function QuestionInput({
  question,
  answerKey,
  answer,
  onChange,
}: {
  question: SurveyQuestion;
  answerKey: string;
  answer: PlayerSurveyAnswer | undefined;
  onChange: (next: PlayerSurveyAnswer | undefined) => void;
}) {
  switch (question.type) {
    case "open":
      return (
        <textarea
          value={typeof answer === "string" ? answer : ""}
          onChange={(event) => onChange(event.target.value)}
          rows={5}
          className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground focus:border-primary focus:outline-none"
        />
      );
    case "single_choice":
      return (
        <div role="radiogroup" className="space-y-2">
          {question.choices.map((choice) => (
            <label
              key={choice}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground transition-colors hover:border-muted/50"
            >
              <input
                type="radio"
                name={answerKey}
                value={choice}
                checked={answer === choice}
                onChange={() => onChange(choice)}
                className="mt-1 h-4 w-4 accent-primary"
              />
              <span>{choice}</span>
            </label>
          ))}
        </div>
      );
    case "multiple_choice": {
      const selected = Array.isArray(answer) ? answer : [];
      return (
        <div role="group" className="space-y-2">
          {question.choices.map((choice) => {
            const checked = selected.includes(choice);
            return (
              <label
                key={choice}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground transition-colors hover:border-muted/50"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    const next = checked
                      ? question.choices.filter(
                          (item) => item !== choice && selected.includes(item)
                        )
                      : question.choices.filter(
                          (item) => item === choice || selected.includes(item)
                        );
                    onChange(next.length > 0 ? next : undefined);
                  }}
                  className="mt-1 h-4 w-4 accent-primary"
                />
                <span>{choice}</span>
              </label>
            );
          })}
        </div>
      );
    }
    case "rating": {
      const values = ratingScaleValues(question);
      return (
        <div>
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }}
          >
            {values.map((value) => {
              const active = answer === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-label={`Rate ${value}`}
                  aria-pressed={active}
                  onClick={() => onChange(value)}
                  className={`h-10 min-w-0 rounded-lg border text-body-sm font-medium transition-colors sm:text-body ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-card-border bg-background text-foreground hover:border-muted/50"
                  }`}
                >
                  {value}
                </button>
              );
            })}
          </div>
          {(question.lowerBoundLabel || question.upperBoundLabel) && (
            <div className="mt-2 flex justify-between gap-3 text-body-sm text-muted">
              <span>{question.lowerBoundLabel}</span>
              <span className="text-right">{question.upperBoundLabel}</span>
            </div>
          )}
        </div>
      );
    }
    case "link":
      return question.link ? (
        <a
          href={question.link}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onChange("link clicked")}
          className="text-body font-medium text-primary hover:underline"
        >
          Open link
        </a>
      ) : null;
    default:
      return <p className="text-body-sm text-muted">This question type is not supported here.</p>;
  }
}

export function PlayerSurveyWizard({
  survey,
  onSubmitted,
}: {
  survey: Survey;
  onSubmitted: () => void;
}) {
  const total = survey.questions.length;
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<PlayerSurveyAnswers>({});
  const [submissionId] = useState(createSubmissionId);
  const shownRef = useRef(false);
  const finishedRef = useRef(false);
  const dismissedRef = useRef(false);
  const answersRef = useRef(answers);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  const finishDismissal = useCallback(() => {
    if (finishedRef.current || dismissedRef.current) return;
    dismissedRef.current = true;
    void dismissPlayerSurvey(survey, answersRef.current, submissionId);
  }, [survey, submissionId]);

  const finishSurvey = (finalAnswers: PlayerSurveyAnswers) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    dismissedRef.current = true;
    onSubmitted();
    void submitPlayerSurvey(survey, finalAnswers, submissionId);
  };

  useEffect(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    void capturePlayerSurveyShown(survey);
  }, [survey]);

  useEffect(() => {
    const onPageHide = () => finishDismissal();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      if (window.location.pathname !== "/survey") finishDismissal();
    };
  }, [finishDismissal]);

  const question = survey.questions[index];
  if (!question) return null;
  const isLast = index >= total - 1;
  const answerKey = questionAnswerKey(question, index);
  const currentAnswer = answers[answerKey];
  const answered = isQuestionAnswered(question, currentAnswer);
  const canProceed = question.optional === true || answered;

  const setAnswer = (next: PlayerSurveyAnswer | undefined) => {
    setAnswers((previous) => {
      const updated = { ...previous };
      if (next === undefined) delete updated[answerKey];
      else updated[answerKey] = next;
      return updated;
    });
  };

  const handleSkip = () => {
    const updated = { ...answers };
    delete updated[answerKey];
    setAnswers(updated);
    if (isLast) finishSurvey(updated);
    else setIndex(index + 1);
  };

  const handleNext = () => {
    if (!canProceed) return;
    if (isLast) finishSurvey(answers);
    else setIndex(index + 1);
  };

  return (
    <section className="rounded-xl border border-card-border bg-card p-5 shadow-md sm:p-7">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-body-sm font-medium text-muted">
            Question {index + 1} of {total}
          </p>
          <div className="mt-2 h-1.5 w-32 overflow-hidden rounded-full bg-card-border sm:w-48">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${((index + 1) / total) * 100}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={finishDismissal}
          className="text-body-sm text-muted underline transition-colors hover:text-foreground"
        >
          Dismiss survey
        </button>
      </div>

      <header className="mt-4">
        <h1 className="text-heading font-bold tracking-tight text-foreground">{survey.name}</h1>
        {survey.description ? (
          <p className="mt-1 text-body text-muted">{survey.description}</p>
        ) : null}
      </header>

      <div className="mt-5">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-body-lg font-semibold text-foreground">{question.question}</h2>
          {question.optional ? (
            <span className="shrink-0 rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
              Optional
            </span>
          ) : null}
        </div>
        {question.description ? (
          <p className="mt-1.5 whitespace-pre-line text-body-sm text-muted">
            {question.description}
          </p>
        ) : null}
        <div className="mt-4">
          <QuestionInput
            question={question}
            answerKey={answerKey}
            answer={currentAnswer}
            onChange={setAnswer}
          />
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          {index > 0 && (
            <Button
              variant="secondary"
              onClick={() => setIndex((current) => Math.max(0, current - 1))}
            >
              Back
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {question.optional ? (
            <Button variant="ghost" onClick={handleSkip}>
              Skip
            </Button>
          ) : null}
          <Button variant="primary" onClick={handleNext} disabled={!canProceed}>
            {isLast ? "Submit" : "Next"}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function PlayerSurveyClient() {
  const snapshot = usePlayerSurvey(true);
  const survey = snapshot.survey;
  const [completedSurveyId, setCompletedSurveyId] = useState<string | null>(null);

  if (snapshot.status === "ready" && survey && survey.id !== completedSurveyId) {
    return (
      <PlayerSurveyWizard
        key={survey.id}
        survey={survey}
        onSubmitted={() => setCompletedSurveyId(survey.id)}
      />
    );
  }

  if (completedSurveyId) return <SurveyThankYou />;

  if (snapshot.status === "loading") {
    return (
      <SurveyNotice>
        <div className="space-y-2" aria-label="Loading survey">
          <div className="h-4 w-1/2 animate-pulse rounded bg-card-border" />
          <div className="h-4 w-3/4 animate-pulse rounded bg-card-border" />
          <div className="h-16 w-full animate-pulse rounded bg-card-border" />
        </div>
      </SurveyNotice>
    );
  }

  if (snapshot.status === "unavailable") {
    return <SurveyNotice>Survey unavailable. It needs cookies enabled for this site.</SurveyNotice>;
  }

  return <SurveyNotice>No survey right now</SurveyNotice>;
}
