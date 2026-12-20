import { accountFieldsRefusal } from "@/lib/auth/accountFields/mode";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import bcrypt from "bcryptjs";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { changePasswordSchema } from "@/lib/api/schemas/settings";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  CENTRAL_PASSWORD_TOO_LONG_MESSAGE,
  newPasswordTooLongForCentral,
} from "@/lib/auth/centralLogin";
import { applyPasswordUpdate } from "@/lib/auth/applyPasswordUpdate";

// POST /api/auth/change-password - Changes the authenticated user's password after verifying the current one.
// Auth: requireBasicAuth
// Errors: 400, 401, 404, 429
export async function POST(request: Request) {
  try {
    const accountFieldsBlock = accountFieldsRefusal("password");
    if (accountFieldsBlock) return accountFieldsBlock;

    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const userId = auth.user.userId;

    const rateLimit = checkRateLimit(`api/auth/change-password:${userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, changePasswordSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { currentPassword, newPassword } = parsed.data;
    if (newPasswordTooLongForCentral(newPassword)) {
      return errorResponse(400, CENTRAL_PASSWORD_TOO_LONG_MESSAGE);
    }

    const db = await getDb();
    return await applyPasswordUpdate({
      db,
      userId,
      newPassword,
      successMessage: "Password changed successfully",
      validateUser: async (user) => {
        const isValidPassword = await bcrypt.compare(currentPassword, user.password);
        return isValidPassword ? null : errorResponse(401, "Current password is incorrect");
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
