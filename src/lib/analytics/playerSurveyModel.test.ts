// @vitest-environment happy-dom
import type { Survey, SurveyQuestion } from "posthog-js";
import { beforeEach, describe, expect, it } from "vitest";
import {
  answeredQuestionCount,
  buildSurveyDismissedProperties,
  buildSurveyEventBase,
  buildSurveyResponseProperties,
  buildSurveySentProperties,
  isQuestionAnswered,
  isSurveySeenLocally,
  markSurveySeenLocally,
  ratingScaleValues,
  selectActiveApiSurvey,
  surveySeenStorageKey,
  type PlayerSurveyAnswers,
} from "./playerSurveyModel";

function question(
  overrides: Partial<SurveyQuestion> & { type: SurveyQuestion["type"]; id: string }
): SurveyQuestion {
  return {
    question: "Question text",
    ...overrides,
  } as SurveyQuestion;
}

function makeSurvey(overrides: Partial<Survey> = {}): Survey {
  return {
    id: "survey-1",
    name: "Player feedback",
    type: "api",
    questions: [],
    current_iteration: null,
    current_iteration_start_date: null,
    ...overrides,
  } as Survey;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("selectActiveApiSurvey", () => {
  it("picks the first active API survey with questions and skips seen or non-API surveys", () => {
    const seen = makeSurvey({ id: "seen", questions: [question({ id: "q1", type: "open" })] });
    const popover = makeSurvey({
      id: "pop",
      type: "popover",
      questions: [question({ id: "q2", type: "open" })],
    });
    const empty = makeSurvey({ id: "empty", questions: [] });
    const active = makeSurvey({
      id: "active",
      questions: [
        question({
          id: "q3",
          type: "rating",
          scale: 5,
          display: "number",
          lowerBoundLabel: "",
          upperBoundLabel: "",
        }),
      ],
    });

    const selected = selectActiveApiSurvey(
      [seen, popover, empty, active],
      (survey) => survey.id === "seen"
    );

    expect(selected?.id).toBe("active");
    expect(
      selectActiveApiSurvey([seen, popover, empty], (survey) => survey.id === "seen")
    ).toBeNull();
  });
});

describe("local seen guard", () => {
  it("uses the bare id until an iteration exists, then appends the iteration", () => {
    expect(surveySeenStorageKey({ id: "abc", current_iteration: null })).toBe("seenSurvey_abc");
    expect(surveySeenStorageKey({ id: "abc", current_iteration: 0 })).toBe("seenSurvey_abc");
    expect(surveySeenStorageKey({ id: "abc", current_iteration: 2 })).toBe("seenSurvey_abc_2");
  });

  it("marks a survey seen in localStorage", () => {
    const survey = makeSurvey({ id: "survey-9", current_iteration: 1 });
    expect(isSurveySeenLocally(survey)).toBe(false);
    markSurveySeenLocally(survey);
    expect(window.localStorage.getItem("seenSurvey_survey-9_1")).toBe("true");
    expect(isSurveySeenLocally(survey)).toBe(true);
  });
});

describe("question answers", () => {
  it("checks required answers per question type", () => {
    const open = question({ id: "open", type: "open" });
    const single = question({ id: "single", type: "single_choice", choices: ["Yes", "No"] });
    const multi = question({ id: "multi", type: "multiple_choice", choices: ["A", "B"] });
    const rating = question({
      id: "rating",
      type: "rating",
      scale: 10,
      display: "number",
      lowerBoundLabel: "",
      upperBoundLabel: "",
    });

    expect(isQuestionAnswered(open, "  ")).toBe(false);
    expect(isQuestionAnswered(open, "Hello")).toBe(true);
    expect(isQuestionAnswered(single, "Yes")).toBe(true);
    expect(isQuestionAnswered(single, "")).toBe(false);
    expect(isQuestionAnswered(multi, ["A"])).toBe(true);
    expect(isQuestionAnswered(multi, [])).toBe(false);
    expect(isQuestionAnswered(rating, 0)).toBe(true);
    expect(isQuestionAnswered(rating, undefined)).toBe(false);
  });

  it("counts answered questions", () => {
    const survey = makeSurvey({
      questions: [
        question({ id: "q1", type: "single_choice", choices: ["Yes", "No"] }),
        question({ id: "q2", type: "open", optional: true }),
        question({ id: "q3", type: "multiple_choice", choices: ["A", "B"] }),
      ],
    });
    const answers: PlayerSurveyAnswers = { q1: "Yes", q2: "   ", q3: ["A", "B"] };
    expect(answeredQuestionCount(survey, answers)).toBe(2);
  });
});

describe("event properties", () => {
  const survey = makeSurvey({
    id: "survey-123",
    name: "A House Divided - Player Feedback",
    current_iteration: 3,
    current_iteration_start_date: "2026-12-17T00:00:00Z",
    questions: [
      question({ id: "q-single", type: "single_choice", choices: ["Yes", "No"] }),
      question({ id: "q-multi", type: "multiple_choice", choices: ["Alpha", "Beta", "Gamma"] }),
      question({
        id: "q-rating",
        type: "rating",
        scale: 10,
        display: "number",
        lowerBoundLabel: "No",
        upperBoundLabel: "Yes",
      }),
      question({ id: "q-open", type: "open", optional: true }),
      question({
        id: "q-optional-multi",
        type: "multiple_choice",
        choices: ["One", "Two"],
        optional: true,
      }),
    ],
  });
  const answers: PlayerSurveyAnswers = {
    "q-single": "Yes",
    "q-multi": ["Alpha", "Gamma"],
    "q-rating": 8,
    "q-open": "Trade feels hard to read",
  };

  it("builds the base properties with survey and iteration metadata", () => {
    expect(buildSurveyEventBase(survey)).toEqual({
      $survey_id: "survey-123",
      $survey_name: "A House Divided - Player Feedback",
      $survey_iteration: 3,
      $survey_iteration_start_date: "2026-12-17T00:00:00Z",
    });
  });

  it("sends ID-based responses, question snapshots, and omits unanswered optional questions", () => {
    const properties = buildSurveyResponseProperties(survey, answers);
    expect(properties["$survey_response_q-single"]).toBe("Yes");
    expect(properties["$survey_response_q-multi"]).toEqual(["Alpha", "Gamma"]);
    expect(properties["$survey_response_q-rating"]).toBe(8);
    expect(properties["$survey_response_q-open"]).toBe("Trade feels hard to read");
    expect(properties).not.toHaveProperty("$survey_response_q-optional-multi");
    expect(properties.$survey_questions).toEqual([
      { id: "q-single", question: "Question text", response: "Yes" },
      { id: "q-multi", question: "Question text", response: ["Alpha", "Gamma"] },
      { id: "q-rating", question: "Question text", response: 8 },
      { id: "q-open", question: "Question text", response: "Trade feels hard to read" },
      { id: "q-optional-multi", question: "Question text" },
    ]);
  });

  it("builds completed and partial survey sent payloads with a submission id", () => {
    const completed = buildSurveySentProperties(survey, answers, "submission-1", true);
    expect(completed).toMatchObject({
      $survey_id: "survey-123",
      $survey_submission_id: "submission-1",
      $survey_completed: true,
      "$survey_response_q-single": "Yes",
    });

    const partial = buildSurveySentProperties(survey, { "q-single": "Yes" }, "submission-1", false);
    expect(partial).toMatchObject({
      $survey_submission_id: "submission-1",
      $survey_completed: false,
      "$survey_response_q-single": "Yes",
    });
    expect(partial).not.toHaveProperty("$survey_response_q-multi");
  });

  it("builds dismissal properties with survey id, name, and iteration", () => {
    expect(buildSurveyDismissedProperties(survey)).toEqual({
      $survey_id: "survey-123",
      $survey_name: "A House Divided - Player Feedback",
      $survey_iteration: 3,
      $survey_iteration_start_date: "2026-12-17T00:00:00Z",
    });
  });
});

describe("ratingScaleValues", () => {
  function rating(scale: 2 | 3 | 5 | 7 | 10) {
    return question({
      id: "r",
      type: "rating",
      scale,
      display: "number",
      lowerBoundLabel: "",
      upperBoundLabel: "",
    }) as Extract<SurveyQuestion, { type: "rating" }>;
  }

  it("uses 1 to scale except for 10, which is 0 to 10", () => {
    expect(ratingScaleValues(rating(5))).toEqual([1, 2, 3, 4, 5]);
    expect(ratingScaleValues(rating(7))).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(ratingScaleValues(rating(10))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});
