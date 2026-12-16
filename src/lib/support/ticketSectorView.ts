import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getTicketsCollection } from "@/lib/db/collections/tickets";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { sectorDetailForViewer } from "@/lib/corporations/queries/sectorDetail";
import { errorResponse } from "@/lib/api/errors";

import { ticketSectorSettlement } from "./ticketSectorSettlement";

const input = z.object({
  settlementTurn: z.coerce.number().int().nonnegative().optional(),
  number: z.coerce.number().int().positive(),
  corporation: z.string().regex(/^(?:[1-9]\d{0,14}|[a-f\d]{24})$/i),
  sector: z.string().regex(/^[a-f\d]{24}$/i),
});

export function containsReportedPage(text: string, path: string): boolean {
  return (text.match(/https?:\/\/[^\s<>]+/gi) || []).some((link) => {
    try {
      const url = new URL(link);
      return (
        ["ahousedividedgame.com", "www.ahousedividedgame.com"].includes(url.hostname) &&
        url.pathname.replace(/\/$/, "") === path
      );
    } catch {
      return false;
    }
  });
}

export async function readTicketSectorView(
  number: string,
  corporation: string | null,
  sector: string | null,
  settlementTurn?: string
) {
  const parsed = input.safeParse({ number, corporation, sector, settlementTurn });
  if (!parsed.success) return errorResponse(400, "Invalid ticket or sector");
  const db = await getDb();
  const ticket = await getTicketsCollection(db).findOne(
    {
      ticketNumber: parsed.data.number,
      category: "bug",
      status: { $in: ["open", "triaging", "assessed", "in_progress"] },
    },
    { projection: { userId: 1, discordUserId: 1, description: 1, messages: 1 } }
  );
  const path = `/corporation/${parsed.data.corporation}/sector/${parsed.data.sector}`;
  if (
    !ticket?.userId ||
    !ticket.discordUserId ||
    ![
      ticket.description,
      ...(ticket.messages || [])
        .filter((m) => m.authorId === ticket.discordUserId)
        .map((m) => m.content),
    ].some((text) => containsReportedPage(text || "", path))
  )
    return errorResponse(403, "An open bug report from the linked player must identify this page");
  const account = await usersCollection(db).findOne(
    { _id: ticket.userId, discordId: ticket.discordUserId },
    { projection: { activeCharacterId: 1, isBanned: 1, role: 1, isAdmin: 1 } }
  );
  if (
    !account ||
    account.isBanned ||
    account.isAdmin ||
    (account.role && account.role !== "player")
  )
    return errorResponse(403, "An ordinary player account is required");
  const readTurn = () =>
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, worldEpochId: 1, isProcessing: 1 } }
    );
  const before = await readTurn();
  const response = await sectorDetailForViewer(
    new Request(`https://www.ahousedividedgame.com${path}`),
    { params: Promise.resolve({ id: parsed.data.corporation, sectorId: parsed.data.sector }) },
    async () => ({
      userId: account._id.toString(),
      username: "",
      email: "",
      role: "player",
      activeCharacterId: account.activeCharacterId?.toString() || null,
    })
  );
  if (!response.ok) return response;
  const page = await response.json();
  if (page.isCeo !== true)
    return errorResponse(403, "The linked reporter must control the corporation");
  const after = await readTurn();
  if (
    !before ||
    !after ||
    before.isProcessing ||
    after.isProcessing ||
    before.currentTurn !== after.currentTurn ||
    before.worldEpochId !== after.worldEpochId
  )
    return errorResponse(409, "The game turn changed while reading the page");
  const historicalTurn = parsed.data.settlementTurn;
  if (historicalTurn !== undefined && historicalTurn > after.currentTurn)
    return errorResponse(400, "Settlement turn is in the future");
  const settlement =
    historicalTurn !== undefined && after.worldEpochId
      ? await ticketSectorSettlement(
          db,
          after.worldEpochId,
          historicalTurn,
          String(page.corporation._id),
          parsed.data.sector
        )
      : undefined;
  return NextResponse.json(
    { path, settlement, turn: after.currentTurn, capturedAt: new Date().toISOString(), page },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
