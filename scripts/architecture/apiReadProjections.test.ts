import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import baseline from "./apiReadProjections.baseline.json";

const FAT_COLLECTIONS = new Set([
  "characters",
  "corporations",
  "npps",
  "corporateSectors",
  "legislationTypes",
  "states",
  "parties",
  // The party repositories use this collection name.
  "politicalParties",
]);
const EXCLUDED_SEGMENTS = new Set(["admin", "debug", "cron"]);
const FULL_READ_REASON = /^\s*\/\/\s*full-read\((\w+)\):\s*\S/;
const COLLECTION_HELPERS = new Map<string, string>();
for (const collection of FAT_COLLECTIONS) {
  COLLECTION_HELPERS.set(`${collection}Collection`, collection);
  COLLECTION_HELPERS.set(
    `get${collection[0]!.toUpperCase()}${collection.slice(1)}Collection`,
    collection
  );
}

const COLLECTION_REFERENCE = new RegExp(
  `\\b(?:${[...COLLECTION_HELPERS.keys()].join("|")})\\b|["'\\x60](?:${[...FAT_COLLECTIONS].join("|")})["'\\x60]`
);

interface UnprojectedRead {
  file: string;
  line: number;
  collection: string;
}

function routeFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => {
      const file = join(root, entry.name);
      if (entry.isDirectory() && !EXCLUDED_SEGMENTS.has(entry.name)) return routeFiles(file);
      return entry.isFile() && entry.name === "route.ts" ? [file] : [];
    })
    .sort();
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAwaitExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function resolveLocalValue(expression: ts.Expression, checker: ts.TypeChecker): ts.Expression {
  const visited = new Set<ts.Node>();
  let value = unwrap(expression);
  while (ts.isIdentifier(value)) {
    const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer ||
      visited.has(declaration)
    ) {
      break;
    }
    visited.add(declaration);
    value = unwrap(declaration.initializer);
  }
  return value;
}

function readCollection(receiver: ts.Expression, checker: ts.TypeChecker): string | undefined {
  const accessor = resolveLocalValue(receiver, checker);
  if (!ts.isCallExpression(accessor)) return;

  const callee = unwrap(accessor.expression);
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "collection") {
    const argument = accessor.arguments[0];
    const name = argument && resolveLocalValue(argument, checker);
    if (name && ts.isStringLiteralLike(name) && FAT_COLLECTIONS.has(name.text)) return name.text;
    return;
  }

  if (ts.isPropertyAccessExpression(callee)) return COLLECTION_HELPERS.get(callee.name.text);
  if (ts.isIdentifier(callee)) {
    const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
    const importedName =
      declaration && ts.isImportSpecifier(declaration) && declaration.propertyName;
    return COLLECTION_HELPERS.get(importedName ? importedName.text : callee.text);
  }
}

