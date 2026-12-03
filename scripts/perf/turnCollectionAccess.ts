import type { CommandStartedEvent } from "mongodb";
import { currentTurnPhase } from "../../src/lib/observability/mongoRoundTrips";
import { collectionFromCommand } from "../../src/lib/observability/mongoMonitor";

type Activity = { reads: Set<string>; writes: Set<string>; otherCommands: Set<string> };
type Target = string | { db?: string; coll?: string };
const readCommands = new Set(["find", "getMore", "count", "distinct", "aggregate", "listIndexes"]);
const writeCommands = new Set([
  "insert",
  "update",
  "delete",
  "findAndModify",
  "createIndexes",
  "create",
  "drop",
  "dropIndexes",
]);

function collectionName(target: Target | undefined, db: string) {
  return typeof target === "string"
    ? target
    : target?.coll && (target.db && target.db !== db ? target.db + "." + target.coll : target.coll);
}

// Pipeline stages can touch collections that do not appear in the command's top-level namespace.
function recordPipeline(pipeline: unknown, row: Activity, db: string): void {
  if (!Array.isArray(pipeline)) return;
  for (const stage of pipeline) {
    const read = collectionName(
      stage.$lookup?.from ??
        stage.$graphLookup?.from ??
        stage.$unionWith?.coll ??
        (typeof stage.$unionWith === "string" ? stage.$unionWith : undefined),
      db
    );
    const written = collectionName(
      stage.$out ??
        stage.$merge?.into ??
        (typeof stage.$merge === "string" ? stage.$merge : undefined),
      db
    );
    if (read) row.reads.add(read);
    if (written) row.writes.add(written);
    recordPipeline(stage.$lookup?.pipeline ?? stage.$unionWith?.pipeline, row, db);
    for (const nested of Object.values(stage.$facet ?? {})) recordPipeline(nested, row, db);
  }
}

export function observePhaseCollections(dbName: string) {
  const phases = new Map<string, Activity>();
  return {
    commandStarted(event: Pick<CommandStartedEvent, "databaseName" | "commandName" | "command">) {
      const phase = currentTurnPhase();
      if (!phase) return;
      const namespaces =
        event.commandName === "bulkWrite" && Array.isArray(event.command.nsInfo)
          ? event.command.nsInfo.flatMap((entry: { ns?: string }) =>
              entry.ns?.startsWith(dbName + ".") ? [entry.ns.slice(dbName.length + 1)] : []
            )
          : [];
      if (event.databaseName !== dbName && !namespaces.length) return;
      const row = phases.get(phase) ?? {
        reads: new Set<string>(),
        writes: new Set<string>(),
        otherCommands: new Set<string>(),
      };
      phases.set(phase, row);
      if (namespaces.length) {
        for (const collection of namespaces) row.writes.add(collection);
        return;
      }
      const name = event.commandName;
      const collection = collectionFromCommand(name, event.command);
      if (readCommands.has(name)) row.reads.add(collection);
      else if (writeCommands.has(name)) row.writes.add(collection);
      else row.otherCommands.add(name);
      if (name === "aggregate") recordPipeline(event.command.pipeline, row, dbName);
    },
    snapshot() {
      return Object.fromEntries(
        [...phases]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([phase, row]) => [
            phase,
            {
              reads: [...row.reads].sort(),
              writes: [...row.writes].sort(),
              otherCommands: [...row.otherCommands].sort(),
            },
          ])
      );
    },
  };
}
