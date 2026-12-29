/**
 * POST /api/corporations/[id]/group/restructure
 * Parent-CEO restructuring commands: merge subsidiaries (stock-for-stock or
 * cash buyout), move sectors bidirectionally, change subsidiary specialization,
 * or formalize a majority-controlled subsidiary directly from the Group page.
 */
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { recordAudit } from "@/lib/audit/recordAudit";
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { formalizeSubsidiary } from "@/lib/corporations/subsidiaries/commands/formalizeSubsidiary";
import {
  changeSubsidiaryFocus,
  startGroupMerge,
  startGroupSectorTransfer,
} from "@/lib/corporations/subsidiaries/commands/groupRestructuring";
import {
  cancelGroupMerge,
  cancelGroupSectorTransfer,
  expediteGroupMerge,
} from "@/lib/corporations/subsidiaries/commands/groupMergeLifecycle";
import {
  GROUP_MERGE_BANK_EXTRA_TURNS,
  GROUP_MERGE_BASE_TURNS,
  GROUP_MERGE_MIN_TURNS,
} from "@/lib/corporations/subsidiaries/rules/restructuring";

const objectIdStr = z.string().regex(/^[a-f0-9]{24}$/i);
const sectorTypeEnum = z.enum(OPERATING_SECTOR_TYPES);
const maxMergeTurns = GROUP_MERGE_BASE_TURNS + GROUP_MERGE_BANK_EXTRA_TURNS;

const restructureSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("merge"),
      fromCorpId: objectIdStr,
      toCorpId: objectIdStr,
      dealMode: z.enum(["stock", "cash"]),
      targetTurns: z.number().int().min(GROUP_MERGE_MIN_TURNS).max(maxMergeTurns).optional(),
      design: z
        .object({
          name: z.string().trim().min(2).max(80),
          isPrivate: z.boolean(),
          tickerSymbol: z.string().trim().max(6).nullable().optional(),
          brandColor: z.string().trim().max(24).optional(),
          primaryType: sectorTypeEnum,
          secondaryType: sectorTypeEnum.nullable(),
          ceoSource: z.enum(["to", "from"]),
          dividendFloorPct: z.number().finite().min(0).max(90),
          directiveSource: z.enum(["to", "from"]),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancel_transfer"),
      transitionId: z.string().trim().min(1).max(80),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancel_merge"),
      transitionId: z.string().trim().min(1).max(80),
    })
    .strict(),
  z
    .object({
      action: z.literal("expedite_merge"),
      transitionId: z.string().trim().min(1).max(80),
      targetTotalTurns: z
        .number()
        .int()
        .min(GROUP_MERGE_MIN_TURNS)
        .max(maxMergeTurns - 1),
    })
    .strict(),
  z
    .object({
      action: z.literal("transfer"),
      fromCorpId: objectIdStr,
      toCorpId: objectIdStr,
      sectorIds: z.array(objectIdStr).min(1).max(60),
    })
    .strict(),
  z
    .object({
      action: z.literal("focus"),
      targetCorpId: objectIdStr,
      primaryType: sectorTypeEnum,
      secondaryType: sectorTypeEnum.nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("formalize"),
      targetCorpId: objectIdStr,
    })
    .strict(),
]);

type Context = { params: Promise<{ id: string }> };

function auditGroupAction(action: string, subjectId: string, meta?: Record<string, unknown>) {
  recordAudit({
    source: "api",
    action,
    category: "corp",
    subject: { type: "corporation", id: subjectId },
    outcome: "ok",
    ...(meta ? { meta } : {}),
  });
}

