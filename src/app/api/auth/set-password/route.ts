import { accountFieldsRefusal } from "@/lib/auth/accountFields/mode";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { setPasswordSchema } from "@/lib/api/schemas/settings";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  CENTRAL_PASSWORD_TOO_LONG_MESSAGE,
  newPasswordTooLongForCentral,
} from "@/lib/auth/centralLogin";
import { applyPasswordUpdate } from "@/lib/auth/applyPasswordUpdate";

// POST /api/auth/set-password - Sets a password for a social-only account that has no existing password.
// Auth: requireBasicAuth
// Errors: 400, 401, 404, 429
export async function POST(request: Request) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const accountFieldsBlock = accountFieldsRefusal("password");
    if (accountFieldsBlock) return accountFieldsBlock;

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const userId = auth.user.userId;

    const rateLimit = checkRateLimit(`api/auth/set-password:${userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, setPasswordSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { newPassword } = parsed.data;
    if (newPasswordTooLongForCentral(newPassword)) {
      return errorResponse(400, CENTRAL_PASSWORD_TOO_LONG_MESSAGE);
    }

    const db = await getDb();
    return await applyPasswordUpdate({
      db,
      userId,
      newPassword,
      successMessage: "Password set successfully",
      validateUser: async (user) =>
        user.password
          ? errorResponse(400, "Password already set. Use change password instead.")
          : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
