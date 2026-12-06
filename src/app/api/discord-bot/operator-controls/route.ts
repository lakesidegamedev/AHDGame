import { requireBotToken } from "@/lib/api/requireBotToken";
import { z } from "zod";
import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import {
  featureGateSchema,
  readFeatureGates,
  changeFeatureGate,
} from "@/lib/api/commands/admin/feature-gates/handlers";
import {
  marketSettingsSchema,
  readMarketSettings,
  changeMarketSettings,
} from "@/lib/api/commands/admin/config/market/handlers";
import {
  corporationCapitalSchema,
  readCorporationCapital,
  changeCorporationCapital,
} from "@/lib/api/commands/admin/corporations/capital/handlers";

// Each surface uses the same validation, transitions and audit as the admin page.
const surfaces = {
  features: { input: featureGateSchema, read: readFeatureGates, write: changeFeatureGate },
  market: {
    input: marketSettingsSchema.strict(),
    read: readMarketSettings,
    write: changeMarketSettings,
  },
  corporations: {
    input: corporationCapitalSchema,
    read: readCorporationCapital,
    write: changeCorporationCapital,
  },
};
const operation = z
  .object({
    surface: z.enum(["features", "market", "corporations"]),
    change: z.record(z.string(), z.unknown()),
  })
  .strict();
const route = "/api/discord-bot/operator-controls";
const noCache = { headers: { "Cache-Control": "private, no-store" } };

export async function GET(request: Request) {
  if (!requireBotToken(request, "keir-controls")) return errorResponse(403, "Forbidden");
  try {
    const tools = await Promise.all(
      Object.entries(surfaces).map(async ([name, surface]) => ({
        name,
        inputSchema: z.toJSONSchema(surface.input, { io: "input", unrepresentable: "any" }),
        state: await (await surface.read()).json(),
      }))
    );
    return NextResponse.json({ tools }, noCache);
  } catch (error) {
    return handleRouteError(error, { request, route });
  }
}

export async function POST(request: Request) {
  if (!requireBotToken(request, "keir-controls")) return errorResponse(403, "Forbidden");
  const actor = request.headers.get("x-discord-operator") ?? "";
  const origin = request.headers.get("x-discord-request") ?? "";
  if (!/^\d{17,20}$/.test(actor) || !/^\d{17,20}$/.test(origin))
    return errorResponse(400, "A Discord operator and request are required");
  try {
    const parsed = await parseJsonBody(request, operation);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const surface = surfaces[parsed.data.surface];
    const command = surface.input.safeParse(parsed.data.change);
    if (!command.success || !Object.keys(parsed.data.change).length)
      return errorResponse(400, "Unknown or invalid game control");
    const inner = new Request(request.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command.data),
    });
    return await surface.write(inner, `Keir for Discord ${actor} (request ${origin})`);
  } catch (error) {
    return handleRouteError(error, { request, route });
  }
}
