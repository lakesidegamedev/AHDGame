import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { getGameState } from "@/lib/gameState";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { checkLegislationFreeze } from "@/lib/api/parliamentaryFreeze";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Db, Document, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { GameState } from "@/lib/db/types/gameState";

type Context = { params: Promise<{ code: string }> };
type ProposalRequestOptions = {
  kind: "threshold1994" | "system2011";
  loadDecision: (db: Db, game: GameState, turn: number) => Promise<unknown>;
  openProposal: (input: {
    db: Db;
    game: GameState;
    turn: number;
    now: Date;
    sponsor: Pick<Character, "_id" | "name"> | null;
    sponsorParty?: string;
  }) => Promise<{ billId: ObjectId; revision: number; status: string }>;
  Conflict: new (message: string) => Error;
};

const noStoreHeaders = { "Cache-Control": "private, no-store" };

export function createHuElectoralProposalHandlers({
  kind,
  loadDecision,
  openProposal,
  Conflict,
}: ProposalRequestOptions) {
  const bodySchema = z.object({ kind: z.literal(kind) }).strict();

  async function GET(_request: Request, { params }: Context) {
    try {
      if (!countryHasFeature("huApi", (await params).code.toUpperCase()))
        return errorResponse(404, "No Hungarian electoral decision here");
      const auth = await requireBasicAuth();
      if (!auth.ok) return auth.response;
      const db = await getDb();
      const game = await getGameState(db);
      return NextResponse.json(
        {
          decision: game ? await loadDecision(db, game, game.currentTurn ?? 1) : null,
        },
        { headers: noStoreHeaders }
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request, { params }: Context) {
    try {
      if (!countryHasFeature("huApi", (await params).code.toUpperCase()))
        return errorResponse(404, "No Hungarian electoral decision here");
      const auth = await requireBasicAuth();
      if (!auth.ok) return auth.response;
      const limit = checkRateLimit(`hu-electoral-reform:${auth.user.userId}`, 5, 60_000);
      if (!limit.ok) return rateLimitResponse(limit.retryAfter);
      const parsed = await parseJsonBody(request, bodySchema);
      if (!parsed.success) return errorResponse(parsed.status, parsed.error);
      const db = await getDb();
      const game = await getGameState(db);
      if (game?.preset !== "1991-default")
        return errorResponse(409, "No electoral decision in this era");
      const character = await getCharacterByUserId(db, auth.user.userId);
      const official = character
        ? await electedOfficialsCollection<Document>(db).findOne(
            {
              characterId: character._id,
              countryId: "HU",
              officeType: "assemblyDelegate",
              seatsHeld: { $ne: 0 },
            },
            { projection: { party: 1 } }
          )
        : null;
      if (!official && auth.user.isAdmin !== true)
        return errorResponse(403, "A seated Hungarian deputy must open this decision");
      const freeze = await checkLegislationFreeze("HU");
      if (!freeze.ok) return freeze.response;
      const proposal = await openProposal({
        db,
        game,
        turn: game.currentTurn ?? 1,
        now: new Date(),
        sponsor: official && character ? character : null,
        sponsorParty: typeof official?.party === "string" ? official.party : undefined,
      });
      return NextResponse.json(
        {
          billId: proposal.billId.toHexString(),
          revision: proposal.revision,
          status: proposal.status,
        },
        { status: 201, headers: noStoreHeaders }
      );
    } catch (error) {
      if (error instanceof Conflict) return errorResponse(409, error.message);
      return handleRouteError(error);
    }
  }

  return { GET, POST };
}
