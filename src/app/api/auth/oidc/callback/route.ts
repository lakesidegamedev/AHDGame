import { createHash } from "node:crypto";
import { getBaseUrl } from "@/lib/utils/network";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { issueUnifiedGameSession } from "@/lib/auth/unifiedGameSession";
import { getDb } from "@/lib/mongodb";
import { authConfig } from "@/lib/config/auth";
import { handleRouteError } from "@/lib/api/errors";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { unifiedOidcFlowsCollection } from "@/lib/db/repositories/unifiedOidcFlows";

const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function cohortSourceForSubject(subject: string): string | null {
  try {
    const values = Object.entries(JSON.parse(authConfig.unifiedCohortTargets() ?? "{}")) as [
      string,
      { userId?: string },
    ][];
    return values.find(([, target]) => target.userId === subject)?.[0] ?? null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const issuer = authConfig.unifiedOidcIssuer();
  const clientId = authConfig.unifiedOidcClientId();
  const clientSecret = authConfig.unifiedOidcClientSecret();
  const redirectUri = authConfig.unifiedOidcRedirectUri();
  if (
    !authConfig.unifiedOidcEnabled() ||
    !issuer ||
    !clientId ||
    !clientSecret ||
    !redirectUri ||
    !URL.canParse(redirectUri)
  ) {
    return NextResponse.redirect(new URL("/login?error=unified_unavailable", getBaseUrl(request)), {
      headers: privateHeaders,
    });
  }
  const callbackUrl = new URL(redirectUri);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const requestHost = request.headers.get("host") ?? url.host;
  const redirect = (path: string) =>
    NextResponse.redirect(new URL(path, callbackUrl), { headers: privateHeaders });
  if (!code || !state || requestHost.toLowerCase() !== callbackUrl.host) {
    return redirect("/login?error=unified_state");
  }

  const stateHash = createHash("sha256").update(state).digest("base64url");
  const cookieName = `ahd-oidc-flow-${stateHash}`;
  let claimed = false;
  const finish = (response: NextResponse) => {
    if (claimed) {
      response.cookies.set(cookieName, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: callbackUrl.protocol === "https:",
        path: callbackUrl.pathname,
        maxAge: 0,
      });
    }
    return response;
  };

  try {
    const cookieStore = await cookies();
    const flowId = cookieStore.get(cookieName)?.value;
    if (!flowId) return redirect("/login?error=unified_state");

    const db = await getDb();
    const flow = await unifiedOidcFlowsCollection<{
      _id: string;
      state: string;
      nonce: string;
      verifier: string;
      expiresAt: Date;
    }>(db).findOneAndDelete({ _id: flowId, state, expiresAt: { $gt: new Date() } });
    if (!flow) return redirect("/login?error=unified_state");
    claimed = true;

    const tokenResponse = await fetch(`${issuer}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: flow.verifier,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!tokenResponse.ok) return finish(redirect("/login?error=unified_exchange"));
    const tokens = (await tokenResponse.json()) as { id_token?: string };
    if (!tokens.id_token) return finish(redirect("/login?error=unified_exchange"));
    const jwks = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer,
      audience: clientId,
      requiredClaims: ["sub", "nonce", "exp", "iat"],
    });
    if (payload.nonce !== flow.nonce || typeof payload.sub !== "string") {
      return finish(redirect("/login?error=unified_identity"));
    }
    const sourceId = cohortSourceForSubject(payload.sub);
    if (!sourceId || !ObjectId.isValid(sourceId)) {
      return finish(redirect("/login?error=unified_cohort"));
    }
    const user = await usersCollection<Document>(db).findOne({
      _id: new ObjectId(sourceId),
      "authMigrationFence.canonicalAccountId": { $exists: true },
      isBanned: { $ne: true },
    });
    if (!user) return finish(redirect("/login?error=unified_identity"));
    await issueUnifiedGameSession({ db, cookieStore, sourceId, issuerSubject: payload.sub, user });
    return finish(redirect("/"));
  } catch (error) {
    const response = handleRouteError(error, { route: "/api/auth/oidc/callback" });
    for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return finish(response);
  }
}
