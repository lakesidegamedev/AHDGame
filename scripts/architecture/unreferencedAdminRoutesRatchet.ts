import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { addedEntries, retainEntries } from "./ratchetBaseline";
import { JS_OR_TS_SOURCE, listSourceFiles, parseSource } from "./ratchetSource";

export const BASELINE_PATH = "scripts/architecture/unreferencedAdminRoutesRatchet.baseline.json";
const ADMIN_DIRECTORY = "src/app/api/admin";
const INTERPOLATION = "${}";

export interface AdminRouteBaseline {
  note: string;
  manualHealAllowlist: string[];
  externalOpsAllowlist: string[];
  unreferenced: string[];
}

function routePath(file: string): string {
  return file
    .slice("src/app".length, -"/route.ts".length)
    .split("/")
    .filter((segment) => !/^\(.+\)$/.test(segment))
    .join("/");
}

function segmentPattern(segment: string): string {
  if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return "(?:/[^/]+)*";
  if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return "(?:/[^/]+)+";
  if (/^\[[^\]]+\]$/.test(segment)) return "/[^/]+";
  return "/" + segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function adminRoutePattern(path: string): RegExp {
  return new RegExp(`^${path.slice(1).split("/").map(segmentPattern).join("")}$`);
}

function routePriority(path: string): string {
  return path
    .split("/")
    .map((segment) => {
      if (segment.startsWith("[[")) return "3";
      if (segment.startsWith("[...")) return "2";
      if (segment.startsWith("[")) return "1";
      return "0";
    })
    .join("");
}

function referencePath(reference: string): string | undefined {
  const match = /^(?:(?:https?:)?\/\/[^/\s]+|\$\{\})?(\/api\/admin(?:\/[^?#\s]*)?)(?:[?#]|$)/.exec(
    reference
  );
  return match?.[1].replace(/\/+$/, "");
}

export function collectAdminReferences(file: string, source: string): string[] {
  if (!source.includes("/api/admin")) return [];
  const references = new Set<string>();
  function visit(node: ts.Node): void {
    let reference: string | undefined;
    if (ts.isStringLiteralLike(node)) {
      reference = node.text;
    } else if (ts.isTemplateExpression(node)) {
      reference =
        node.head.text +
        node.templateSpans.map((span) => INTERPOLATION + span.literal.text).join("");
    }
    if (reference) {
      const path = referencePath(reference);
      if (path) references.add(path);
    }
    ts.forEachChild(node, visit);
  }
  visit(parseSource(file, source));
  return [...references];
}

export function findUnreferencedRoutes(
  routes: ReadonlyMap<string, string>,
  references: Iterable<readonly [file: string, paths: readonly string[]]>
): string[] {
  const dynamicRoutes = [...routes.keys()]
    .filter((path) => path.includes("["))
    .map((path) => ({ path, priority: routePriority(path), pattern: adminRoutePattern(path) }))
    .sort((a, b) => a.priority.localeCompare(b.priority));
  function resolveDynamicRoute(path: string): string | undefined {
    return dynamicRoutes.find(({ pattern }) => pattern.test(path))?.path;
  }

  const called = new Set<string>();
  for (const [file, paths] of references) {
    for (const path of paths) {
      // A template can append the query string immediately after the final path segment.
      const barePath = path.endsWith(INTERPOLATION) ? path.slice(0, -INTERPOLATION.length) : path;
      const route =
        (routes.has(path) ? path : undefined) ??
        (routes.has(barePath) ? barePath : undefined) ??
        resolveDynamicRoute(path) ??
        (barePath !== path && !barePath.endsWith("/") ? resolveDynamicRoute(barePath) : undefined);
      if (route && routes.get(route) !== file) called.add(route);
    }
  }
  return [...routes.keys()].filter((route) => !called.has(route)).sort();
}

export function scanRepo(root = process.cwd()): string[] {
  const routes = new Map(
    listSourceFiles(root, ADMIN_DIRECTORY, /^route\.ts$/).map((file) => [routePath(file), file])
  );
  function* callers(): Generator<[string, string[]]> {
    for (const directory of ["src", "scripts"]) {
      for (const file of listSourceFiles(root, directory, JS_OR_TS_SOURCE)) {
        const paths = collectAdminReferences(file, readFileSync(join(root, file), "utf8"));
        if (paths.length) yield [file, paths];
      }
    }
  }
  return findUnreferencedRoutes(routes, callers());
}

export function findRegressions(baseline: AdminRouteBaseline, current: string[]): string[] {
  return addedEntries(
    [...baseline.manualHealAllowlist, ...baseline.externalOpsAllowlist, ...baseline.unreferenced],
    current
  );
}

export function lowerBaseline(baseline: AdminRouteBaseline, current: string[]): AdminRouteBaseline {
  return { ...baseline, unreferenced: retainEntries(baseline.unreferenced, current) };
}
