import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { addedEntries, retainEntries } from "./ratchetBaseline";
import { listSourceFiles, parseSource } from "./ratchetSource";

export const BASELINE_PATH = "scripts/architecture/duplicateCodeRatchet.baseline.json";
const WINDOW_LINES = 35;
const HASH_BASE = 31;
const HIGHEST_POWER = Array.from({ length: WINDOW_LINES - 1 }).reduce<number>(
  (power) => Math.imul(power, HASH_BASE),
  1
);

export type DuplicateClusters = Record<string, string[]>;

interface DuplicateGroup {
  files: string[];
  windows: string[];
}

export interface DuplicateBaseline {
  note: string;
  clusters: DuplicateGroup[];
}

export function groupDuplicateClusters(clusters: DuplicateClusters): DuplicateGroup[] {
  const groups = new Map<string, DuplicateGroup>();
  for (const [digest, files] of Object.entries(clusters)) {
    const key = files.join("\n");
    const group = groups.get(key);
    if (group) group.windows.push(digest);
    else groups.set(key, { files, windows: [digest] });
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group);
}

type Span = [start: number, end: number];

function simpleCommentSpans(source: string): Span[] | undefined {
  const spans: Span[] = [];
  const tokens =
    /\/\/[^\r\n\u2028\u2029]*|\/\*[^]*?\*\/|"(?:\\[^]|[^"\\\r\n])*"|'(?:\\[^]|[^'\\\r\n])*'|`(?:\\[^]|\$\{[^`'"/{}]*\}|\$(?!\{)|[^`\\$])*`|[/'"`]/g;
  for (const token of source.matchAll(tokens)) {
    // A bare token may require the parser's context, for example a regex literal.
    if (token[0].length === 1) return;
    if (token[0].startsWith("/")) spans.push([token.index, token.index + token[0].length]);
  }
  return spans;
}

function commentSpans(source: string, ast: ts.SourceFile): Span[] {
  const spans: Span[] = [];
  const commentStarts = /\/\/|\/\*/g;
  let comment = commentStarts.exec(source);
  if (!comment) return spans;

  // Comment markers are code inside literals and JSX text.
  const literals: Span[] = [];
  function collectLiterals(node: ts.Node): void {
    if (
      ts.isStringLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isJsxText(node)
    ) {
      literals.push([ts.isJsxText(node) ? node.pos : node.getStart(ast), node.end]);
    }
    ts.forEachChild(node, collectLiterals);
  }
  collectLiterals(ast);

  let literalIndex = 0;
  const line = /[^\r\n\u2028\u2029]*/y;
  for (; comment; comment = commentStarts.exec(source)) {
    const position = comment.index;
    while ((literals[literalIndex]?.[1] ?? Infinity) <= position) literalIndex++;
    const literal = literals[literalIndex];
    if (literal && literal[0] <= position) {
      commentStarts.lastIndex = literal[1];
      continue;
    }
    let end: number;
    if (comment[0] === "//") {
      line.lastIndex = position + 2;
      line.exec(source);
      end = line.lastIndex;
    } else {
      const close = source.indexOf("*/", position + 2);
      end = close === -1 ? source.length : close + 2;
    }
    spans.push([position, end]);
    commentStarts.lastIndex = end;
  }
  return spans;
}

function importHeaderSource(source: string): string {
  // Exported types and import aliases need the full declaration parsed.
  if (
    /\bexport\b(?:\s|\/\*[^]*?\*\/|\/\/[^\n]*\n)*type\b|\bimport\s+[\w$]+\s*=|\\[\r\n]/.test(source)
  ) {
    return source;
  }
  const specifiers =
    /\b(?:import|from)\b(?:\s|\/\*[^]*?\*\/|\/\/[^\n]*\n)*(["'])(?:\\[^]|(?!\1)[^\\\r\n])*\1/g;
  let end = 0;
  for (const match of source.matchAll(specifiers)) end = match.index + match[0].length;
  if (!end) return "";
  if (/^\s*(?:with|assert)\b/.test(source.slice(end))) return source;
  const lineEnd = source.indexOf("\n", end);
  return lineEnd === -1 ? source : source.slice(0, lineEnd);
}

export function normalizedLines(file: string, source: string): string[] {
  const simpleComments = file.endsWith(".tsx") ? undefined : simpleCommentSpans(source);
  const ast = parseSource(file, simpleComments ? importHeaderSource(source) : source);
  const removed = simpleComments ?? commentSpans(source, ast);
  for (const statement of ast.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement) ||
      (ts.isExportDeclaration(statement) && statement.isTypeOnly) ||
      (ts.isTypeAliasDeclaration(statement) &&
        statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
    ) {
      removed.push([statement.getStart(ast), statement.end]);
    }
  }

  const parts: string[] = [];
  let start = 0;
  for (const [position, end] of removed.sort(([a], [b]) => a - b)) {
    if (position < start) continue;
    parts.push(
      source.slice(start, position),
      source.slice(position, end).replace(/[^\r\n]+/g, " ")
    );
    start = end;
  }
  parts.push(source.slice(start));
  return parts
    .join("")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

interface CodeFile {
  path: string;
  lines: number[];
}

interface Window {
  file: CodeFile;
  start: number;
  files?: Set<string>;
}

function sameWindow(window: Window, file: CodeFile, start: number): boolean {
  for (let offset = 0; offset < WINDOW_LINES; offset++) {
    if (window.file.lines[window.start + offset] !== file.lines[start + offset]) return false;
  }
  return true;
}

export function findDuplicateClusters(
  sources: Iterable<readonly [file: string, source: string]>
): DuplicateClusters {
  const lineIds = new Map<string, number>();
  const linesById: string[] = [];
  const buckets = new Map<number, Window[]>();
  const duplicates: Window[] = [];
  for (const [path, source] of sources) {
    if (source.split("\n", WINDOW_LINES).length < WINDOW_LINES) continue;
    const lines = normalizedLines(path, source);
    if (lines.length < WINDOW_LINES) continue;
    const file = {
      path,
      lines: lines.map((line) => {
        const existing = lineIds.get(line);
        if (existing !== undefined) return existing;
        const id = linesById.length;
        linesById.push(line);
        lineIds.set(line, id);
        return id;
      }),
    };
    let hash = 0;
    for (let i = 0; i < WINDOW_LINES; i++) hash = (Math.imul(hash, HASH_BASE) + file.lines[i]) | 0;
    for (let start = 0; start <= file.lines.length - WINDOW_LINES; start++) {
      const bucket = buckets.get(hash);
      const match = bucket?.find((window) => sameWindow(window, file, start));
      if (!bucket) buckets.set(hash, [{ file, start }]);
      else if (!match) bucket.push({ file, start });
      else if (match.file.path !== path) {
        if (!match.files) {
          match.files = new Set([match.file.path]);
          duplicates.push(match);
        }
        match.files.add(path);
      }
      const next = file.lines[start + WINDOW_LINES];
      if (next === undefined) break;
      hash = (Math.imul(hash - Math.imul(file.lines[start], HIGHEST_POWER), HASH_BASE) + next) | 0;
    }
  }

  const clusters: DuplicateClusters = {};
  for (const { file, start, files } of duplicates) {
    const text = file.lines
      .slice(start, start + WINDOW_LINES)
      .map((id) => linesById[id])
      .join("\n");
    const digest = createHash("sha256").update(text).digest("hex");
    clusters[digest] = [...files!].sort();
  }
  return Object.fromEntries(Object.entries(clusters).sort(([a], [b]) => a.localeCompare(b)));
}

export function scanRepo(root = process.cwd()): DuplicateClusters {
  function* sources(): Generator<[string, string]> {
    for (const directory of ["src/lib/countries", "src/app/api"]) {
      for (const file of listSourceFiles(root, directory, /\.tsx?$/)) {
        yield [file, readFileSync(join(root, file), "utf8")];
      }
    }
  }
  return findDuplicateClusters(sources());
}

export function findRegressions(baseline: DuplicateBaseline, current: DuplicateClusters): string[] {
  const allowed = new Map(
    baseline.clusters.flatMap(({ files, windows }) =>
      windows.map((digest) => [digest, files] as const)
    )
  );
  return Object.entries(current).flatMap(([digest, files]) => {
    const added = addedEntries(allowed.get(digest) ?? [], files);
    return added.length ? [`${files.join(" and ")} (${digest.slice(0, 12)})`] : [];
  });
}

export function lowerBaseline(
  baseline: DuplicateBaseline,
  current: DuplicateClusters
): DuplicateBaseline {
  const clusters: DuplicateClusters = {};
  for (const { files, windows } of baseline.clusters) {
    for (const digest of windows) {
      const retained = retainEntries(files, current[digest] ?? []);
      if (retained.length >= 2) clusters[digest] = retained;
    }
  }
  return { ...baseline, clusters: groupDuplicateClusters(clusters) };
}
