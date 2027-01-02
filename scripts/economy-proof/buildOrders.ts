/** Capacity ordered and not yet standing, from the loaded tables. */
import type { KeptBuilds } from "./keptWorlds";
import type { BuildOrderRow } from "./rules/pathRules";
import { runRows } from "./statistics";

export async function readBuilds(): Promise<KeptBuilds> {
  const { columns, rows } = await runRows(
    `SELECT id, size, units, startTurn, onlineTurn, base, delivered, readAt, cost, country, industry FROM builds`
  );
  const table = rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])));
  if (table.length === 0) throw new Error("No build orders are loaded. Run npm run economy:data");
  return { builds: table as unknown as BuildOrderRow[], readAt: Number(table[0].readAt) };
}
