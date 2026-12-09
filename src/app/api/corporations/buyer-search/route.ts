// GET /api/corporations/buyer-search?q=...&exclude=<corpId>
// Name search for supply-agreement counterparties and acquisition targets:
// player-run corporations across ALL countries, plus AI-run (NPP) private corps,
// whose acquisition offers auto-resolve at the asking price.
// Player-run seats need a human who can accept (missing `ceoType` counts as
// character). NPP seats need no acceptor but must be genuinely AI-run:
// caretaker-run player corps stay excluded, as are AI-run subsidiaries of
// another corporation.
// Excludes state-owned corps, imperial seats, and the caller itself.
// Auth: public read. Errors: none
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { PLAYER_RUN_CEO_FILTER } from "@/lib/corporations/playerRunCeo";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const q = url.searchParams.get("q")?.trim() ?? "";
    if (q.length < 2) return NextResponse.json({ results: [] });
    const excludeId = url.searchParams.get("exclude");

    const db = await getDb();
    const rows = await corporationsCollection(db)
      .find(
        {
          // Not state-owned; player-run (a human CEO must be able to accept) or
          // genuinely AI-run (offers auto-resolve). Any country is eligible.
          countryOwnerId: { $exists: false },
          $or: [
            ...PLAYER_RUN_CEO_FILTER.$or,
            // A formalized subsidiary belongs to its parent, which decides a sale:
            // an AI-run one is not offered as an auto-resolving target.
            {
              ceoType: "npp" as const,
              caretakerCeo: { $exists: false },
              subsidiaryFormalizedAtTurn: { $exists: false },
            },
          ],
          ...(excludeId && ObjectId.isValid(excludeId)
            ? { _id: { $ne: new ObjectId(excludeId) } }
            : {}),
          name: { $regex: escapeRegex(q), $options: "i" },
        },
        {
          projection: {
            _id: 1,
            name: 1,
            tickerSymbol: 1,
            countryId: 1,
            ceoType: 1,
            caretakerCeo: 1,
            countryOwnerId: 1,
            ownershipState: 1,
          },
        }
      )
      .limit(10)
      .toArray();

    const results = rows
      .filter((c) => !isStateOwned(c))
      .map((c) => ({
        id: String(c._id),
        name: c.name,
        ticker: c.tickerSymbol ?? null,
        countryId: c.countryId ?? null,
        nppRun: c.ceoType === "npp" && !c.caretakerCeo,
      }));
    return NextResponse.json({ results });
  } catch (error) {
    return handleRouteError(error);
  }
}