function hasProjection(read: ts.CallExpression, checker: ts.TypeChecker): boolean {
  const options = read.arguments[1];
  if (options) {
    const value = resolveLocalValue(options, checker);
    if (
      ts.isObjectLiteralExpression(value) &&
      value.properties.some(
        (property) =>
          (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
          property.name.text === "projection"
      )
    ) {
      return true;
    }
  }

  let cursor: ts.Expression = read;
  while (ts.isPropertyAccessExpression(cursor.parent) && cursor.parent.expression === cursor) {
    const method = cursor.parent;
    if (!ts.isCallExpression(method.parent) || method.parent.expression !== method) break;
    if (method.name.text === "project") return true;
    if (["toArray", "next", "forEach"].includes(method.name.text)) break;
    cursor = method.parent;
  }
  return false;
}

export function findUnprojectedApiFatReads(repoRoot: string): UnprojectedRead[] {
  return findUnprojectedFatReads(repoRoot, routeFiles(resolve(repoRoot, "src/app/api")));
}

function findUnprojectedFatReads(repoRoot: string, files: string[]): UnprojectedRead[] {
  const sources = new Map<string, string>();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (COLLECTION_REFERENCE.test(source) && /\.\s*find(?:One)?\b/.test(source)) {
      sources.set(file, source);
    }
  }

  // Local bindings need a checker, but imported modules need no resolution.
  const options = { noResolve: true, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNameLiterals = (imports) => imports.map(() => ({ resolvedModule: undefined }));
  host.readFile = (file) => sources.get(resolve(file));
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const violations: UnprojectedRead[] = [];

  for (const file of sources.keys()) {
    const source = program.getSourceFile(file)!;
    const relativeFile = relative(repoRoot, file).split(sep).join("/");
    const lines = source.text.split("\n");
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["find", "findOne"].includes(node.expression.name.text)
      ) {
        const collection = readCollection(node.expression.expression, checker);
        if (collection && !hasProjection(node, checker)) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.expression.name.getStart(source)
          );
          const marked = lines
            .slice(Math.max(0, line - 4), line)
            .some((previous) => FULL_READ_REASON.exec(previous)?.[1] === collection);
          if (!marked) violations.push({ file: relativeFile, line: line + 1, collection });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return violations;
}

describe("API reads of fat collections", () => {
  it("checks each read's own projection and reasons and skips excluded routes", () => {
    const root = mkdtempSync(join(tmpdir(), "api-read-projections-"));
    const file = "src/app/api/example/route.ts";
    const source = [
      'import { getNppsCollection as getRoster } from "./npps";',
      "const roster = await getRoster(db);",
      'db.collection<Shape>("characters").find({}).sort({ name: 1 }).project({ name: 1 });',
      "roster.findOne({});",
      'db.collection<Shape>("states").findOne({}, { projection: { name: 1 } });',
      "// full-read(parties): The response returns the full roster.",
      "partiesCollection(db).find({});",
      "// full-read(corporations):",
      "corporationsCollection(db).find({});",
      "const options = { projection: { name: 1 } };",
      "corporationsCollection(db).findOne({}, options);",
      "// full-read(states): The response returns the full roster.",
      "",
      "",
      "",
      "",
      "statesCollection(db).find({});",
    ].join("\n");

    try {
      for (const route of [
        file,
        "src/app/api/example/admin/route.ts",
        "src/app/api/debug/route.ts",
        "src/app/api/cron/route.ts",
      ]) {
        const path = join(root, route);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, source);
      }

      expect(findUnprojectedApiFatReads(root)).toEqual([
        { file, line: 4, collection: "npps" },
        { file, line: 9, collection: "corporations" },
        { file, line: 17, collection: "states" },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requires a projection for delegated minimal client-status character reads", () => {
    const repoRoot = process.cwd();
    const file = resolve(repoRoot, "src/lib/client/clientStatus.ts");
    const reads = findUnprojectedFatReads(repoRoot, [file]);
    expect(reads.filter((read) => read.collection === "characters")).toEqual([]);
  });

  it("keeps projected reads within the per-route baseline", () => {
    const repoRoot = process.cwd();
    const allowed = new Map<string, number>(Object.entries(baseline as Record<string, number>));
    const missingFiles = [...allowed.keys()].filter((file) => !existsSync(join(repoRoot, file)));
    expect(missingFiles, "Remove deleted routes from the API projection baseline.").toEqual([]);

    const readsByFile = Map.groupBy(findUnprojectedApiFatReads(repoRoot), (read) => read.file);
    const regressions = [...readsByFile].flatMap(([file, reads]) => {
      const limit = allowed.get(file) ?? 0;
      if (reads.length <= limit) return [];
      const sites = reads.map((read) => `  ${file}:${read.line} ${read.collection}`).join("\n");
      return [`${file} has ${reads.length} unprojected reads (baseline ${limit})\n${sites}`];
    });
    expect(
      regressions,
      'Add a projection or a "// full-read(<collection>): <reason>" comment above the read.'
    ).toEqual([]);
  });
});
