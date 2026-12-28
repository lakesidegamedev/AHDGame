import { NextResponse } from "next/server";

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

function readEnvFlag(name: string): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "on";
}

export async function GET(): Promise<NextResponse<ClientFlagsResponse>> {
  const payload: ClientFlagsResponse = {
    version: 1,
    features: {
      world: {
        enabled: readEnvFlag("CLIENT_WORLD_ENABLED"),
        url: WORLD_URL,
        label: "World Divided",
      },
      sandbox: {
        enabled: readEnvFlag("CLIENT_SANDBOX_ENABLED"),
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
