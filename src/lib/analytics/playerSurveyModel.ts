import type { Properties, Survey, SurveyQuestion } from "posthog-js";

export type PlayerSurveyAnswer = string | number | string[];
export type PlayerSurveyAnswers = Record<string, PlayerSurveyAnswer>;

export const SURVEY_SEEN_PREFIX = "seenSurvey_";

export function questionAnswerKey(question: SurveyQuestion, index: number): string {
  return question.id ?? `question-${index}`;
}

/** Matches the SDK's per-iteration storage key: `seenSurvey_<id>` or `seenSurvey_<id>_<n>`. */
export function surveyIterationKey(survey: Pick<Survey, "id" | "current_iteration">): string {
  const iteration = survey.current_iteration;
  return typeof iteration === "number" && iteration > 0 ? `${survey.id}_${iteration}` : survey.id;
}

export function surveySeenStorageKey(survey: Pick<Survey, "id" | "current_iteration">): string {
  return `${SURVEY_SEEN_PREFIX}${surveyIterationKey(survey)}`;
}

export function isSurveySeenLocally(survey: Pick<Survey, "id" | "current_iteration">): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(surveySeenStorageKey(survey)) !== null;
  } catch {
    return false;
  }
}

export function markSurveySeenLocally(survey: Pick<Survey, "id" | "current_iteration">): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(surveySeenStorageKey(survey), "true");
  } catch {
    // Storage can be unavailable in private or hardened browser contexts.
  }
}

export function selectActiveApiSurvey(
  surveys: readonly Survey[],
  isSeen: (survey: Pick<Survey, "id" | "current_iteration">) => boolean = isSurveySeenLocally
): Survey | null {
  for (const survey of surveys) {
    if (survey.type !== "api") continue;
    if (!Array.isArray(survey.questions) || survey.questions.length === 0) continue;
    if (isSeen(survey)) continue;
    return survey;
  }
  return null;
}

export function isQuestionAnswered(
  question: SurveyQuestion,
  answer: PlayerSurveyAnswer | undefined
): boolean {
  switch (question.type) {
    case "open":
      return typeof answer === "string" && answer.trim().length > 0;
    case "single_choice":
      return typeof answer === "string" && answer.length > 0;
    case "multiple_choice":
      return Array.isArray(answer) && answer.length > 0;
    case "rating":
      return typeof answer === "number" && Number.isFinite(answer);
    case "link":
      return answer === "link clicked";
    default:
      return true;
  }
}

function normalizeAnswer(
  question: SurveyQuestion,
  answer: PlayerSurveyAnswer
): PlayerSurveyAnswer | undefined {
  switch (question.type) {
    case "open":
      return typeof answer === "string" && answer.trim().length > 0 ? answer : undefined;
    case "single_choice":
      return typeof answer === "string" && answer.length > 0 ? answer : undefined;
    case "multiple_choice":
      return Array.isArray(answer) && answer.length > 0 ? [...answer] : undefined;
    case "rating":
      return typeof answer === "number" && Number.isFinite(answer) ? answer : undefined;
    case "link":
      return answer === "link clicked" ? answer : undefined;
    default:
      return undefined;
  }
}

export function answeredQuestionCount(survey: Survey, answers: PlayerSurveyAnswers): number {
  let count = 0;
  survey.questions.forEach((question, index) => {
    const answer = answers[questionAnswerKey(question, index)];
    if (answer !== undefined && isQuestionAnswered(question, answer)) count += 1;
  });
  return count;
}

export function buildSurveyEventBase(survey: Survey): Properties {
  const properties: Properties = {
    $survey_id: survey.id,
    $survey_name: survey.name,
  };
  if (typeof survey.current_iteration === "number") {
    properties.$survey_iteration = survey.current_iteration;
  }
  if (survey.current_iteration_start_date) {
    properties.$survey_iteration_start_date = survey.current_iteration_start_date;
  }
  return properties;
}

export function buildSurveyResponseProperties(
  survey: Survey,
  answers: PlayerSurveyAnswers
): Properties {
  const properties: Properties = {};
  const snapshots: Properties[] = [];
  survey.questions.forEach((question, index) => {
    const raw = answers[questionAnswerKey(question, index)];
    const answer =
      raw !== undefined && isQuestionAnswered(question, raw)
        ? normalizeAnswer(question, raw)
        : undefined;
    const snapshot: Properties = { question: question.question };
    if (question.id) snapshot.id = question.id;
    if (answer !== undefined) {
      snapshot.response = answer;
      if (question.id) properties[`$survey_response_${question.id}`] = answer;
    }
    snapshots.push(snapshot);
  });
  properties.$survey_questions = snapshots;
  return properties;
}

export function buildSurveySentProperties(
  survey: Survey,
  answers: PlayerSurveyAnswers,
  submissionId: string,
  completed: boolean
): Properties {
  return {
    ...buildSurveyEventBase(survey),
    $survey_submission_id: submissionId,
    $survey_completed: completed,
    ...buildSurveyResponseProperties(survey, answers),
  };
}

export function buildSurveyDismissedProperties(survey: Survey): Properties {
  return buildSurveyEventBase(survey);
}

export function ratingScaleValues(question: Extract<SurveyQuestion, { type: "rating" }>): number[] {
  const start = question.scale === 10 ? 0 : 1;
  const end = Math.max(question.scale, start);
  const values: number[] = [];
  for (let value = start; value <= end; value += 1) values.push(value);
  return values;
}
