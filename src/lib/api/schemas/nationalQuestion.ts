import { z } from "zod";

export const nationalQuestionDecisionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("event"),
    eventId: z.string().min(1).max(80),
    side: z.enum(["left", "right"]),
  }),
  z.object({ kind: z.literal("crisis"), answer: z.enum(["settled", "stepped_back"]) }),
]);
