import { readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";

export const JS_OR_TS_SOURCE = /\.[cm]?[jt]sx?$/;
export const LARGE_JSON_BYTES = 100 * 1024;

const TEST_DIRECTORY = /^(?:__tests__|__mocks__|__fixtures__|mocks|test-utils|test|tests)$/;
const TEST_FILE = /\.(?:test|spec|d)\.[cm]?[jt]sx?$/;

export function listSourceFiles(root: string, directory: string, extension: RegExp): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.isDirectory() && !TEST_DIRECTORY.test(entry.name)) {
        walk(`${dir}/${entry.name}`);
      } else if (entry.isFile() && extension.test(entry.name) && !TEST_FILE.test(entry.name)) {
        files.push(`${dir}/${entry.name}`);
      }
    }
  }
  walk(directory);
  return files.sort();
}

export function localImportPath(file: string, specifier: string): string | undefined {
  if (specifier.startsWith("@/")) return posix.normalize(`src/${specifier.slice(2)}`);
  if (specifier.startsWith("@shared/")) return posix.normalize(`src/shared/${specifier.slice(8)}`);
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return posix.join(posix.dirname(file), specifier);
  }
}

export function largeJsonTarget(root: string, file: string, specifier: string): string | undefined {
  if (!specifier.endsWith(".json")) return;
  const target = localImportPath(file, specifier);
  if (!target) return;
  const stat = statSync(join(root, target), { throwIfNoEntry: false });
  if (stat?.isFile() && stat.size > LARGE_JSON_BYTES) return target;
}

export function parseSource(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    source,
    {
      languageVersion: ts.ScriptTarget.Latest,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    false
  );
}

export function valueImportSpecifier(
  statement: ts.Statement,
  options: { reexports?: boolean; sideEffects?: boolean } = {}
): string | undefined {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (!clause && !options.sideEffects) return;
    if (clause?.isTypeOnly) return;
    const bindings = clause?.namedBindings;
    if (
      !clause?.name &&
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((item) => item.isTypeOnly)
    )
      return;
    if (ts.isStringLiteral(statement.moduleSpecifier)) return statement.moduleSpecifier.text;
  }

  if (options.reexports && ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
    const clause = statement.exportClause;
    if (
      clause &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((item) => item.isTypeOnly)
    )
      return;
    if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      return statement.moduleSpecifier.text;
    }
  }
}
