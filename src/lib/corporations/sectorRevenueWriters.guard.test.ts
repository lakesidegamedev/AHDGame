import { beforeAll, describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, sep } from "path";

/**
 * Revenue-writer registry: under `marketSystemMode >= "plants"`, `sectorTurn` derives
 * `corporateSectors.revenue` from `capitalStock * mixPrice`. Every other production
 * file writing `revenue` via update/insert literals must be registered and attested.
 */

/** Where a Mongo update document or an insert argument begins. */
const UPDATE_DOC_START = /\$(?:inc|set|setOnInsert)\s*:\s*\{/g;
const INSERT_DOC_START = /\.insert(?:One|Many)\s*\(\s*[[{]/g;
const REVENUE_KEY = /\brevenue\s*:/;

/**
 * Variable-argument `insertOne`/`insertMany` into `corporateSectors` (no literal doc
 * at the call site). Treated as a potential revenue writer that must be registered.
 */
const INDIRECT_INSERT =
  /(?:\.collection\s*(?:<[^>]*>)?\s*\(\s*["'`]corporateSectors["'`]\s*\)|getCorporateSectorsCollection\s*\([^)]*\)\s*\)|\bcorporateSectorsCollection\s*(?:<[^>]*>)?\s*\([^)]*\))\s*\.insert(?:One|Many)\s*\(\s*[A-Za-z_$]/;

/**
 * Return the object/array literal source beginning at `open` by balancing `{}`/`[]`
 * delimiters so nested ternaries/spreads don't truncate early (ignores quotes/comments).
 */
function balancedSpan(src: string, open: number): string {
  const CLOSE: Record<string, string> = { "{": "}", "[": "]" };
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{" || ch === "[") stack.push(CLOSE[ch]);
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) return src.slice(open, i + 1);
      if (stack.length === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

/** How many `$inc`/`$set`/`$setOnInsert` documents in `src` carry a `revenue` key? */
function countUpdateWrites(src: string): number {
  let n = 0;
  UPDATE_DOC_START.lastIndex = 0;
  for (let m = UPDATE_DOC_START.exec(src); m; m = UPDATE_DOC_START.exec(src)) {
    if (REVENUE_KEY.test(balancedSpan(src, m.index + m[0].length - 1))) n++;
  }
  return n;
}

/** How many `insertOne`/`insertMany` arguments in `src` carry a `revenue` key? */
function countInsertWrites(src: string): number {
  let n = 0;
  INSERT_DOC_START.lastIndex = 0;
  for (let m = INSERT_DOC_START.exec(src); m; m = INSERT_DOC_START.exec(src)) {
    if (REVENUE_KEY.test(balancedSpan(src, m.index + m[0].length - 1))) n++;
  }
  return n;
}

/** How many indirect `corporateSectors` inserts (variable argument) does `src` make? */
function countIndirectInserts(src: string): number {
  return src.match(new RegExp(INDIRECT_INSERT.source, "g"))?.length ?? 0;
}

/**
 * The total number of revenue-WRITE SITES this guard can see in one file.
 *
 * This is the quantity the registry PINS. See the `writeSites` field on
 * ALLOWED_WRITERS for why.
 */
function countRevenueWriteSites(src: string): number {
  return countUpdateWrites(src) + countInsertWrites(src) + countIndirectInserts(src);
}

type WriterStatus =
  /** Writes revenue only below the plants tier; the plants path moves capacity. */
  | "plants-gated"
  /**
   * Not yet reviewed against plants. Listed so it cannot grow silently, and so
   * the remaining work is visible. Owned by the ownership/transfer sweeps.
   */
  | "pending-review";

interface WriterEntry {
  /** Pinned revenue-write site count so newly added un-gated writes fail CI review. */
  writeSites: number;
  status: WriterStatus;
  reason: string;
}

const ALLOWED_WRITERS: Record<string, WriterEntry> = {
  "scripts/sim/bankingParameterSetup.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Isolated banking sensitivity fixture seeds authoritative capitalStock=250 with a " +
      "legacy revenue nameplate. financialSectorCapacityUnits uses the positive stock; " +
      "the replay runs banking/solvency only and journals cash independently of sector revenue.",
  },
  // ─── Reviewed and gated (this sweep) ─────────────────────────────────────
  "src/lib/nationalization/reverseNationalization.ts": {
    writeSites: 4,
    status: "plants-gated",
    reason:
      "Hand-back restores formerCapitalStock alongside formerRevenue, so under " +
      "plants the nameplate is restated from the restored capacity next turn and " +
      "the revenue write is the legacy view, not the quantity. A merged holding " +
      "splits revenue and capitalStock together in the same write, on the survivor " +
      "and on the returned row.",
  },
  "src/lib/turn/corporation/rdInnovation.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "R&D breakthrough boosts capitalStock under plants, revenue below it.",
  },
  "src/lib/turn/corporation/corporationSectorShed.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "Vacant/inactive-CEO shed moves capacity units to pool headroom under plants.",
  },
  "src/lib/corporations/commands/plantSectorSplitAttempt.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Whole-plant split (player route and NPP attacks) is plants-only; a new row starts at zero revenue and the turn derives its revenue from transferred whole plants.",
  },
  "src/lib/turn/nppCorporateAttacks.ts": {
    writeSites: 4,
    status: "plants-gated",
    reason:
      "Revenue capture runs only below plants; under plants NPP attacks run the shared whole-plant split.",
  },
  "src/lib/corporations/moveSector.ts": {
    writeSites: 2,
    status: "plants-gated",
    reason: "Sector transfers merge capitalStock + buildQueue under plants, not revenue.",
  },

  // ─── Reviewed by the concurrent plants sweeps (already plants-aware) ─────
  "src/lib/corporations/siteCashMutation.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Atomic insertion of the existing plants-aware founding image from expandSector or strategyBuildSite. Capacity and construction queues determine plants revenue on the next turn; this boundary changes no nameplate arithmetic.",
  },
  "src/lib/admin/spawnNppCorporation.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "NPP corp spawn; plants-aware sector creation.",
  },
  "src/lib/nationalization/siteAbsorption.ts": {
    writeSites: 2,
    status: "plants-gated",
    reason: "Nationalization ownership transfer; plants-aware.",
  },
  "src/lib/nationalization/nationalizeSectorWide.ts": {
    writeSites: 3,
    status: "plants-gated",
    reason:
      "Sector-wide nationalization. The revenue writer is plants-gated off `plantsEnabled`: the carve into the NatCorp moves the donor's sliced plant state (capitalStock haircut by NATIONALIZATION_REVENUE_HAIRCUT, CIP and build orders at full value) and the donor keeps the 1−f complement, so capacity is conserved.",
  },
  "src/lib/nationalization/privatizeAsset.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "Privatization; plants-aware.",
  },
  "src/lib/corporations/nppPickup.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "NPP pickup of leaving plants. Only runs under plants (`plantsEnabled`); the new " +
      "receiver row's revenue is the donor's host-currency nameplate scaled with the " +
      "carved capacity and is restated from capitalStock on the next tick.",
  },

  // ─── Reviewed by the ownership/transfer sweep ────────────────────────────
  "src/lib/corporations/commands/sectorOperations/buyListedSector.ts": {
    writeSites: 2,
    status: "plants-gated",
    reason:
      "Marketplace purchase; merge path folds capitalStock/buildQueue/CIP via mergeSectorPlantFields.",
  },
  "src/lib/corporations/commands/takeovers/hostileTakeover.ts": {
    writeSites: 2,
    status: "plants-gated",
    reason: "Hostile takeover; merge path folds plant state via mergeSectorPlantFields.",
  },
  "src/lib/corporations/subsidiaries/commands/spinOff.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "Spin-off re-points corporationId, so plant state rides along on the same doc.",
  },

  // ─── Reviewed by the P3b audit sweep ─────────────────────────────────────
  "src/lib/corporations/repairDuplicateSectors.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Duplicate-row heal is a MERGE; folds plant state via mergeSectorPlantFields before deleting.",
  },
  "src/lib/nationalization/seedToNatCorp.ts": {
    writeSites: 3,
    status: "plants-gated",
    reason:
      "NatCorp seeds grant capitalStock with nameplate revenue. Captured-site absorption merges the complete plant ledger before adding the donor nameplate and deleting the donor; funded sites use their settlement-aware transfer.",
  },
  "src/lib/remediation/defects/AHD-1271-merged-state-extraction.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Rebuilds extraction plants a country merge stranded, from the SAME seed path " +
      "(`generateCountryOwnedSeedData` -> `buildSector`) the SOE rebuild used, so " +
      "capitalStock is seeded in lockstep and the nameplate is restated from that " +
      "capacity next tick. Insert-only, and the sizing basis matches the sibling " +
      "sectors already in those states rather than inventing a mid-run valuation.",
  },

  // Additional writers uncovered by brace scanning across src and scripts:
  "src/lib/corporations/convertCorpCurrency.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Corp currency conversion rescales revenue only BELOW plants — at the plants tier " +
      "revenue is restated by the turn processor in the sector's host currency, so " +
      "rescaling it here would be overwritten anyway. Gated at the write.",
  },
  // ─── Found only once the detector learned about indirect inserts ─────────
  "src/lib/turn/corporation/corporationTurnPayouts.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "The turn orchestrator's `insertMany(nppNewSectors)` — the WRITE half of the NPP " +
      "founding insert whose docs are built in `nppCorporationBehavior`. Hidden from this " +
      "guard until it stopped requiring a literal document at the call site. Under plants " +
      "each doc's `revenue` is the legacy nameplate only: capitalStock 0, founding order " +
      "queued, CIP set, plantsStartTurn stamped, and sectorTurn restates revenue next tick.",
  },

  "scripts/migrations/heal-cross-border-sector-country-mismatches.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "One-off historical heal, outside the deploy chain. Pre-dates plants and is not " +
      "re-runnable against a plants world; retained for the audit trail only.",
  },
  "scripts/migrations/heal-sector-revenue-anchor-bug.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason: "One-off historical heal, outside the deploy chain. Pre-dates plants.",
  },
  "scripts/migrations/fixSeedSectorCurrencyDenomination.ts": {
    writeSites: 1,
    status: "plants-gated",
    reason:
      "Seed-sector denomination heal. Changes the CURRENCY the field is expressed in, " +
      "never the quantity, so it cannot double-count capacity. Gated twice against " +
      "plants: the whole run returns early when marketSystemMode is at the plants tier " +
      "(revenue is derived there and restated in host currency every turn), and any " +
      "individual row with `plantsStartTurn` stamped is skipped by the planner.",
  },
};

