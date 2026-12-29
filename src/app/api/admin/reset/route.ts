import { supportsNoStartingParties } from "@/lib/admin/startingPartiesPresets";
import { NextResponse } from "next/server";
import { clearAuthCookie } from "@/lib/auth";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import type { BootstrapMode } from "@/lib/admin/bootstrapGameWorld";
import { resetAndBootstrapGameWorld } from "@/lib/admin/resetAndBootstrapGameWorld";
import { isKnownPreset } from "@/lib/seeds/presetSelector";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { resolveOpenCountries } from "@/lib/world/openCountries";
import { eraReadiness } from "@/lib/world/eraReadiness";
import { RESET_DATE_MAX_YEAR, RESET_DATE_MIN_YEAR } from "@/lib/admin/resetStartDate";

const resetSchema = z.object({
  bootstrap: z.boolean().optional(),
  mode: z.enum(["vacant", "historical"]).optional(),
  startingParties: z.enum(["default", "none", "no-npps"]).optional(),
  rpMode: z.boolean().optional(),
  regionMode: z.enum(["full", "rp"]).optional(),
  /** Countries players may join in this world. Omit for the era's default. */
  openCountries: z.array(z.string()).max(60).optional(),
  skipRegionalCouncil: z.boolean().optional(),
  /**
   * Start the world in a live pre-iteration "founding" phase (chambers vacant +
   * cycle-0 founding election seats every political nation; date pinned to the
   * era start until it completes). Only honored on a full bootstrap reset.
   *
   * OMIT to get the preset's intended default (1953-default founds; every other
   * preset does not — see `presetDefaultsToFoundingPhase`). `true` forces it on
   * for any historical bootstrap, `false` forces it off.
   */
  preIteration: z.boolean().optional(),
  /** Set after the administrator was told why this era is unfinished. */
  confirmUnfinishedEra: z.boolean().optional(),
  iteration: z
    .object({
      type: z.enum(["Alpha", "Beta", "Iteration"]),
      number: z.number(),
    })
    .optional(),
  startDate: z
    .object({
      year: z.number().int().min(RESET_DATE_MIN_YEAR).max(RESET_DATE_MAX_YEAR),
      week: z.number().int().min(1).max(48),
    })
    .optional(),
});

/** Why this choice of open countries is refused, or null when the world can start with it. */
function openCountriesRefusal(
  preset: string,
  regionMode: "full" | "rp",
  requested: string[] | undefined
): string | null {
  try {
    resolveOpenCountries(preset, regionMode, requested);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Those countries cannot be opened";
  }
}

/** Why this start is refused, or null when the era is finished or was confirmed. */
function unfinishedEraRefusal(preset: string, confirmed: boolean | undefined): string | null {
  const { reason } = eraReadiness(preset);
  if (!reason || confirmed === true) return null;
  return `${reason} Confirm the unfinished era to start it anyway.`;
}

/**
 * Resolve the caller's founding-phase intent, preserving the difference between
 * "not specified" and "explicitly off".
 *
 * Returning `undefined` lets `resetAndBootstrapGameWorld` apply the preset
 * default, which is what makes the plain admin "Reset + Historical Bootstrap"
 * button (which sends no `preIteration` key at all) produce a working founding
 * phase on a 1953 world. The body flag wins over the query string; the
 * orchestrator still refuses to found a `seedOnly` / vacant reset, so this
 * function does not repeat that guard.
 */
function resolvePreIterationOption(
  body: { preIteration?: boolean },
  searchParams: URLSearchParams
): boolean | undefined {
  if (typeof body.preIteration === "boolean") return body.preIteration;
  const query = searchParams.get("preIteration");
  if (query === null) return undefined;
  return query === "1" || query === "true";
}

