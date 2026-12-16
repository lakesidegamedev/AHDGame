import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { withAtomicEconomicCommand } from "./withAtomicEconomicCommand";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/currentTurn";
import { errorResponse, badRequest } from "./errors";

/** Commit the reply with its money legs; retries must keep the same request identity. */
export async function withRecordedEconomicCommand(
  db: Db,
  namespace: string,
  actorId: string,
  requestId: string | undefined,
  input: unknown,
  work: (db: Db) => Promise<Response>,
  authorize?: (db: Db) => Promise<Response | undefined>
): Promise<Response> {
  const key = `${actorId}:${requestId ?? new ObjectId().toHexString()}`;
  const fingerprint = JSON.stringify(input);
  return withAtomicEconomicCommand(db, async (db) => {
    const refusal = await authorize?.(db);
    if (refusal) return refusal;
    const outcome = await withTurnValueSettlement(
      db,
      namespace,
      await getCurrentTurn(db),
      async (db) => {
        const response = await work(db);
        return { fingerprint, status: response.status, body: (await response.json()) as unknown };
      },
      { sourceKey: key }
    );
    if (outcome.fingerprint !== fingerprint)
      return errorResponse(409, "This request was already accepted with different details.");
    return NextResponse.json(outcome.body, { status: outcome.status });
  });
}

/** Reject malformed intent identities before executing a paid command. */
export function economicRequestId(request: Request, bodyKey?: string): string | undefined {
  const headerKey = request.headers.get("Idempotency-Key");
  if (headerKey !== null && bodyKey !== undefined && headerKey !== bodyKey) {
    throw badRequest("Request identities must match");
  }
  const key = headerKey ?? bodyKey;
  if (key === undefined) return undefined;
  const allowed = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:_-";
  if (key.length === 0 || key.length > 120 || [...key].some((char) => !allowed.includes(char))) {
    throw badRequest("Invalid request identity");
  }
  return key;
}
