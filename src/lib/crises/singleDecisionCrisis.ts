import type { CrisisDecisionOption, CrisisTemplate } from "@/lib/db/types/crisis";
import { fx } from "@/lib/crises/templateHelpers";

export type SingleDecisionOption = Omit<CrisisDecisionOption, "nextNodeId">;

/** A national crisis settled by one choice from the head of government. */
export function singleDecisionCrisis(
  input: Pick<CrisisTemplate, "name" | "heroImage" | "description" | "effects"> &
    Pick<CrisisTemplate, "autoTrigger" | "fromYear" | "untilYear" | "geo"> & {
      durationTurns: number;
      wireStart: string;
      wireEnd: string;
      question: string;
      options: SingleDecisionOption[];
    }
): CrisisTemplate {
  const { wireStart, wireEnd, question, options, durationTurns, ...template } = input;
  return {
    ...template,
    scope: "country",
    countryIds: [],
    regionIds: [],
    durationTurns,
    durationByScope: { country: durationTurns },
    wireMessageOnStart: wireStart,
    wireMessageOnEnd: wireEnd,
    interactionDefinition: {
      decisionTree: [
        {
          nodeId: "response",
          type: "choice",
          title: input.name,
          description: question,
          requiredRoles: ["headOfState"],
          timeLimitMinutes: null,
          options: options.map((option) => ({ ...option, nextNodeId: "terminal" })),
        },
        {
          nodeId: "terminal",
          type: "terminal",
          title: "Course set",
          description: "The government has chosen its course.",
          requiredRoles: ["any"],
          timeLimitMinutes: null,
        },
      ],
      autoResolveOnExpiry: true,
    },
  };
}

type MetricField = "investorConfidence" | "consumerConfidence" | "unemployment" | "exports";

/** One-off swing in the government's approval, as a fraction. */
export const approvalOnce = (swing: number, label: string) =>
  fx("flat", "approval", "government", "overall", swing, label);
export const metricOnce = (field: MetricField, swing: number, label: string) =>
  fx("flat", "metric", "economy", field, swing, label);
export const approvalDrag = (swing: number, label: string) =>
  fx("tick", "approval", "government", "overall", swing, label);
export const metricDrag = (field: MetricField, swing: number, label: string) =>
  fx("tick", "metric", "economy", field, swing, label);
