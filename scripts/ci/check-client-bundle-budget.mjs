import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const CHUNK_DIRECTORY = ".next/static/chunks";
const MIB = 1024 * 1024;

export function inspectClientChunks(directory = CHUNK_DIRECTORY) {
  const chunks = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map(({ name }) => ({ name, bytes: statSync(join(directory, name)).size }))
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  if (!chunks.length) throw new Error(`No client JavaScript chunks found in ${directory}.`);

  const totalBytes = chunks.reduce((total, chunk) => total + chunk.bytes, 0);
  return { chunks, totalBytes };
}

function formatSize(bytes) {
  return `${(bytes / MIB).toFixed(2)} MiB (${bytes.toLocaleString("en-US")} bytes)`;
}

export function findBudgetViolations({ chunks, totalBytes }) {
  const violations = chunks
    .filter(({ bytes }) => bytes > MAX_CHUNK_BYTES)
    .map(({ name, bytes }) => `${name} is ${formatSize(bytes)}. The per-chunk limit is 2 MiB.`);
  if (totalBytes > MAX_TOTAL_BYTES) {
    violations.push(
      `Client JavaScript totals ${formatSize(totalBytes)}. The total limit is 25 MiB.`
    );
  }
  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = inspectClientChunks();
    console.log(
      `Client JavaScript totals ${formatSize(result.totalBytes)} across ${result.chunks.length} chunks.`
    );
    console.log("Largest client JavaScript chunks:");
    for (const { name, bytes } of result.chunks.slice(0, 10)) {
      console.log(`  ${formatSize(bytes)}  ${name}`);
    }
    const violations = findBudgetViolations(result);
    if (violations.length) {
      console.error(violations.join("\n"));
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Client bundle budget check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