export async function POST(request: Request) {
  const { searchParams } = new URL(request.url);

  if (searchParams.get("stream") === "1") {
    return handleStreamingReset(request, searchParams);
  }

  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const deleteProfiles = searchParams.get("deleteProfiles") === "true";
    const preset = searchParams.get("preset") ?? DEFAULT_SEED_PRESET;
    const bootstrapFromQuery = searchParams.get("bootstrap") === "true";

    if (!isKnownPreset(preset)) {
      return errorResponse(
        400,
        `Unknown preset "${preset}". Valid presets: 1953-default, 1979-default, 1991-default, 1999-default, 2007-default, 2019-default, 2023-default, 2027-default, empty, 2019-no-parties`
      );
    }

    const parsed = await parseJsonBody(request, resetSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;
    if (body.startingParties === "none" && !supportsNoStartingParties(preset)) {
      return errorResponse(400, "No starting parties is not available for this preset");
    }
    if (body.startingParties === "no-npps" && preset !== "2027-default")
      return errorResponse(400, "No NPPs is available for the 2027 preset");
    const bootstrap = body.bootstrap === true || bootstrapFromQuery;
    const mode: BootstrapMode = body.mode === "vacant" ? "vacant" : "historical";
    const regionMode: "full" | "rp" =
      body.regionMode === "rp" || body.rpMode === true ? "rp" : "full";
    if (regionMode === "rp" && preset !== "2027-default") {
      return errorResponse(400, "RP mode is available only for the 2027-default preset");
    }
    const refusal = unfinishedEraRefusal(preset, body.confirmUnfinishedEra);
    if (refusal) return errorResponse(409, refusal);
    const closed = openCountriesRefusal(preset, regionMode, body.openCountries);
    if (closed) return errorResponse(400, closed);
    const skipRegionalCouncil = body.skipRegionalCouncil === true;
    const iteration = body.iteration;
    const startDate = body.startDate;
    // Founding phase only makes sense on a full historical bootstrap: it seeds
    // chambers vacant and relies on the ensure* battery (bootstrap-only) to
    // spawn the founding races. `resetAndBootstrapGameWorld` enforces that and
    // fills in the preset default when this is undefined.
    const preIteration = resolvePreIterationOption(body, searchParams);

    const db = await getDb();
    const { reset, logs, status, readiness } = await resetAndBootstrapGameWorld({
      db,
      mode: bootstrap ? mode : "historical",
      preset,
      startingParties: body.startingParties,
      regionMode,
      openCountries: body.openCountries,
      skipRegionalCouncil,
      resetReference: true,
      deleteProfiles,
      seedOnly: !bootstrap,
      adminUsername: admin.username,
      iteration,
      startDate,
      preIteration,
    });

    if (deleteProfiles) {
      await clearAuthCookie("admin_reset:delete_profiles");
    }

    return NextResponse.json({
      ...reset,
      resetStatus: status,
      readiness,
      bootstrap,
      bootstrapMode: bootstrap ? mode : null,
      regionMode,
      startingParties: body.startingParties ?? (preset === "2019-no-parties" ? "none" : "default"),
      logs,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

async function handleStreamingReset(
  request: Request,
  searchParams: URLSearchParams
): Promise<Response> {
  const encoder = new TextEncoder();

  const auth = await requireAdmin();
  if (!auth.ok) {
    const status = auth.response.status;
    const message = status === 403 ? "Forbidden" : "Unauthorized";
    return new Response(`data: ${JSON.stringify({ type: "error", message })}\n\n`, {
      status,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  const parsed = await parseJsonBody(request, resetSchema);
  if (!parsed.success) {
    return new Response(`data: ${JSON.stringify({ type: "error", message: parsed.error })}\n\n`, {
      status: parsed.status,
      headers: { "Content-Type": "text/event-stream" },
    });
  }
  const body = parsed.data;

  const deleteProfiles = searchParams.get("deleteProfiles") === "true";
  const preset = searchParams.get("preset") ?? DEFAULT_SEED_PRESET;
  const bootstrapFromQuery = searchParams.get("bootstrap") === "true";
  const bootstrap = body.bootstrap === true || bootstrapFromQuery;
  const mode: BootstrapMode = body.mode === "vacant" ? "vacant" : "historical";
  const regionMode: "full" | "rp" =
    body.regionMode === "rp" || body.rpMode === true ? "rp" : "full";
  const skipRegionalCouncil = body.skipRegionalCouncil === true;
  const iteration = body.iteration;
  const startDate = body.startDate;
  const preIteration = resolvePreIterationOption(body, searchParams);

  if (!isKnownPreset(preset)) {
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: `Unknown preset "${preset}"` })}\n\n`,
      { status: 400, headers: { "Content-Type": "text/event-stream" } }
    );
  }

  if (body.startingParties === "none" && !supportsNoStartingParties(preset)) {
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: "No starting parties is not available for this preset" })}\n\n`,
      { status: 400, headers: { "Content-Type": "text/event-stream" } }
    );
  }

  if (body.startingParties === "no-npps" && preset !== "2027-default")
    return errorResponse(400, "No NPPs is available for the 2027 preset");
  if (regionMode === "rp" && preset !== "2027-default") {
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: "RP mode is available only for the 2027-default preset" })}\n\n`,
      { status: 400, headers: { "Content-Type": "text/event-stream" } }
    );
  }
  const refusal = unfinishedEraRefusal(preset, body.confirmUnfinishedEra);
  if (refusal) return errorResponse(409, refusal);
  const closed = openCountriesRefusal(preset, regionMode, body.openCountries);
  if (closed) return errorResponse(400, closed);
  const { admin } = auth;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: object) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // Client disconnected mid-stream; the reset itself keeps running.
        }
      };

      try {
        const db = await getDb();

        const { reset, logs, status, readiness } = await resetAndBootstrapGameWorld({
          db,
          mode: bootstrap ? mode : "historical",
          preset,
          startingParties: body.startingParties,
          regionMode,
          openCountries: body.openCountries,
          skipRegionalCouncil,
          resetReference: true,
          deleteProfiles,
          seedOnly: !bootstrap,
          adminUsername: admin.username,
          iteration,
          startDate,
          preIteration,
          log: (msg: string) => send({ type: "log", message: msg }),
        });

        if (deleteProfiles) {
          await clearAuthCookie("admin_reset:delete_profiles");
        }

        send({
          type: "done",
          data: {
            ...reset,
            resetStatus: status,
            readiness,
            bootstrap,
            bootstrapMode: bootstrap ? mode : null,
            regionMode,
            startingParties:
              body.startingParties ?? (preset === "2019-no-parties" ? "none" : "default"),
            logs,
          },
        });
      } catch (error) {
        send({
          type: "error",
          message: error instanceof Error ? error.message : "Reset failed",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
