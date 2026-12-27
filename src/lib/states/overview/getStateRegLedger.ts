import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OrgRegLedger } from "@/lib/db/types/orgRegLedger";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { orgRegLedgerCollection } from "@/lib/db/repositories/orgRegLedger";

export interface StateRegLedgerResult {
  seeded: boolean;
  headline: { partyId: string; abbr: string; color: string; regPct: number } | null;
  movement: Array<{ turn: number; regPct: number }>;
}

const NEUTRAL_COLOR = "#6b6b7a";
/** Default lookback window (turns) for the movement sparkline. */
const REG_LEDGER_LOOKBACK_TURNS = 24;
/**
 * Upper bound on `reg` ledger rows one party can receive in a single turn.
 * Used to size the over-fetch so the per-turn collapse still covers the full
 * lookback window; an undersized budget silently returns half the window
 * rather than failing.
 *
 * Budget: 3 from `regDriftDecay`, plus the party's own registration-drive row
 * and one NEGATIVE row per rival whose drive sources its surplus, scaling with
 * the number of parties funding drives in the state. 16 leaves headroom for a
 * wider roster; it only costs a larger capped read on an indexed query.
 */
const MAX_REG_ROWS_PER_TURN = 16;

/**
 * Read the per-state Registration headline + recent movement. First reader of
 * `orgRegLedger`. Returns an honest unseeded result (no fabricated numbers)
 * when no party in the state has a defined `registration` value.
 */
export interface StateRegLedgerPreloaded {
  rows?: StatePartyOrg[];
  parties?: PoliticalParty[];
}

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const STATE_REG_LEDGER_CACHE_TTL_MS = 30_000;
const MAX_STATE_REG_LEDGER_ENTRIES = 256;
const stateRegLedgerCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<StateRegLedgerResult> }>(
      MAX_STATE_REG_LEDGER_ENTRIES
    )
);

export function resetStateRegLedgerCacheForTests(db?: Db): void {
  if (db) stateRegLedgerCache.delete(db);
  else stateRegLedgerCache.clear();
}

export async function getStateRegLedger(
  db: Db,
  args: { countryId: CountryId; stateId: string; lookbackTurns?: number },
  preloaded?: StateRegLedgerPreloaded
): Promise<StateRegLedgerResult> {
  const lookback = args.lookbackTurns ?? REG_LEDGER_LOOKBACK_TURNS;
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return loadStateRegLedger(db, args, lookback, preloaded);
  }
  const key = `${dbName}:${args.countryId}:${args.stateId}:${lookback}`;
  const now = Date.now();
  const dbCache = stateRegLedgerCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadStateRegLedger(db, args, lookback, preloaded).catch((err) => {
    const cur = stateRegLedgerCache.peek(db);
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + STATE_REG_LEDGER_CACHE_TTL_MS, promise });
  return promise;
}

async function loadStateRegLedger(
  db: Db,
  args: { countryId: CountryId; stateId: string; lookbackTurns?: number },
  lookback: number,
  preloaded?: StateRegLedgerPreloaded
): Promise<StateRegLedgerResult> {
  const { countryId, stateId } = args;

  const [rows, parties] = await Promise.all([
    preloaded?.rows !== undefined
      ? Promise.resolve(preloaded.rows)
      : statePartyOrgCollection(db)
          .find({ countryId, stateId })
          .project<StatePartyOrg>({ partyId: 1, registration: 1 })
          .toArray(),
    preloaded?.parties !== undefined
      ? Promise.resolve(preloaded.parties)
      : politicalPartiesCollection(db)
          .find({ countryId })
          .project<PoliticalParty>({ sequentialId: 1, abbreviation: 1, color: 1, isDefunct: 1 })
          .toArray(),
  ]);

  const partyBySeq = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const seededRows = rows.filter(
    (r) => partyBySeq.get(r.partyId)?.isDefunct !== true && typeof r.registration === "number"
  );
  if (seededRows.length === 0) {
    return { seeded: false, headline: null, movement: [] };
  }

  // Top-Reg party is the headline.
  const top = seededRows.reduce((best, r) =>
    (r.registration ?? 0) > (best.registration ?? 0) ? r : best
  );

  const topParty = partyBySeq.get(top.partyId);

  const headline = {
    partyId: top.partyId,
    abbr: topParty?.abbreviation ?? top.partyId.toUpperCase(),
    color: topParty?.color ?? NEUTRAL_COLOR,
    regPct: top.registration ?? 0,
  };

  // Recent reg movement for the headline party (descending turn from the
  // index, then re-sorted ascending for the sparkline).
  //
  // A party can carry several `reg` rows in one turn: renormalize, drift
  // (including a negative drift row when its surplus is sourced by a climbing
  // rival), and decay are each written separately, in that order, within one
  // batch insert — plus registration-drive rows from the earlier GOTV phase,
  // both its own gain and a negative row per rival drive that sourced its
  // surplus. The sparkline wants one point per turn holding the running
  // total after the LAST of those writes, so over-fetch by the maximum rows a
  // turn can carry, keep the greatest _id per turn (ObjectIds in a batch are
  // generated in array order), and only then cut to the lookback window. The
  // sort stays on `turn` alone so it is served by `reg_ledger_lookup`; the
  // within-turn ordering is resolved here rather than by a blocking sort.
  const ledgerRows = await orgRegLedgerCollection(db)
    .find({ countryId, stateId, partyId: top.partyId, metric: "reg" })
    .project<Pick<OrgRegLedger, "_id" | "turn" | "value">>({ _id: 1, turn: 1, value: 1 })
    .sort({ turn: -1 })
    .limit(lookback * MAX_REG_ROWS_PER_TURN)
    .toArray();

  const lastByTurn = new Map<number, { id: string; value: number }>();
  for (const l of ledgerRows) {
    const id = String(l._id);
    const cur = lastByTurn.get(l.turn);
    if (!cur || id > cur.id) lastByTurn.set(l.turn, { id, value: l.value });
  }
  const movement = Array.from(lastByTurn.entries())
    .sort((a, b) => b[0] - a[0])
    .slice(0, lookback)
    .map(([turn, { value }]) => ({ turn, regPct: value }))
    .sort((a, b) => a.turn - b.turn);

  return { seeded: true, headline, movement };
}
