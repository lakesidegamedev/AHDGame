/**
 * What a proof copies out of a world. A proof needs the economy's current state
 * and a short tail of its history, never accounts, messages or moderation data.
 */

/** Never copied: people, support, moderation, credentials and unrelated services. */
const PRIVATE_PREFIXES = [
  "abuse",
  "actionAudit",
  "activityLog",
  "adminNotes",
  "agent_",
  "alt",
  "analytics",
  "api",
  "auth",
  "ban",
  "botApi",
  "broadcastDm",
  "chat",
  "code_sessions",
  "device",
  "direct",
  "discord",
  "email",
  "feedback",
  "fingerprint",
  "fix_sessions",
  "heal",
  "identity",
  "keir",
  "knowledge",
  "login",
  "llm_",
  "message",
  "moderation",
  "modAudit",
  "nativePush",
  "notification",
  "oauth",
  "ops",
  "patreon",
  "playerMail",
  "providerLink",
  "push",
  "recovery",
  "security",
  "session",
  "simExperiment",
  "siteTraffic",
  "suspicious",
  "supporter",
  "ticket",
  "token",
  "user",
  "vpn",
  "webhook",
] as const;

/** Large journals the next turn only appends to. */
const APPEND_ONLY = new Set([
  "actionLogs",
  "balanceSnapshotCheckpoints",
  "balanceSnapshots",
  "bankMoneyMoves",
  "economyResetPlans",
  "electionVoteTallies",
  "financialTxLog",
  "ledgerEntries",
  "orgRegLedger",
  "politicalGroupLedger",
  "primarySnapshots",
  "producerEconomyTurnChunks",
  "treasuryTransactions",
]);

/** Collections above this raw size are copied as a recent window when they carry a turn. */
export const WHOLE_COPY_MAX_BYTES = 60_000_000;
/** Always copied whole: the state the market opens from. */
const STATE = new Set([
  "bankLoans",
  "bonds",
  "corporateSectors",
  "corporations",
  "npps",
  "supplyAgreements",
]);
export const HISTORY_TURNS = 50;

export type CopyPlan =
  | { mode: "skip"; reason: "private" | "append-only" | "system" }
  | { mode: "whole" }
  | { mode: "recent"; fromTurn: number };

export function planCollectionCopy(name: string, bytes: number, currentTurn: number): CopyPlan {
  if (name.startsWith("system.")) return { mode: "skip", reason: "system" };
  const lower = name.toLowerCase();
  if (PRIVATE_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase())))
    return { mode: "skip", reason: "private" };
  if (APPEND_ONLY.has(name)) return { mode: "skip", reason: "append-only" };
  if (STATE.has(name) || bytes <= WHOLE_COPY_MAX_BYTES) return { mode: "whole" };
  return { mode: "recent", fromTurn: currentTurn - HISTORY_TURNS };
}

/** Proof databases are recognisable by name; every write and drop checks it. */
export function isProofDatabase(name: string): boolean {
  return name.startsWith("econproof_") && name.length <= 63;
}

/** Proof writes only ever go to a database server on this machine. */
export function isLocalMongoUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    return (
      url.protocol === "mongodb:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    );
  } catch {
    return false;
  }
}
