import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Linter } from "eslint";
import ts from "typescript";
import guardRule, { routeAuthOutcomeHandled } from "../../eslint-rules/no-unawaited-auth-guard.js";
import { findMutationHandlers, GuardResolver, listRouteFiles, routeKey } from "./mutationRouteAuth";
import { PUBLIC_MUTATION_ROUTES } from "./mutationRouteAuth.allowlist";

const fixtureRoot = mkdtempSync(join(tmpdir(), "mutation-route-auth-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(fixtureRoot, "case-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function resolutions(files: Record<string, string>, allowlist: Record<string, string> = {}) {
  return Object.fromEntries(
    findMutationHandlers(fixture(files), allowlist).map((h) => [
      `${h.route.slice("src/app/".length)} ${h.method}`,
      h.resolution,
    ])
  );
}

const cases = [
  ["discards the awaited result", "await requireAuth();", false],
  ["discards a guard Promise with void", "void requireAuth();", false],
  ["returns the raw guard outcome", "return await requireAuth();", false],
  ["binds the outcome without testing it", "const auth = await requireAuth(); log(auth);", false],
  ["logs a denial", "const auth = await requireAuth(); if (!auth.ok) log(auth.response);", false],
  ["checks the wrong branch", "const auth = await requireAuth(); if (auth.ok) return;", false],
  [
    "checks a denial after an unconditional return",
    "const auth = await requireAuth(); return mutate(); if (!auth.ok) return auth.response;",
    false,
  ],
  [
    "returns conditionally on denial",
    "const auth = await requireAuth(); if (!auth.ok && flag) return;",
    false,
  ],
  [
    "exits only in another function",
    "const auth = await requireAuth(); run(() => { if (!auth.ok) return; });",
    false,
  ],
  [
    "throws only on some denials",
    "const auth = await requireAuth(); if (!auth.ok) { if (flag) throw new Error(); }",
    false,
  ],
  [
    "branches on a Promise",
    "const auth = requireAuth(); if (!auth.ok) return auth.response;",
    false,
  ],
  ["discards a synchronous response", "requireSingleplayer(request);", false],
  ["discards a synchronous boolean", "requireCron(request);", false],
  [
    "discards an error outcome",
    "const ctx = await authorizeBattleAction(params); log(ctx);",
    false,
  ],
  [
    "returns on denial",
    "const auth = await requireAuth(); if (!auth.ok) return auth.response;",
    true,
  ],
  [
    "tests a destructured flag",
    "const { ok: allowed } = await requireAuth(); if (allowed === false) return denied();",
    true,
  ],
  [
    "checks and returns a synchronous response",
    "const denied = requireSingleplayer(request); if (denied) return denied;",
    true,
  ],
  ["checks the scheduler inline", "if (!requireCron(request)) return denied();", true],
  [
    "checks for an error property",
    'const ctx = await requireDefenceHolder(code, seat); if ("error" in ctx) return ctx.error;',
    true,
  ],
  [
    "returns on denial in an else branch",
    "const auth = await requireAuth(); if (auth.ok) log(auth.user); else return auth.response;",
    true,
  ],
] as const;

describe("mutation route guard resolution", () => {
  it.each(cases)("%s", (_label, body, guarded) => {
    expect(
      resolutions({
        "src/app/a/route.ts": `export async function POST(request) { ${body} return mutate(); }`,
      })
    ).toEqual({ "a/route.ts POST": guarded ? "inline" : "unguarded" });
  });

  it("does not count a wrapper that merely returns the guard's unhandled result", () => {
    expect(
      resolutions({
        "src/app/a/route.ts":
          "const check = () => requireAuth(); export async function POST() { await check(); return mutate(); }",
      })
    ).toEqual({ "a/route.ts POST": "unguarded" });
  });

  it("does not count a guard in an uncalled local function", () => {
    expect(
      resolutions({
        "src/app/a/route.ts":
          "export async function POST() { async function check() { const auth = await requireAuth(); if (!auth.ok) return auth.response; } return mutate(); }",
      })
    ).toEqual({ "a/route.ts POST": "unguarded" });
  });

  it("accepts a guard called in the handler or a route-local helper", () => {
    expect(
      resolutions({
        "src/app/a/route.ts":
          'import { requireAuth } from "@/lib/api/requireAuth";\nexport async function POST() { const auth = await requireAuth(); if (!auth.ok) return auth.response; }',
        "src/app/b/route.ts":
          'import { requireAdmin } from "@/lib/api/requireAdmin";\nasync function remove() { const auth = await requireAdmin(); if (!auth.ok) return auth.response; return deleteItem(); }\nexport const DELETE = withNoStore(async () => remove());',
        "src/app/c/route.ts": "export async function GET() { return null; }",
      })
    ).toEqual({ "a/route.ts POST": "inline", "b/route.ts DELETE": "inline" });
  });

  it("follows delegated lib handlers, wrappers and re-exports", () => {
    expect(
      resolutions({
        "src/lib/system/handlers.ts":
          'import { gate } from "./gate";\nexport async function handleCreate(request) { return gate(request); }',
        "src/lib/system/gate.ts":
          'import { requireBasicAuth } from "@/lib/api/requireAuth";\nexport async function gate(request) { const auth = await requireBasicAuth(); if (!auth.ok) return auth.response; return createItem(request); }',
        "src/lib/withAdmin.ts":
          "export function withAdmin(fn) { return async (r) => { const auth = await requireAdmin(); if (!auth.ok) return auth.response; return fn(r); }; }",
        "src/app/a/route.ts":
          'import { handleCreate } from "@/lib/system/handlers";\nexport async function POST(r) { return handleCreate(r); }',
        "src/app/b/route.ts":
          'import { withAdmin } from "@/lib/withAdmin";\nexport const PATCH = withAdmin(async () => null);',
        "src/app/c/route.ts": 'export { POST } from "../a/route";',
      })
    ).toEqual({
      "a/route.ts POST": "handler",
      "b/route.ts PATCH": "handler",
      "c/route.ts POST": "handler",
    });
  });

  it("stops following imports after the configured depth", () => {
    expect(
      resolutions({
        "src/lib/one.ts": 'import { two } from "./two";\nexport function one() { return two(); }',
        "src/lib/two.ts":
          'import { three } from "./three";\nexport function two() { return three(); }',
        "src/lib/three.ts":
          "export async function three() { const auth = await requireAuth(); if (!auth.ok) return auth.response; return save(); }",
        "src/app/a/route.ts":
          'import { one } from "@/lib/one";\nexport async function POST() { await one(); }',
      })
    ).toEqual({ "a/route.ts POST": "unguarded" });
  });

  it("counts a nullable session lookup only when an anonymous caller exits", () => {
    expect(
      resolutions({
        "src/app/a/route.ts":
          'export async function POST() { const user = await getAuthUser(); if (!user) return errorResponse(401, "x"); }',
        "src/app/b/route.ts":
          'export async function POST() { const user = await getAuthUser().catch(() => null); if (user === null) { throw new Error("x"); } }',
        "src/app/c/route.ts":
          "export async function POST() { const user = await getAuthUser(); log(user?.userId ?? null); }",
        "src/app/d/route.ts":
          'export async function POST() { if (!(await verifyAuth())) return errorResponse(401, "x"); }',
        "src/app/e/route.ts":
          'export async function POST() { const user = await getAuthUser(); if (!user?.character?._id) return errorResponse(401, "x"); }',
      })
    ).toEqual({
      "a/route.ts POST": "inline",
      "b/route.ts POST": "inline",
      "c/route.ts POST": "unguarded",
      "d/route.ts POST": "inline",
      "e/route.ts POST": "inline",
    });
  });

  it("treats a handler that only returns an error as retired", () => {
    expect(
      resolutions({
        "src/app/a/route.ts":
          'export async function POST() { return errorResponse(410, "Moved"); }',
        "src/app/b/route.ts":
          "export async function POST() { return errorResponse(410, await deleteEverything()); }",
      })
    ).toEqual({ "a/route.ts POST": "inert", "b/route.ts POST": "unguarded" });
  });

  it("uses the allowlist only for handlers without a guard", () => {
    const root = fixture({ "src/app/login/route.ts": "export async function POST() {}" });
    const [handler] = findMutationHandlers(root, {
      [routeKey("src/app/login/route.ts", "POST")]: "Pre-login",
    });
    expect(handler?.resolution).toBe("allowlisted");
  });
});

describe("ESLint route guard checks", () => {
  const linter = new Linter();
  function lint(body: string) {
    return linter
      .verify(
        `export async function POST(request) { ${body} return mutate(); }`,
        { plugins: { local: { rules: { guard: guardRule } } }, rules: { "local/guard": "error" } },
        { filename: "src/app/a/route.js" }
      )
      .map(({ messageId }) => messageId);
  }

  it.each(cases)("%s", (label, body, guarded) => {
    const message = label === "branches on a Promise" ? "mustAwait" : "mustEnforce";
    expect(lint(body)).toEqual(guarded ? [] : [message]);
  });

  it("requires a checked allowed result for seat nominations", () => {
    expect(lint("const gate = canNominateForFomcSeat(seat, turn); log(gate.allowed);")).toEqual([
      "mustEnforce",
    ]);
    expect(
      lint("const gate = canNominateForFomcSeat(seat, turn); if (!gate.allowed) return denied();")
    ).toEqual([]);
  });

  it("accepts a scheduler fallback that rejects a failed admin session", () => {
    expect(
      lint(
        "if (!requireCron(request)) { const auth = await requireAdmin(); if (!auth.ok) return auth.response; }"
      )
    ).toEqual([]);
    expect(lint("if (!requireCron(request)) { await requireAdmin(); }")).toEqual([
      "mustEnforce",
      "mustEnforce",
    ]);
  });
});

describe("repository mutation routes", () => {
  it("handles the outcomes of known guards in production routes", () => {
    const root = process.cwd();
    const resolver = new GuardResolver(root);
    const unhandled: string[] = [];
    for (const file of listRouteFiles(root)) {
      const { source, imports } = resolver.module(file)!;
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const name = ts.isIdentifier(callee)
            ? (imports.get(callee.text)?.name ?? callee.text)
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : null;
          if (name && !routeAuthOutcomeHandled(node, name)) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart());
            unhandled.push(`${file.slice(root.length + 1)}:${line + 1} ${name}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(unhandled).toEqual([]);
  }, 90_000);

  it("reach an auth guard or are reviewed public endpoints", () => {
    const handlers = findMutationHandlers(process.cwd(), PUBLIC_MUTATION_ROUTES);
    expect(handlers.length).toBeGreaterThan(900);

    const unguarded = handlers.filter((h) => h.resolution === "unguarded");
    expect(
      unguarded.map((h) => routeKey(h.route, h.method)),
      "These mutation handlers do not reach a recognised guard (see the resolution rule in " +
        "scripts/architecture/mutationRouteAuth.ts). Call the guard sibling routes use, or, " +
        "for a genuinely public endpoint, add a reviewed entry to mutationRouteAuth.allowlist.ts."
    ).toEqual([]);

    const allowlisted = new Set(
      handlers.filter((h) => h.resolution === "allowlisted").map((h) => routeKey(h.route, h.method))
    );
    const stale = Object.keys(PUBLIC_MUTATION_ROUTES).filter((key) => !allowlisted.has(key));
    expect(stale, "Remove allowlist entries that no longer name an unguarded handler.").toEqual([]);
    for (const [key, reason] of Object.entries(PUBLIC_MUTATION_ROUTES))
      expect(reason.trim().length, `${key} needs a reason`).toBeGreaterThan(20);
  }, 90_000);
});
