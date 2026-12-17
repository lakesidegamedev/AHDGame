// GET /api/corporations/buyer-search?q=...&exclude=<corpId[,corpId2,...]>[&playerOnly=true][&excludeSubsidiaries=true]
// Name and exact ticker search for supply-agreement counterparties, acquisition targets, and
// subsidiary sale buyers.
// Default mode: player-run corporations across ALL countries, plus AI-run (NPP)
// private corps whose acquisition offers auto-resolve at the asking price.
// When `playerOnly=true`, autonomous AI-run (NPP) corporations are excluded so
// only active player-controlled corporations (sitting human CEO or player-owned
// caretaker) are returned.
// Excludes state-owned corps, imperial seats, and any excluded corporation ids.
// Auth: public read. Errors: none
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { PLAYER_RUN_CEO_FILTER } from "@/lib/corporations/playerRunCeo";
import { isEligiblePlayerBuyerCorp } from "@/lib/corporations/commands/acquisitions/rules/subsidiarySale";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const q = url.searchParams.get("q")?.trim() ?? "";
    if (q.length < 2) return NextResponse.json({ results: [] });
    const excludeParam = url.searchParams.get("exclude") ?? "";
    const excludeIds = excludeParam
      .split(",")
      .map((part) => part.trim())
      .filter((part) => ObjectId.isValid(part))
      .map((part) => new ObjectId(part));
    const playerOnly = url.searchParams.get("playerOnly") === "true";
    const excludeSubsidiaries = url.searchParams.get("excludeSubsidiaries") === "true";

    const db = await getDb();
    const ceoClauses = playerOnly
      ? [
          ...PLAYER_RUN_CEO_FILTER.$or,
          {
            ceoType: "npp" as const,
            caretakerCeo: { $exists: true },
            userId: { $exists: true },
          },
        ]
      : [
          ...PLAYER_RUN_CEO_FILTER.$or,
          // A formalized subsidiary belongs to its parent, which decides a sale:
          // an AI-run one is not offered as an auto-resolving target.
          {
            ceoType: "npp" as const,
            caretakerCeo: { $exists: false },
            subsidiaryFormalizedAtTurn: { $exists: false },
          },
        ];

    const collection = corporationsCollection(db);
    const eligible = {
      // Not state-owned; player-run (or genuinely AI-run when playerOnly is false).
      countryOwnerId: { $exists: false },
      $or: ceoClauses,
      ...(playerOnly ? { suspended: { $ne: true }, ceoVacant: { $ne: true } } : {}),
      ...(excludeSubsidiaries ? { subsidiaryFormalizedAtTurn: { $exists: false } } : {}),
      ...(excludeIds.length === 1
        ? { _id: { $ne: excludeIds[0] } }
        : excludeIds.length > 1
          ? { _id: { $nin: excludeIds } }
          : {}),
    };
    const options = {
      projection: {
        _id: 1,
        name: 1,
        tickerSymbol: 1,
        countryId: 1,
        ceoType: 1,
        caretakerCeo: 1,
        countryOwnerId: 1,
        ownershipState: 1,
        ...(playerOnly ? { ceoVacant: 1, suspended: 1, userId: 1 } : {}),
        ...(excludeSubsidiaries ? { subsidiaryFormalizedAtTurn: 1 } : {}),
      },
    };
    // Look up the unique symbol separately so ten common names cannot hide it.
    const [exact, names] = await Promise.all([
      collection.findOne({ ...eligible, tickerSymbol: q.toUpperCase() }, options),
      collection
        .find({ ...eligible, name: { $regex: escapeRegex(q), $options: "i" } }, options)
        .limit(10)
        .toArray(),
    ]);
    const rows = exact ? [exact, ...names.filter((c) => !exact._id.equals(c._id))] : names;

    const results = rows
      .filter(
        (c) =>
          !isStateOwned(c) &&
          (!playerOnly || isEligiblePlayerBuyerCorp(c)) &&
          (!excludeSubsidiaries || c.subsidiaryFormalizedAtTurn == null)
      )
      .slice(0, 10)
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
