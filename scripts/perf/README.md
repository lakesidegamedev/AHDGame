# Performance qualification

Turn-phase profiling commands (`one-turn.ts`, `trace-callsites.ts`) are described in [AGENTS.md](../../AGENTS.md#turn-phase-performance-rules). Lighthouse budgets live in [`lighthouse/`](./lighthouse/README.md).

## Money-movement primitive qualification

The corporation payout primitive pilot runs with
`npx tsx scripts/perf/money-move-qualification.ts --receipt receipt.json`.
Run the identical harness in the baseline and candidate source worktrees; add
`--baseline baseline.json` to the candidate command. It uses an owned temporary
Mongo process and synthetic holders, never a configured database. Seven cases
cover 3/12/120 holders, zero/3 ms simulated latency per awaited DB operation,
duplicate replay and a lost credit acknowledgement. This qualifies the money
move primitive, not a whole corporation phase or world.

Each run has a ten-minute cap and stops its owned storage process on timeout.
The receipt pins source, fixture, harness, dependencies and runtime; compares
explicit balances, settled keys and journal legs; and records existing profiler
counts, returned BSON bytes/documents, Node lifetime peak RSS and heap used.
Node RSS excludes Mongo and host memory. For ordinary payouts, the matched
baseline caps commands, returned documents and bytes. A lost bulk-write
acknowledgement interrupts multiple credits, while a lost scalar-write
acknowledgement interrupts one: recovery cost is diagnostic because interrupted
states differ; final outputs must still match. Node peak RSS permits 25% process startup noise;
wall clock is diagnostic. The existing whole corporation phase command budget
also remains a ceiling, not proof that a whole phase fits. Never increase a
budget just to make qualification pass.

## Producer market close

Run `npx tsx scripts/perf/producer-close.ts` offline. It compares separate
group rebates and reporting with a shared replay at two sizes and two shares
of group orders. Each comparison checks exact cash, rebates and summaries, and
counts receipt passes. The times are medians of nine alternating runs after two
warmups. This measures the group calculations only. No database is needed.

For new closing calculations that depend on the buyer, register a collector
in the existing `collectBuyerTrades` call. Keep only the totals needed at close.
The `producerMarket.close.buyerTrades` substep is included in close time.

## Lightweight turn-time proof kit

`scripts/perf/turn-proof.ts` benchmarks a single phase or substep slice across
a baseline and candidate worktree, checks strict canonical state parity, and
projects solo lower-bound and barrier-aware turn-time savings from turn logs.

- List registered slices:
  `npx tsx scripts/perf/turn-proof.ts --list`
- Run a matched slice comparison (alternating `B, C, C, B, ...` pairs after one
  profiled pass and warmups per side):
  `npx tsx scripts/perf/turn-proof.ts --slice <name> --baseline <dir> --candidate <dir> [--pairs 5] [--warmup 1] [--latency-ms 1] [--turn-logs <json>] [--source-uri <local-uri>] [--mongo-uri <local-uri>] [--docker-mongo] [--out <receipt.json>]`
- Combine saved receipts and optional concurrency overlaps against turn logs:
  `npx tsx scripts/perf/turn-proof.ts --project-only --turn-logs <json> --receipts <r1.json,r2.json> [--overlap <phase:target,...>] [--out <summary.json>]`

Mongo slices use strictly loopback backends only (`--mongo-uri` with a fresh
dropped temp database, local `mongod` on `PATH`, or an ephemeral loopback-bound
Docker `mongo:7` replica set removed on exit). Protected database names such as
only scratch databases prefixed with `ahd_turn_proof_` are accepted as write targets; `--source-uri`
copies only a slice's declared read/write collections read-only.

On parity mismatch the runner persists temporary canonical dumps, prints the
first 20 diffs, removes temp files, and exits with code `1`. Slice definitions
live in `scripts/perf/turn-proof-slices.ts`, worker execution in
`scripts/perf/turn-proof-worker.ts`, and pure critical-path projection in
`scripts/perf/turnCriticalPath.ts`.
