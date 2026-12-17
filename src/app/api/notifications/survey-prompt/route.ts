import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withNoStore } from "@/lib/api/withNoStore";
import { createNotification } from "@/lib/notifications";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import type { Notification } from "@/lib/db/types/notifications";
import {
  SURVEY_PROMPT_MESSAGE,
  SURVEY_PROMPT_NOTIFICATION_TYPE,
  SURVEY_PROMPT_TITLE,
  surveyPromptKey,
} from "@/lib/notifications/surveyPrompt";

const surveyPromptSchema = z
  .object({
    action: z.enum(["ensure", "seen"]).default("ensure"),
    surveyId: z.string().trim().min(1).max(200),
    surveyIteration: z.number().int().min(0).max(100000).nullable().optional(),
  })
  .strict();

// POST /api/notifications/survey-prompt — Creates one durable Inbox link for an
// active player survey, or marks that notification read once the player answers.
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export const POST = withNoStore(async (request: Request) => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rate = checkRateLimit(`api/notifications/survey-prompt:${auth.user.userId}`, 30, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);

    const parsed = await parseJsonBody(request, surveyPromptSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { action, surveyId, surveyIteration } = parsed.data;
    const surveyKey = surveyPromptKey(surveyId, surveyIteration ?? null);
    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const notifications = notificationsCollection<Notification>(db);
    const filter = {
      userId,
      type: SURVEY_PROMPT_NOTIFICATION_TYPE,
      "metadata.surveyKey": surveyKey,
    };

    if (action === "seen") {
      const result = await notifications.updateMany(filter, { $set: { read: true } });
      return NextResponse.json({ success: true, updated: result.modifiedCount });
    }

    const existing = await notifications.findOne(filter, { projection: { _id: 1 } });
    if (!existing) {
      await createNotification({
        userId,
        type: SURVEY_PROMPT_NOTIFICATION_TYPE,
        title: SURVEY_PROMPT_TITLE,
        message: SURVEY_PROMPT_MESSAGE,
        metadata: {
          surveyId,
          surveyIteration: surveyIteration ?? null,
          surveyKey,
        },
      });
    }
    return NextResponse.json({ success: true, created: existing === null });
  } catch (error) {
    return handleRouteError(error);
  }
});