/** Writers in this sweep's territory: these MUST carry a documented plants gate. */
const MUST_BE_PLANTS_AWARE = [
  "src/lib/turn/corporation/rdInnovation.ts",
  "src/lib/turn/corporation/corporationSectorShed.ts",
  "src/lib/corporations/commands/plantSectorSplitAttempt.ts",
  "src/lib/turn/nppCorporateAttacks.ts",
  "src/lib/corporations/moveSector.ts",
  // Converted by the ownership/transfer sweep and the P3b audit sweep. Once a
  // writer is reviewed it belongs here, so a later edit that quietly drops the
  // gate fails this test instead of silently regressing.
  "src/lib/corporations/commands/sectorOperations/buyListedSector.ts",
  "src/lib/corporations/commands/takeovers/hostileTakeover.ts",
  "src/lib/corporations/subsidiaries/commands/spinOff.ts",
  "src/lib/corporations/repairDuplicateSectors.ts",
  "src/lib/nationalization/seedToNatCorp.ts",
  "src/lib/nationalization/siteAbsorption.ts",
  // Surfaced only when the detector stopped being a regex — both were writing
  // the field in shapes the old pattern could not see.
  "src/lib/corporations/convertCorpCurrency.ts",
  // (`nppCorporationBehavior.ts` was here too — see the note in ALLOWED_WRITERS
  // for why it no longer writes the field at all.)
  // Surfaced by the indirect-insert rule.
  "src/lib/turn/corporation/corporationTurnPayouts.ts",
  // The two nationalization writers. These were the guard's own worked example
  // of the failure it exists to prevent (see the attestation note below):
  // `nationalizeSectorWide` sat in ALLOWED_WRITERS, registered green, while BOTH
  // of its revenue writes were completely un-gated. Both files are now gated and
  // attested, so they belong in the enforced list — leaving them out means the
  // one regression this guard was written for is still the one it cannot catch.
  "src/lib/nationalization/nationalizeSectorWide.ts",
  // Merged-state extraction heal: seeds plants on the same capacity basis as neighbors.
  "src/lib/remediation/defects/AHD-1271-merged-state-extraction.ts",
  "src/lib/nationalization/privatizeAsset.ts",
  "src/lib/corporations/nppPickup.ts",
];

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // Test fixtures and benchmarks seed documents; they are not game writers.
      if (entry !== "node_modules" && entry !== "__fixtures__" && entry !== "__perf__")
        collectSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      // POSIX separators regardless of host: ALLOWED_WRITERS is keyed with "/",
      // and on Windows `join` yields "\" — which made every file read as an
      // unregistered writer and every registry entry as stale.
      acc.push(full.split(sep).join("/"));
    }
  }
  return acc;
}

