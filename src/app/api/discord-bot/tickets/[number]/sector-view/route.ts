import { requireBotToken } from "@/lib/api/requireBotToken";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { readTicketSectorView } from "@/lib/support/ticketSectorView";

export async function GET(request: Request, { params }: { params: Promise<{ number: string }> }) {
  if (!requireBotToken(request, false)) return errorResponse(401, "Unauthorized");
  try {
    const { number } = await params;
    const query = new URL(request.url).searchParams;
    return await readTicketSectorView(
      number,
      query.get("corporation"),
      query.get("sector"),
      query.get("settlementTurn") ?? undefined
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
