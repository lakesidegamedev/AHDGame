// POST /api/admin/corporations/[id]/capital
// Adds liquid capital to a corporation (positive = grant, negative = drain).
// Body: { amount: number }
// Auth: requireAdmin
// Errors: 403, 400, 404

import { z } from "zod";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { adjustCorporationCapital } from "@/lib/api/commands/admin/corporations/capital/handlers";

const schema = z.object({
  amount: z
    .number()
    .finite()
    .refine((n) => n !== 0, "Amount must be non-zero"),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    return await adjustCorporationCapital(id, parsed.data.amount, auth.admin.username);
  } catch (error) {
    return handleRouteError(error);
  }
}
