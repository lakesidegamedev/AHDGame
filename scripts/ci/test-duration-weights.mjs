import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_ROOT_PREFIXES = ["src/", "tests/", "scripts/"];
const TEST_FILE_SUFFIXES = [
  ".test.ts",
  ".test.tsx",
  ".test.js",
  ".test.jsx",
  ".spec.ts",
  ".spec.tsx",
];
const PROJECT_TAGS = new Set(["fast", "isolated"]);

function stripAnsiCodes(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 27 && text[i + 1] === "[") {
      const end = text.indexOf("m", i + 2);
      if (end !== -1 && end - i < 24) {
        i = end;
        continue;
      }
    }
    out += text[i];
  }
  return out;
}

function splitWhitespace(line) {
  const parts = [];
  let start = -1;
  for (let i = 0; i <= line.length; i += 1) {
    const ch = i < line.length ? line.charCodeAt(i) : 32;
    const isSpace = ch === 32 || ch === 9 || ch === 13;
    if (isSpace) {
      if (start !== -1) {
        parts.push(line.slice(start, i));
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  return parts;
}

function isPositiveIntegerText(text) {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function isTestFileToken(token) {
  if (!TEST_ROOT_PREFIXES.some((prefix) => token.startsWith(prefix))) return false;
  return TEST_FILE_SUFFIXES.some((suffix) => token.endsWith(suffix));
}

export function parseVitestShardLog(log) {
  const entries = [];
  for (const rawLine of stripAnsiCodes(log).split("\n")) {
    const checkIndex = rawLine.indexOf("✓");
    if (checkIndex === -1) continue;
    const rest = rawLine.slice(checkIndex + 1);
    const tokens = splitWhitespace(rest);
    if (tokens.length < 3) continue;

    let pathIndex = 0;
    const maybeTag = tokens[0].replaceAll("|", "");
    if (PROJECT_TAGS.has(maybeTag)) pathIndex = 1;
    const filePath = tokens[pathIndex];
    if (!filePath || !isTestFileToken(filePath)) continue;

    const parenTokenIndex = tokens.findIndex((tok, i) => i > pathIndex && tok.startsWith("("));
    if (parenTokenIndex === -1) continue;
    let durationIndex = -1;
    for (let i = parenTokenIndex; i < tokens.length; i += 1) {
      if (tokens[i].endsWith(")")) {
        durationIndex = i + 1;
        break;
      }
    }
    const durationToken = durationIndex !== -1 ? tokens[durationIndex] : undefined;
    if (!durationToken || !durationToken.endsWith("ms")) continue;
    const msText = durationToken.slice(0, -2);
    if (!isPositiveIntegerText(msText)) continue;
    entries.push({ path: filePath, durationMs: Number(msText) });
  }
  return entries;
}

export function computeDurationWeights(logs) {
  const results = new Map();
  for (const log of logs) {
    for (const { path: filePath, durationMs } of parseVitestShardLog(log)) {
      const times = results.get(filePath) ?? [];
      times.push(durationMs);
      results.set(filePath, times);
    }
  }

  const weights = {};
  for (const filePath of [...results.keys()].sort()) {
    const times = results.get(filePath).sort((a, b) => a - b);
    if (times.length < 2) continue;
    const middle = Math.floor(times.length / 2);
    const median = times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    if (median >= 500) weights[filePath] = Math.round(median / 50) * 50;
  }
  return weights;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const files = process.argv.slice(2);
  if (files.length === 0)
    throw new Error("Pass unpacked Vitest shard logs from recent full CI runs");
  const weights = computeDurationWeights(files.map((file) => readFileSync(file, "utf8")));
  if (Object.keys(weights).length === 0) throw new Error("No repeated timing samples were found");
  console.log(JSON.stringify(weights, null, 2));
}
