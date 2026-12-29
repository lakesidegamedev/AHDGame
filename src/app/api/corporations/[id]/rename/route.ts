import { writeParentBranding } from "@/lib/corporations/subsidiaries/parentBrandingWrite";
import { corporateDiscretionaryCashGuard } from "@/lib/corporations/rules/discretionaryCash";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { renameCorporationSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { getGameStateCore } from "@/lib/gameState";
import {
  CORPORATION_RENAME_COST,
  CORPORATION_RENAME_MS_PENALTY,
  CORPORATION_RENAME_COOLDOWN_TURNS,
} from "@/lib/constants/corporations";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
} from "@/lib/currency/corporationCapital";
import { logWireEvent } from "@/lib/wireEvent";
import { formatFundsCompact } from "@/lib/utils/formatters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/rename
 * Rename a corporation. CEO only.
 * Cost: $500,000 (₳) from liquid capital + 25% of current marketing strength.
 * 48-turn cooldown between renames. Name must be unique (case-insensitive).
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/corporations/[id]/rename:${auth.user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, renameCorporationSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { name: newName } = parsed.data;
    const db = await getDb();

    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const authorization = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!authorization.ok) return authorization.response;

    // Same name — no-op
    if (corporation.name === newName) {
      return errorResponse(400, "New name is the same as the current name");
    }

    const gameState = await getGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 0;

    // Enforce cooldown
    const lastRenameTurn = corporation.lastRenameTurn ?? 0;
    const cooldownEnd = lastRenameTurn + CORPORATION_RENAME_COOLDOWN_TURNS;
    if (currentTurn < cooldownEnd) {
      const remaining = cooldownEnd - currentTurn;
      return errorResponse(
        400,
        `Rename on cooldown. ${remaining} turn${remaining === 1 ? "" : "s"} remaining.`
      );
    }

    // Check name uniqueness (case-insensitive), same pattern as corporation founding
    const escapedName = newName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nameTaken = await corporationsCollection(db).findOne(
      {
        _id: { $ne: corporation._id },
        name: { $regex: new RegExp(`^${escapedName}$`, "i") },
      },
      { projection: { _id: 1 } }
    );
    if (nameTaken) {
      return errorResponse(400, "A corporation with that name already exists");
    }

    // Check liquid capital covers the cost (₳ → corp home currency)
    const corpFxRate = await getCorpFxRate(db, corporation);
    const corpCapitalAnchor = corpLiquidCapitalToAnchor(
      corporation.liquidCapital,
      corporation,
      corpFxRate
    );
    if (corpCapitalAnchor < CORPORATION_RENAME_COST) {
      return errorResponse(
        400,
        `Insufficient liquid capital. Need ${CORPORATION_RENAME_COST.toLocaleString()} (₳), have ${Math.round(corpCapitalAnchor).toLocaleString()} (₳).`
      );
    }

    const costInCorpCurrency = anchorToCorpLiquidCapital(
      CORPORATION_RENAME_COST,
      corporation,
      corpFxRate
    );

    // Calculate MS penalty: 25% of current marketing strength
    const msPenalty = Math.round(corporation.marketingStrength * CORPORATION_RENAME_MS_PENALTY);

    const oldName = corporation.name;

    const renameFilter = {
      _id: corporation._id,
      name: oldName,
      ceoId: corporation.ceoId ?? null,
      lastRenameTurn: corporation.lastRenameTurn ?? null,
      ...(corporation.liquidCurrencyCode != null
        ? { liquidCurrencyCode: corporation.liquidCurrencyCode }
        : {
            $or: [
              { liquidCurrencyCode: { $exists: false } },
              { liquidCurrencyCode: { $type: "null" as const } },
            ],
          }),
      marketingStrength: corporation.marketingStrength,
      liquidCapital: { $gte: costInCorpCurrency },
      ...corporateDiscretionaryCashGuard(),
    };
    const renameUpdate = {
      $set: {
        name: newName,
        lastRenameTurn: currentTurn,
        updatedAt: new Date(),
      },
      $inc: {
        liquidCapital: -costInCorpCurrency,
        marketingStrength: -msPenalty,
      },
    };
    const renamed = authorization.directingParentId
      ? await writeParentBranding(
          db,
          auth.user,
          corporation._id,
          authorization.directingParentId,
          renameFilter,
          renameUpdate
        )
      : (await corporationsCollection(db).updateOne(renameFilter, renameUpdate)).matchedCount === 1;

    if (!renamed)
      return errorResponse(
        409,
        "Insufficient spendable corporate funds, or outstanding taxes and payables."
      );

    logWireEvent(
      "corporation_renamed",
      wireHeadlineCorpRenamed(oldName, newName, CORPORATION_RENAME_COST),
      { href: `/corporation/${corporation.sequentialId ?? corporation._id}` }
    );

    return NextResponse.json({
      success: true,
      oldName,
      newName,
      cost: CORPORATION_RENAME_COST,
      msPenalty,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// ── Wire headline helper ────────────────────────────────────────────────────

const CORP_RENAMED_TEMPLATES = [
  (oldName: string, newName: string, costLabel: string) =>
    `REBRAND: ${oldName} renames to ${newName} — ${costLabel} in rebranding costs`,
  (oldName: string, newName: string, _costLabel: string) =>
    `NEW IDENTITY: ${oldName} is now ${newName}`,
  (oldName: string, newName: string, costLabel: string) =>
    `CORPORATE REBRAND: ${oldName} becomes ${newName}, spending ${costLabel}`,
  (oldName: string, newName: string, _costLabel: string) =>
    `NAME CHANGE: ${oldName} rebrands as ${newName}`,
];

function wireHeadlineCorpRenamed(oldName: string, newName: string, cost: number): string {
  const costLabel = formatFundsCompact(Math.round(cost));
  const tpl = CORP_RENAMED_TEMPLATES[Math.floor(Math.random() * CORP_RENAMED_TEMPLATES.length)];
  return tpl(oldName, newName, costLabel);
}
