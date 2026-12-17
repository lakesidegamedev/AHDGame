import type { Db } from "mongodb";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { requireCeo, resolveCorporation, type CeoActor } from "@/lib/api/corporations/resolveQuery";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { operatingReserveTransfer } from "@/lib/corporations/rules/protectedOperatingFunds";

type ReserveCommand =
  { kind: "fund" | "release"; amount: number } | { kind: "recurring"; amount: number };

export function updateProtectedOperatingFunds(
  db: Db,
  corporationId: string,
  actor: CeoActor,
  command: ReserveCommand
) {
  return withAtomicEconomicCommand(db, async (db) => {
    const disabled = await requireCorporationActionsEnabled(db);
    if (disabled) return disabled;
    const resolved = await resolveCorporation(db, corporationId);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const denied = requireCeo(corporation, actor);
    if (denied) return denied;

    const corps = corporationsCollection(db);
    const localReserve = corporation.operatingReserveBalance ?? 0;
    const filter = { _id: corporation._id, ceoId: corporation.ceoId, ceoVacant: { $ne: true } };
    const updatedAt = new Date();
    if (command.kind === "recurring") {
      if (!Number.isFinite(command.amount) || command.amount < 0) {
        return errorResponse(400, "Enter a nonnegative amount per turn.");
      }
      const saved = await corps.updateOne(filter, {
        $set: { operatingReserveFundingPerTurn: command.amount, updatedAt },
      });
      if (!saved.matchedCount) return errorResponse(409, "The corporation changed. Try again.");
      return NextResponse.json({ reserveBalance: localReserve, fundingPerTurn: command.amount });
    }

    const next = operatingReserveTransfer(
      { liquid: corporation.liquidCapital, reserve: localReserve },
      {
        direction: command.kind,
        amount: command.amount,
      }
    );
    if (!next)
      return errorResponse(400, "The transfer exceeds the available balance or is invalid.");
    const saved = await corps.updateOne(
      {
        ...filter,
        liquidCapital: corporation.liquidCapital,
        operatingReserveBalance: corporation.operatingReserveBalance ?? { $exists: false },
      },
      { $set: { operatingReserveBalance: next.reserve, liquidCapital: next.liquid, updatedAt } }
    );
    if (!saved.matchedCount) return errorResponse(409, "The corporation changed. Try again.");
    return NextResponse.json({ reserveBalance: next.reserve, liquidCapital: next.liquid });
  });
}
