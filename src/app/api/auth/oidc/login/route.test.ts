import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { getDb, insertOne, createIndex } = vi.hoisted(() => ({
  getDb: vi.fn(),
  insertOne: vi.fn(),
  createIndex: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb }));

const loginUrl = "https://game.example/api/auth/oidc/login";
const callbackUrl = "https://game.example/api/auth/oidc/callback";
const issuer = "https://issuer.example/realms/accounts";

function expectPrivateResponse(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

describe("GET /api/auth/oidc/login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("UNIFIED_OIDC_ENABLED", "true");
    vi.stubEnv("UNIFIED_OIDC_ISSUER", issuer);
    vi.stubEnv("UNIFIED_OIDC_CLIENT_ID", "ahd-web");
    vi.stubEnv("UNIFIED_OIDC_REDIRECT_URI", callbackUrl);
    getDb.mockResolvedValue({ collection: vi.fn().mockReturnValue({ insertOne, createIndex }) });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("moves alternate hosts to the callback authority before creating a flow", async () => {
    const response = await GET(new Request("https://alternate.example/api/auth/oidc/login"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(loginUrl);
    expectPrivateResponse(response);
    expect(response.cookies.getAll()).toEqual([]);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("binds the flow to a short-lived, callback-scoped browser cookie and keeps PKCE", async () => {
    const response = await GET(
      new Request("http://127.0.0.1:3000/api/auth/oidc/login", {
        headers: { host: "game.example" },
      })
    );
    expectPrivateResponse(response);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(`${issuer}/protocol/openid-connect/auth`);
    const { _id, state, nonce, verifier, expiresAt } = insertOne.mock.calls[0][0];
    const stateHash = createHash("sha256").update(state).digest("base64url");
    expect(location.searchParams.get("redirect_uri")).toBe(callbackUrl);
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("nonce")).toBe(nonce);
    expect(location.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(verifier).digest("base64url")
    );
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(response.cookies.getAll()).toMatchObject([
      {
        name: `ahd-oidc-flow-${stateHash}`,
        value: _id,
        sameSite: "lax",
        httpOnly: true,
        secure: true,
        path: "/api/auth/oidc/callback",
        maxAge: 300,
      },
    ]);
    expect(response.cookies.getAll()[0].domain).toBeUndefined();
    expect(location.toString()).not.toContain(_id);
  });

  it("gives concurrent sign-in attempts independent cookies", async () => {
    const first = await GET(new Request(loginUrl));
    const second = await GET(new Request(loginUrl));
    expect(first.cookies.getAll()[0].name).not.toBe(second.cookies.getAll()[0].name);
    expect(first.cookies.getAll()[0].value).not.toBe(second.cookies.getAll()[0].value);
  });

  it.each([
    ["UNIFIED_OIDC_ENABLED", "false", 404],
    ["UNIFIED_OIDC_REDIRECT_URI", "", 503],
  ] as const)("keeps configuration errors private for %s", async (env, value, status) => {
    vi.stubEnv(env, value);
    const response = await GET(new Request(loginUrl));
    expect(response.status).toBe(status);
    expectPrivateResponse(response);
    expect(getDb).not.toHaveBeenCalled();
  });
});
