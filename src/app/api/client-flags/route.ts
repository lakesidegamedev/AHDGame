import { NextResponse } from "next/server";
import { readEnv } from "@/lib/config/read";

export const dynamic = "force-dynamic";

const WORLD_URL = "https://world.ahousedividedgame.com";
const SANDBOX_URL = "https://sandbox.ahousedividedgame.com";

export interface ClientFeatureFlag {
  enabled: boolean;
  url: string;
  label: string;
}

export interface ClientFlagsResponse {
  version: 1;
  features: {
    world: ClientFeatureFlag;
    sandbox: ClientFeatureFlag;
  };
}

function readFlag(name: string, fallback: boolean): boolean {
  const raw = readEnv(name)?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "true" || raw === "1" || raw === "on";
}

export async function GET(): Promise<NextResponse<ClientFlagsResponse>> {
  const payload: ClientFlagsResponse = {
    version: 1,
    features: {
      world: {
        enabled: readFlag("CLIENT_WORLD_ENABLED", true),
        url: WORLD_URL,
        label: "World Divided",
      },
      sandbox: {
        enabled: readFlag("CLIENT_SANDBOX_ENABLED", false),
        url: SANDBOX_URL,
        label: "Sandbox",
      },
    },
  };

  return NextResponse.json(payload, {
    headers: {
      "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    },
  });
}
