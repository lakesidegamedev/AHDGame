import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addedEntries, retainEntries } from "./ratchetBaseline";
import {
  listSourceFiles,
  localImportPath,
  parseSource,
  valueImportSpecifier,
} from "./ratchetSource";

export const BASELINE_PATH = "scripts/architecture/circularImportRatchet.baseline.json";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts"];
const LOCAL_PATH = /^(?:\.{1,2}\/|@\/|@shared\/)/;
const LOCAL_SPECIFIER =
  /\b(?:from|import)(?:\s|\/\*[^]*?\*\/|\/\/[^\n]*\n)*(["'])(?:\.{1,2}\/|@\/|@shared\/|\\)[^\r\n]*?\1/g;
const IMPORT_PROLOGUE =
  /\s*(?:(?:\/\/[^\r\n]*|\/\*[^]*?\*\/)|["']use (?:client|server|strict)["'];|import\s*(?:(?<clause>[\w$\s{},*]+?)\s+from\s*)?["'](?<specifier>[^"'\\\r\n]+)["'];)/y;

export interface CircularImportBaseline {
  note: string;
  cycles: string[];
}

export function resolveImport(
  files: ReadonlySet<string>,
  file: string,
  specifier: string
): string | undefined {
  const base = localImportPath(file, specifier);
  if (!base) return;
  if (files.has(base)) return base;
  if (base.endsWith(".mjs")) {
    const mts = `${base.slice(0, -4)}.mts`;
    return files.has(mts) ? mts : undefined;
  }
  if (base.endsWith(".jsx")) {
    const tsx = `${base.slice(0, -4)}.tsx`;
    return files.has(tsx) ? tsx : undefined;
  }
  const stem = base.replace(/\.js$/, "");
  for (const extension of SOURCE_EXTENSIONS) {
    const path = stem + extension;
    if (files.has(path)) return path;
  }
  for (const extension of SOURCE_EXTENSIONS) {
    const path = `${base}/index${extension}`;
    if (files.has(path)) return path;
  }
}

export function valueImports(file: string, source: string): string[] {
  const imports: string[] = [];
  let prologueEnd = 0;
  IMPORT_PROLOGUE.lastIndex = 0;
  let header: RegExpExecArray | null;
  // Most files have ordinary imports in a prologue. Leave complex syntax to TypeScript.
  while ((header = IMPORT_PROLOGUE.exec(source))) {
    prologueEnd = IMPORT_PROLOGUE.lastIndex;
    const { clause, specifier } = header.groups ?? {};
    if (specifier && LOCAL_PATH.test(specifier) && !/^type\s+[{\w$*]/.test(clause ?? "")) {
      if (clause && /\btype\b/.test(clause)) {
        const [statement] = parseSource(file, header[0]).statements;
        const value = valueImportSpecifier(statement);
        if (value) imports.push(value);
      } else {
        imports.push(specifier);
      }
    }
  }

  let end = 0;
  LOCAL_SPECIFIER.lastIndex = prologueEnd;
  for (const match of source.matchAll(LOCAL_SPECIFIER)) end = match.index + match[0].length;
  if (!end) return imports;

  // Parse through the final possible local specifier so large function bodies can be skipped.
  for (const statement of parseSource(file, source.slice(prologueEnd, end)).statements) {
    const specifier = valueImportSpecifier(statement, { reexports: true, sideEffects: true });
    if (specifier && LOCAL_PATH.test(specifier)) imports.push(specifier);
  }
  return imports;
}

export function findCycles(graph: ReadonlyMap<string, readonly string[]>): string[] {
  const indexes = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[] = [];

  function visit(file: string): void {
    const index = indexes.size;
    indexes.set(file, index);
    lowLinks.set(file, index);
    stack.push(file);
    onStack.add(file);
    const edges = graph.get(file) ?? [];
    let low = index;
    for (const target of edges) {
      const targetIndex = indexes.get(target);
      if (targetIndex === undefined) {
        visit(target);
        low = Math.min(low, lowLinks.get(target)!);
      } else if (onStack.has(target)) {
        low = Math.min(low, targetIndex);
      }
    }
    lowLinks.set(file, low);
    if (low !== index) return;

    const members: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      members.push(member);
      onStack.delete(member);
    } while (member !== file);
    if (members.length > 1 || edges.includes(file)) cycles.push(members.sort().join(" | "));
  }

  for (const file of graph.keys()) {
    if (!indexes.has(file)) visit(file);
  }
  return cycles.sort();
}

export function scanRepo(root = process.cwd()): string[] {
  const files = new Set(listSourceFiles(root, "src", /\.(?:ts|tsx|mts)$/));
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    const edges: string[] = [];
    for (const specifier of valueImports(file, source)) {
      const target = resolveImport(files, file, specifier);
      if (target) edges.push(target);
    }
    graph.set(file, edges);
  }
  return findCycles(graph);
}

export function findRegressions(baseline: CircularImportBaseline, current: string[]): string[] {
  return addedEntries(baseline.cycles, current);
}

export function lowerBaseline(
  baseline: CircularImportBaseline,
  current: string[]
): CircularImportBaseline {
  return { ...baseline, cycles: retainEntries(baseline.cycles, current) };
}
