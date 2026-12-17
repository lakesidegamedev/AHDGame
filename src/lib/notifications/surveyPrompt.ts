export const SURVEY_PROMPT_NOTIFICATION_TYPE = "player_survey" as const;
export const SURVEY_PROMPT_TITLE = "A House Divided player survey";
export const SURVEY_PROMPT_MESSAGE =
  "Share your feedback on the current iteration. It only takes a few minutes.";
export const SURVEY_PROMPT_SEEN_STORAGE_PREFIX = "ahd:survey-prompt-shown:";

export function surveyPromptKey(surveyId: string, surveyIteration?: number | null): string {
  return typeof surveyIteration === "number" && surveyIteration > 0
    ? `${surveyId}_${surveyIteration}`
    : surveyId;
}

interface SurveyPromptRequest {
  action: "ensure" | "seen";
  surveyId: string;
  surveyIteration: number | null;
}

async function postSurveyPrompt(body: SurveyPromptRequest): Promise<void> {
  await fetch("/api/notifications/survey-prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    keepalive: true,
    body: JSON.stringify(body),
  });
}

export async function ensureSurveyPromptNotification(
  surveyId: string,
  surveyIteration?: number | null
): Promise<void> {
  try {
    await postSurveyPrompt({
      action: "ensure",
      surveyId,
      surveyIteration: surveyIteration ?? null,
    });
  } catch {
    // The inbox notification is best effort and must never block play.
  }
}

export function markSurveyPromptNotificationSeen(
  surveyId: string,
  surveyIteration?: number | null
): void {
  try {
    void postSurveyPrompt({
      action: "seen",
      surveyId,
      surveyIteration: surveyIteration ?? null,
    }).catch(() => {});
  } catch {
    // Best effort on navigation away or submission.
  }
}
