/**
 * Runs every check in rules/scanChecks.ts over the loaded tables.
 *
 *   npm run game:scan [-- politics war]
 */
import path from "node:path";
import { z } from "zod";
import type { BrokenFigure } from "./gameTables";
import { CHECKS, type Area } from "./rules/scanChecks";
import { runChecks, stuckFigures } from "./statistics";
import { folder, readJson, writeJson } from "./store";

const areas = ["economy", "money", "politics", "war", "health", "exploits"] as const;
export const scanSchema = z
  .object({
    areas: z.array(z.enum(areas)).min(1).optional(),
    /** Also list figures that hold one value in every row. Long, and many are fine. */
    stuck: z.boolean().default(false),
  })
  .strict();

const seenFile = () => path.join(folder("stats"), "scan-seen.json");

export async function scanGame(input: unknown = {}) {
  const wanted = scanSchema.parse(input);
  const chosen = CHECKS.filter(
    (check) => !wanted.areas || wanted.areas.includes(check.area as Area)
  );
  const [{ results }, turn, stuck] = await Promise.all([
    runChecks(chosen.map(({ id, sql }) => ({ id, sql }))),
    runChecks([{ id: "turn", sql: "SELECT max(turn) AS turn FROM goods" }]),
    wanted.stuck ? stuckFigures() : null,
  ]);
  const before = readJson<Record<string, number>>(seenFile()) ?? {};
  const findings = chosen
    .filter((check) => (results[check.id]?.found ?? 0) > 0)
    .map((check) => ({
      check: check.id,
      area: check.area,
      kind: check.kind,
      says: check.says,
      found: results[check.id].found!,
      lastTime: before[check.id] ?? null,
      examples: results[check.id].examples,
    }))
    .sort((a, b) => Number(b.kind === "wrong") - Number(a.kind === "wrong"));
  const now = Object.fromEntries(chosen.map((c) => [c.id, results[c.id]?.found ?? 0]));
  writeJson(seenFile(), { ...before, ...now });
  const broken = readJson<{ turn: number; broken: BrokenFigure[] }>(
    path.join(folder("stats"), "broken-figures.json")
  );
  return {
    dataFromTurn: turn.results.turn?.examples?.[0],
    checked: chosen.length,
    passed: chosen.filter((check) => results[check.id]?.found === 0).length,
    /** A check that could not run is not a pass. */
    couldNotRun: chosen.flatMap((check) =>
      results[check.id]?.error ? [{ check: check.id, error: results[check.id].error }] : []
    ),
    findings,
    notANumber: broken?.broken ?? "not checked yet",
    ...(stuck ? { stuck: stuck.stuck } : {}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const named = process.argv.slice(2);
  scanGame(named.length > 0 ? { areas: named } : {}).then(
    (result) => console.log(JSON.stringify(result, null, 2)),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  );
}