function findRevenueWriters(): string[] {
  const out: string[] = [];
  for (const file of [...collectSourceFiles("src"), ...collectSourceFiles("scripts")]) {
    const src = readFileSync(file, "utf8");
    // Only files that actually touch the collection — `revenue` is a field on
    // unownedSectors, states, budgets and several DTOs too.
    if (!src.includes("corporateSectors")) continue;
    if (countRevenueWriteSites(src) > 0) out.push(file);
  }
  return out.sort();
}

describe("corporateSectors.revenue writer registry", () => {
  let writers: string[];
  beforeAll(() => {
    writers = findRevenueWriters();
  }, 60_000);
  it("has no unregistered writer", () => {
    const unregistered = writers.filter((f) => !(f in ALLOWED_WRITERS));
    expect(
      unregistered,
      "New write site(s) to corporateSectors.revenue.\n" +
        "Under plants that field is DERIVED from capitalStock and is restated every turn,\n" +
        "so this write is either erased or double-counted. Move the quantity onto capacity,\n" +
        "or gate the revenue write on the market tier — then register the file in\n" +
        "ALLOWED_WRITERS with a reason:\n" +
        unregistered.join("\n")
    ).toEqual([]);
  });

  it("has no stale registry entry", () => {
    const actual = new Set(writers);
    const stale = Object.keys(ALLOWED_WRITERS).filter((f) => !actual.has(f));
    expect(
      stale,
      `Registered file(s) no longer write corporateSectors.revenue — drop them:\n${stale.join("\n")}`
    ).toEqual([]);
  });

  it("no attested file has grown or lost a revenue-write site", () => {
    // LINE-COUNT PINNING — see the `writeSites` doc on WriterEntry.
    //
    // Reported as one aggregated diff rather than an assertion per file so a
    // sweep that legitimately moves several sites shows the whole picture at
    // once, with the numbers to paste back into the registry.
    const drift: string[] = [];
    for (const [file, entry] of Object.entries(ALLOWED_WRITERS)) {
      let src: string;
      try {
        src = readFileSync(file, "utf8");
      } catch {
        continue; // a deleted file is assertion 2's job to report, not this one
      }
      const actual = countRevenueWriteSites(src);
      if (actual !== entry.writeSites) {
        drift.push(`  ${file}: registered ${entry.writeSites}, found ${actual}`);
      }
    }
    expect(
      drift,
      "Revenue-write site COUNT changed in already-registered file(s).\n" +
        "The per-file `PLANTS-GATED:` attestation cannot see a new write added to a file\n" +
        "that was already attested, so the count is pinned instead. If you ADDED a write:\n" +
        "confirm it is gated on the market tier (or moves capacity instead of revenue),\n" +
        "extend that file's `reason` to cover it, then update `writeSites`. If you REMOVED\n" +
        "one, just update `writeSites`.\n" +
        drift.join("\n")
    ).toEqual([]);
  });

  it("every reviewed writer in this sweep carries a documented plants gate", () => {
    // Require an explicit PLANTS-GATED attestation comment per reviewed writer file;
    // combined with `writeSites` site-count pinning, new unreviewed writes fail this check.
    const PLANTS_MARKER = "PLANTS-GATED:";
    const missing = MUST_BE_PLANTS_AWARE.filter(
      (f) => !readFileSync(f, "utf8").includes(PLANTS_MARKER)
    );
    expect(missing, `Missing a plants gate / rationale:\n${missing.join("\n")}`).toEqual([]);
    for (const file of MUST_BE_PLANTS_AWARE) {
      expect(ALLOWED_WRITERS[file]?.status).toBe("plants-gated");
    }
  });
});
