import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { authConfig } from "@/lib/config/auth";
import { handleRouteError } from "@/lib/api/errors";
import { unifiedOidcFlowsCollection } from "@/lib/db/repositories/unifiedOidcFlows";

const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request) {
  if (!authConfig.unifiedOidcEnabled()) {
    return new NextResponse(null, { status: 404, headers: privateHeaders });
  }
  const issuer = authConfig.unifiedOidcIssuer();
  const clientId = authConfig.unifiedOidcClientId();
  const redirectUri = authConfig.unifiedOidcRedirectUri();
  if (!issuer || !clientId || !redirectUri || !URL.canParse(redirectUri)) {
    return new NextResponse(null, { status: 503, headers: privateHeaders });
  }

  const callbackUrl = new URL(redirectUri);
  const requestUrl = new URL(request.url);
  const requestHost = request.headers.get("host") ?? requestUrl.host;
  if (requestHost.toLowerCase() !== callbackUrl.host) {
    return NextResponse.redirect(new URL("/api/auth/oidc/login", callbackUrl), {
      headers: privateHeaders,
    });
  }

  try {
    const flowId = randomUUID();
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const maxAge = 5 * 60;
    const expiresAt = new Date(Date.now() + maxAge * 1000);
    const url = new URL(`${issuer}/protocol/openid-connect/auth`);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid profile email",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();

    const db = await getDb();
    const flows = unifiedOidcFlowsCollection<{
      _id: string;
      state: string;
      nonce: string;
      verifier: string;
      expiresAt: Date;
    }>(db);
    await flows.insertOne({ _id: flowId, state, nonce, verifier, expiresAt });
    await flows.createIndex({ state: 1 }, { unique: true });
    await flows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

    const response = NextResponse.redirect(url, { headers: privateHeaders });
    const stateHash = createHash("sha256").update(state).digest("base64url");
    response.cookies.set(`ahd-oidc-flow-${stateHash}`, flowId, {
      httpOnly: true,
      sameSite: "lax",
      secure: callbackUrl.protocol === "https:",
      path: callbackUrl.pathname,
      maxAge,
    });
    return response;
  } catch (error) {
    const response = handleRouteError(error, { route: "/api/auth/oidc/login" });
    for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return response;
  }
}
