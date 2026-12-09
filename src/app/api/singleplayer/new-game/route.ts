import { NextResponse } from "next/server";
import { z } from "zod";
import { NPP_AUTONOMY_LEVELS } from "@/lib/nppAutonomy/levels";
import { getDb } from "@/lib/mongodb";
import { requireSingleplayer } from "@/lib/api/requireSingleplayer";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { resetAndBootstrapGameWorld } from "@/lib/admin/resetAndBootstrapGameWorld";
import { isKnownPreset } from "@/lib/seeds/presetSelector";
import { checkSeedContract } from "@/lib/seeds/contract/checkSeedContract";
import { unreadyEraMessage } from "@/lib/singleplayer/unreadyEra";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import {
  applyStartupRepairsAfterReset,
  ensureSingleplayerUser,
  setSingleplayerConfig,
} from "@/lib/singleplayerServer";
import type { SingleplayerDifficulty, SingleplayerMode } from "@/lib/db/types/gameState";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const bodySchema = z.object({
  preset: z.string().min(1).optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
  mode: z
    .enum(["normal", "head-of-state", "worldsim"] satisfies [
      SingleplayerMode,
      ...SingleplayerMode[],
    ])
    .default("normal"),
  difficulty: z
    .enum(["easy", "normal", "hard"] satisfies [
      SingleplayerDifficulty,
      ...SingleplayerDifficulty[],
    ])
    .default("normal"),
  autonomyLevel: z
    .enum(NPP_AUTONOMY_LEVELS)
    // A request that omits the level gets v6 (NPP engine 6), the default for new
    // local worlds since 2026-10-14. Clients send the level they show explicitly.
    .default("v6"),
  featureFlags: z.record(z.string(), z.boolean()).optional(),
});

/**
 * Starts a fresh world. This is the admin reset with the choices a local
 * player would always make: wipe the previous character so the new game is
 * actually new, keep the account (it is an admin account, which the reset
 * preserves), then make sure the account still exists afterwards.
 *
 * Long-running: a full bootstrap is tens of seconds on a laptop. The
 * /singleplayer screen shows progress off the returned log lines.
 */
export async function POST(request: Request) {
  const denied = requireSingleplayer(request);
  if (denied) return denied;

  try {
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;
    const preset = body.preset ?? DEFAULT_SEED_PRESET;
    if (!isKnownPreset(preset)) {
      return errorResponse(400, `Unknown preset "${preset}"`);
    }

    if (checkSeedContract(preset).length > 0) return errorResponse(400, unreadyEraMessage(preset));

    const db = await getDb();
    await ensureSingleplayerUser(db, body.displayName);

    const logs: string[] = [];
    const { reset } = await resetAndBootstrapGameWorld({
      db,
      preset,
      deleteProfiles: true,
      skipDiagnostic: true,
      recordRunLog: false,
      log: (line) => logs.push(line),
    });

    await applyStartupRepairsAfterReset(db, (line) => logs.push(line));
    await ensureSingleplayerUser(db, body.displayName);
    const config = await setSingleplayerConfig(db, {
      mode: body.mode,
      difficulty: body.difficulty,
      nppAutonomyLevel: body.autonomyLevel,
      featureFlags: body.featureFlags,
      permanentHeadOfState: body.mode === "head-of-state",
      guide: {},
    });

    return NextResponse.json({ ok: true, preset, mode: body.mode, config, reset, logs });
  } catch (error) {
    return handleRouteError(error);
  }
}
