import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { addedEntries } from "./ratchetBaseline";
import {
  JS_OR_TS_SOURCE,
  largeJsonTarget,
  listSourceFiles,
  localImportPath,
  parseSource,
  valueImportSpecifier,
} from "./ratchetSource";

export const BASELINE_PATH = "scripts/architecture/clientBundleBudget.baseline.json";
const REPOSITORIES = "src/lib/db/repositories";

export interface ClientBundleBaseline {
  note: string;
  staticLeaks: string[];
}

export function findClientLeaks(root: string, file: string, source: string): string[] {
  if (!source.includes("use client")) return [];
  if (
    !source.includes("repositories") &&
    !file.startsWith(`${REPOSITORIES}/`) &&
    !/\.json["']/.test(source)
  )
    return [];
  const { statements } = parseSource(file, source);
  const prologue = statements.findIndex(
    (statement) => !ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)
  );
  const directives = prologue === -1 ? statements : statements.slice(0, prologue);
  if (
    !directives.some(
      (statement) =>
        ts.isExpressionStatement(statement) &&
        ts.isStringLiteral(statement.expression) &&
        statement.expression.text === "use client"
    )
  )
    return [];

  const leaks = new Set<string>();
  for (const statement of statements) {
    const specifier = valueImportSpecifier(statement, { reexports: true, sideEffects: true });
    if (!specifier) continue;
    const target = localImportPath(file, specifier);
    if (
      target === REPOSITORIES ||
      target?.startsWith(`${REPOSITORIES}/`) ||
      largeJsonTarget(root, file, specifier)
    ) {
      leaks.add(`${file} -> ${target}`);
    }
  }
  return [...leaks].sort();
}

export function scanRepo(root = process.cwd()): string[] {
  return listSourceFiles(root, "src", JS_OR_TS_SOURCE).flatMap((file) =>
    findClientLeaks(root, file, readFileSync(join(root, file), "utf8"))
  );
}

export function findRegressions(baseline: ClientBundleBaseline, current: string[]): string[] {
  return addedEntries(baseline.staticLeaks, current);
}