export async function POST(request: Request, { params }: Context) {
  try {
    const origin = assertSameOrigin(request);
    if (origin) return origin;
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit("group-restructure:" + auth.user.userId, 20, 60_000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);

    const parsed = await parseJsonBody(request, restructureSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const paused = await requireCorporationActionsEnabled(db);
    if (paused) return errorResponse(409, "Corporation actions are currently paused.");

    const { id } = await params;
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;

    const parent = resolved.corporation;
    const parentHex = parent._id.toString();
    const gameState = await getGameStateCore(db);
    const turn = gameState?.currentTurn ?? 0;
    const now = new Date();
    const actor = {
      userId: auth.user.userId,
      activeCharacterId: auth.user.activeCharacterId ?? null,
    };

    const data = parsed.data;
    if (data.action === "merge") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      let mergeMeta: Record<string, unknown> | undefined;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const [current, state] = await Promise.all([
          // full-read(corporations): passed to group-restructuring helper reading full corporation state
          corporationsCollection(tx).findOne({ _id: parent._id }),
          getGameStateCore(tx),
        ]);
        if (!current || !state || state.currentTurn !== turn) {
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        }
        const res = await startGroupMerge(tx, {
          parent: current,
          fromCorpId: data.fromCorpId,
          toCorpId: data.toCorpId,
          dealMode: data.dealMode,
          targetTurns: data.targetTurns,
          design: data.design as Parameters<typeof startGroupMerge>[1]["design"],
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        mergeMeta = {
          fromCorpId: data.fromCorpId,
          toCorpId: data.toCorpId,
          dealMode: data.dealMode,
          targetTurns: data.targetTurns ?? null,
          endsTurn: res.endsTurn,
          ...(res.bondsMatured
            ? { bondsMatured: res.bondsMatured, bondPayoffAnchor: res.bondPayoffAnchor ?? 0 }
            : {}),
        };
        return NextResponse.json({
          ok: true,
          transitionId: res.transitionId,
          endsTurn: res.endsTurn,
          ...(res.bondsMatured
            ? { bondsMatured: res.bondsMatured, bondPayoffAnchor: res.bondPayoffAnchor ?? 0 }
            : {}),
        });
      });
      if (result.ok) auditGroupAction("corp.group.merge_started", parentHex, mergeMeta);
      return result;
    }

    if (data.action === "cancel_transfer") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const current = await corporationsCollection(tx).findOne(
          { _id: parent._id },
          {
            projection: {
              _id: 1,
              userId: 1,
              ceoId: 1,
              ceoType: 1,
              ceoVacant: 1,
              caretakerCeo: 1,
              countryOwnerId: 1,
              subsidiaryFormalizedAtTurn: 1,
              pendingGroupTransitions: 1,
            },
          }
        );
        const state = await getGameStateCore(tx);
        if (!current || !state || state.currentTurn !== turn)
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        const res = await cancelGroupSectorTransfer(tx, {
          parent: current,
          transitionId: data.transitionId,
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        return NextResponse.json(res);
      });
      if (result.ok)
        auditGroupAction("corp.group.transfer_cancelled", parentHex, {
          transitionId: data.transitionId,
        });
      return result;
    }

    if (data.action === "cancel_merge") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      let cancelMeta: Record<string, unknown> | undefined;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const [current, state] = await Promise.all([
          // full-read(corporations): passed to group-restructuring helper reading full corporation state
          corporationsCollection(tx).findOne({ _id: parent._id }),
          getGameStateCore(tx),
        ]);
        if (!current || !state || state.currentTurn !== turn) {
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        }
        const res = await cancelGroupMerge(tx, {
          parent: current,
          transitionId: data.transitionId,
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        cancelMeta = {
          transitionId: data.transitionId,
          refundAnchor: res.refundAnchor,
          unspentTurns: res.unspentTurns,
          elapsedTurns: res.elapsedTurns,
        };
        return NextResponse.json({
          ok: true,
          refundAnchor: res.refundAnchor,
          refundLocal: res.refundLocal,
          unspentTurns: res.unspentTurns,
          elapsedTurns: res.elapsedTurns,
          buyoutRetained: res.buyoutRetained,
        });
      });
      if (result.ok) auditGroupAction("corp.group.merge_cancelled", parentHex, cancelMeta);
      return result;
    }

    if (data.action === "expedite_merge") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      let expediteMeta: Record<string, unknown> | undefined;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const [current, state] = await Promise.all([
          // full-read(corporations): passed to group-restructuring helper reading full corporation state
          corporationsCollection(tx).findOne({ _id: parent._id }),
          getGameStateCore(tx),
        ]);
        if (!current || !state || state.currentTurn !== turn) {
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        }
        const res = await expediteGroupMerge(tx, {
          parent: current,
          transitionId: data.transitionId,
          targetTotalTurns: data.targetTotalTurns,
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        expediteMeta = {
          transitionId: data.transitionId,
          endsTurn: res.endsTurn,
          totalTurns: res.totalTurns,
          turnsSaved: res.turnsSaved,
          extraAdvisoryAnchor: res.extraAdvisoryAnchor,
        };
        return NextResponse.json({
          ok: true,
          endsTurn: res.endsTurn,
          totalTurns: res.totalTurns,
          turnsSaved: res.turnsSaved,
          extraAdvisoryAnchor: res.extraAdvisoryAnchor,
          advisoryPerTurnAnchor: res.advisoryPerTurnAnchor,
        });
      });
      if (result.ok) auditGroupAction("corp.group.merge_expedited", parentHex, expediteMeta);
      return result;
    }

    if (data.action === "transfer") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      let transferMeta: Record<string, unknown> | undefined;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const [current, state] = await Promise.all([
          // full-read(corporations): passed to group-restructuring helper reading full corporation state
          corporationsCollection(tx).findOne({ _id: parent._id }),
          getGameStateCore(tx),
        ]);
        if (!current || !state || state.currentTurn !== turn) {
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        }
        const res = await startGroupSectorTransfer(tx, {
          parent: current,
          fromCorpId: data.fromCorpId,
          toCorpId: data.toCorpId,
          sectorIds: data.sectorIds,
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        transferMeta = {
          fromCorpId: data.fromCorpId,
          toCorpId: data.toCorpId,
          sectorCount: data.sectorIds.length,
          endsTurn: res.endsTurn,
        };
        return NextResponse.json({
          ok: true,
          transitionId: res.transitionId,
          endsTurn: res.endsTurn,
        });
      });
      if (result.ok) auditGroupAction("corp.group.transfer_started", parentHex, transferMeta);
      return result;
    }

    if (data.action === "focus") {
      if (!gameState) return errorResponse(409, "Cannot confirm current turn.");
      const turnGuard = await rejectDuringTurn(db);
      if (turnGuard) return turnGuard;
      const result = await withAtomicEconomicCommand(db, async (tx) => {
        const [current, state] = await Promise.all([
          // full-read(corporations): passed to group-restructuring helper reading full corporation state
          corporationsCollection(tx).findOne({ _id: parent._id }),
          getGameStateCore(tx),
        ]);
        if (!current || !state || state.currentTurn !== turn) {
          return errorResponse(409, "The company or turn changed. Refresh and try again.");
        }
        const res = await changeSubsidiaryFocus(tx, {
          parent: current,
          targetCorpId: data.targetCorpId,
          primaryType: data.primaryType as Parameters<
            typeof changeSubsidiaryFocus
          >[1]["primaryType"],
          secondaryType: data.secondaryType as Parameters<
            typeof changeSubsidiaryFocus
          >[1]["secondaryType"],
          actor,
          turn,
          now,
        });
        if (!res.ok) return errorResponse(res.status, res.error);
        return NextResponse.json({ ok: true, cooldownUntilTurn: res.cooldownUntilTurn });
      });
      if (result.ok) {
        auditGroupAction("corp.group.focus_changed", data.targetCorpId, {
          primaryType: data.primaryType,
          secondaryType: data.secondaryType,
        });
      }
      return result;
    }

    // full-read(corporations): formalizing a subsidiary checks shareholders, voting control, and parent eligibility on the full document.
    const target = await corporationsCollection(db).findOne({
      _id: new ObjectId(data.targetCorpId),
    });
    if (!target) return errorResponse(404, "Subsidiary not found.");
    const formalized = await formalizeSubsidiary(db, {
      parent,
      target,
      callerUserId: new ObjectId(auth.user.userId),
      callerCharacterId: auth.user.activeCharacterId ?? null,
      turn,
      now,
    });
    if (!formalized.ok) return errorResponse(formalized.status, formalized.error);
    auditGroupAction("corp.group.formalized", target._id.toString());
    return NextResponse.json({
      ok: true,
      subsidiaryFormalizedAtTurn: formalized.subsidiaryFormalizedAtTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
