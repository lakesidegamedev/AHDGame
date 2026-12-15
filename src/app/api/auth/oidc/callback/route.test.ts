import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { cookieGet, findOneAndDelete, findUser, getDb, jwtVerify, issueUnifiedGameSession } =
  vi.hoisted(() => ({
    cookieGet: vi.fn(),
    findOneAndDelete: vi.fn(),
    findUser: vi.fn(),
    getDb: vi.fn(),
    jwtVerify: vi.fn(),
    issueUnifiedGameSession: vi.fn(),
  }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: cookieGet }),
}));
vi.mock("@/lib/mongodb", () => ({ getDb }));
vi.mock("@/lib/auth/unifiedGameSession", () => ({ issueUnifiedGameSession }));
vi.mock("jose", () => ({ createRemoteJWKSet: vi.fn(), jwtVerify }));

const callbackUrl = "https://game.example/api/auth/oidc/callback";
const issuer = "https://issuer.example/realms/accounts";
const state = "test-state";
const flowId = "test-flow";
const flowCookie = `ahd-oidc-flow-${createHash("sha256").update(state).digest("base64url")}`;
const newerStateHash = createHash("sha256").update("newer-state").digest("base64url");
const newerCookie = `ahd-oidc-flow-${newerStateHash}`;
const sourceId = "67af1607e8911bcd3744e0a5";
const issuerSubject = "issuer-subject";
const user = { username: "test-player" };

function callback(origin = callbackUrl) {
  return GET(new Request(`${origin}?code=authorization-code&state=${state}`));
}

function expectPrivateRedirect(response: Response, path: string) {
  expect(response.headers.get("location")).toBe(`https://game.example${path}`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

describe("GET /api/auth/oidc/callback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("UNIFIED_OIDC_ENABLED", "true");
    vi.stubEnv("UNIFIED_OIDC_ISSUER", issuer);
    vi.stubEnv("UNIFIED_OIDC_CLIENT_ID", "ahd-web");
    vi.stubEnv("UNIFIED_OIDC_CLIENT_SECRET", "test-secret");
    vi.stubEnv("UNIFIED_OIDC_REDIRECT_URI", callbackUrl);
    vi.stubEnv(
      "AHD_UNIFIED_COHORT_TARGETS",
      JSON.stringify({ [sourceId]: { userId: issuerSubject } })
    );
    const flows = { findOneAndDelete };
    const users = { findOne: findUser };
    getDb.mockResolvedValue({
      collection: vi.fn((name: string) => (name === "unifiedOidcFlows" ? flows : users)),
    });
    cookieGet.mockImplementation((name: string) => {
      if (name === flowCookie) return { value: flowId };
      if (name === newerCookie) return { value: "newer-flow" };
    });
    findOneAndDelete.mockResolvedValue({
      _id: flowId,
      state,
      nonce: "test-nonce",
      verifier: "test-verifier",
    });
    findUser.mockResolvedValue(user);
    jwtVerify.mockResolvedValue({ payload: { sub: issuerSubject, nonce: "test-nonce" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ id_token: "test-id-token" }))
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("preserves DB state and newer cookies when the flow cookie is absent", async () => {
    cookieGet.mockImplementation((name: string) =>
      name === newerCookie ? { value: "newer-flow" } : undefined
    );
    const res = await callback();
    expectPrivateRedirect(res, "/login?error=unified_state");
    expect(res.cookies.getAll()).toEqual([]);
    expect(getDb).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects the callback on an alternate host", async () => {
    const res = await callback("https://other.example/api/auth/oidc/callback");
    expectPrivateRedirect(res, "/login?error=unified_state");
    expect(cookieGet).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("requires the cookie value, state and expiry to match in one DB claim", async () => {
    cookieGet.mockReturnValue({ value: "wrong-flow" });
    findOneAndDelete.mockResolvedValue(null);
    const res = await callback();
    expect(findOneAndDelete).toHaveBeenCalledWith({
      _id: "wrong-flow",
      state,
      expiresAt: { $gt: expect.any(Date) },
    });
    expectPrivateRedirect(res, "/login?error=unified_state");
    expect(res.cookies.getAll()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("exchanges the code once and clears only the cookie for the claimed flow", async () => {
    const flow = { _id: flowId, state, nonce: "test-nonce", verifier: "test-verifier" };
    findOneAndDelete.mockReset().mockResolvedValueOnce(flow).mockResolvedValueOnce(null);
    const first = await callback();
    expectPrivateRedirect(first, "/");
    expect(first.cookies.getAll()).toMatchObject([
      { name: flowCookie, value: "", path: "/api/auth/oidc/callback", maxAge: 0 },
    ]);
    const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect((body as URLSearchParams).get("code_verifier")).toBe("test-verifier");
    expect(jwtVerify).toHaveBeenCalledWith("test-id-token", undefined, {
      issuer,
      audience: "ahd-web",
      requiredClaims: ["sub", "nonce", "exp", "iat"],
    });
    expect(issueUnifiedGameSession).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId, issuerSubject, user })
    );

    const replay = await callback();
    expectPrivateRedirect(replay, "/login?error=unified_state");
    expect(replay.cookies.getAll()).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(issueUnifiedGameSession).toHaveBeenCalledTimes(1);
  });

  it("retains the nonce check and clears the claimed cookie on failure", async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: issuerSubject, nonce: "wrong-nonce" } });
    const res = await callback();
    expectPrivateRedirect(res, "/login?error=unified_identity");
    expect(res.cookies.getAll().map(({ name }) => name)).toEqual([flowCookie]);
    expect(findUser).not.toHaveBeenCalled();
    expect(issueUnifiedGameSession).not.toHaveBeenCalled();
  });

  it("clears the claimed cookie when the issuer refuses the exchange", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 400 }));
    const res = await callback();
    expectPrivateRedirect(res, "/login?error=unified_exchange");
    expect(res.cookies.getAll().map(({ name }) => name)).toEqual([flowCookie]);
    expect(jwtVerify).not.toHaveBeenCalled();
  });

  it("keeps unavailable redirects private", async () => {
    vi.stubEnv("UNIFIED_OIDC_ENABLED", "false");
    expectPrivateRedirect(await callback(), "/login?error=unified_unavailable");
  });
});
