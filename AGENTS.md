# AGENTS.md

Guidance for AI coding agents working in this repository. Humans: read
[CONTRIBUTING.md](./CONTRIBUTING.md) first; this file assumes it.

A House Divided is a live game with real players and a persistent economy.
Treat every change as production-bound.

## Ground rules

- **Never commit secrets, credentials, tokens, or connection strings.** Push
  protection and secret scanning are on and will block you; do not work around
  them. `.env.local` is git-ignored and stays that way.
- **Never commit player data or personal information.**
- **Never open a public issue for a vulnerability or game exploit.** See
  [SECURITY.md](./.github/SECURITY.md).
- Match the surrounding code. Strict TypeScript, Zod on all request bodies,
  and no new dependencies without discussion. Prefer collection getters under
  `src/lib/db/collections` when one exists; typed direct
  `db.collection<T>("name")` access is also established. Do not invent a
  repository layer.
- No em dashes or en dashes in player-facing copy, in any language.

## Producer market vs. legacy clearing

Whenever `gameConfig.marketSystemMode === "plants"` and `turn >= gameConfig.producerMarketLiveFromTurn` (`fundedProducerTurn === true` in `src/lib/turn/corporation/index.ts`), all non-media production and goods allocation run exclusively on the **funded producer market**:

- **Default to the funded market engine** for investigations and fixes: `src/lib/market/producerMarket/` (including `productionInputOrders.ts`, `rules.ts`, and `rust/producer-market-core/`), `src/lib/turn/corporation/fundedProducerTurn.ts`, `src/lib/turn/corporation/settleFundedProducerTurn.ts`, and `src/lib/corporations/groups/rules/fundedGroupSupply.ts` + `fundedGroupSupplyHost.ts`.
- **Legacy `clearing.ts` / `clearingPrePass.ts` is retired for physical goods.** In `clearingPrePass.ts`, `const clears = !fundedProducerTurn || sector.sectorType === "media"`, so `src/lib/corporations/clearing.ts`, `groupSupplyContext.ts`, and `marketCoordination.ts` only clear `media` (`advertising`) or turns before `producerMarketLiveFromTurn`.
- `index.ts` still calls `runClearingPrePass` on every turn (so `media` still clears and `groupForecastWriteOps` still stamps a legacy `groupSupplyBasis` header with `books: []`). Never mistake those legacy files or passing unit tests under `clearing.ts` / `marketCoordination.ts` for the live physical goods pipeline.

## Every number must still line up

Any change that creates, moves or removes a quantity players can see (supply,
demand, money, prices, votes, seats, members, anything with a total) must keep
every screen and API that shows it reconciled. This applies to small changes
too, such as adding demand or adding votes to candidates.

- Each source of the number is its own labelled row wherever the total is
  shown (for example real producers, background economy, imports, exports).
  The visible rows add up to the visible total.
- One definition per figure. A screen must not invent its own version of a
  total ("demand minus exports plus imports"). Use the shared builder; if none
  exists, create one and point every screen at it.
- Same unit everywhere, and say which (per turn, per day).
- Add a reconciliation test: displayed rows sum to the displayed total, using a
  fixture that includes the new source.
- Before calling the work done, open one affected screen on the running game
  and check that it adds up.

## Systems need a portable rules core

Every system's rules (formulas, eligibility, resolution, state transitions) must
be able to run outside this server process. The hourly turn loop is one host for
them, the headless harness in `scripts/sim/` is another, and further hosts are
planned. Running a system somewhere new has to be a copy of its rules module,
not a rewrite of it, so architect for that from the start.

New systems, and materially reworked formulas in existing ones, split in two:

- **Rules**, in `rules.ts` or a `rules/` directory beside the system
  (`src/lib/pensions/rules.ts` is the model). Plain data in, plain data out.
  Randomness arrives as an injected rng, time arrives as the turn number or the
  in-game date, ids are strings.
- **Shell**, the turn phase or API route. It loads documents, calls the rules,
  writes results, emits notifications, and owns everything ambient.

The architecture audit blocks anything in the rules zone that reaches for the
database, the wall clock, `Math.random()`, `process.env`, the network, Sentry,
or `@/app`, and anything `async` there. Those are not style nits: each one is a
line that has to be rewritten wherever the system runs next.

Existing systems are not being retrofitted in bulk. The rule bites on what you
touch: if your change adds or reworks a formula, that formula lands in `rules/`.

## Comments

Explain why, not history. No dates, issue or ticket numbers, or change narration
("previously", "used to", "the owner decided") in code comments: that belongs in
commits, PRs and changelogs. Keep comments short and prefer a clear name. The
comment ratchet in `npm run architecture:contracts` fails a file that gains
overlong blocks or narrative lines; after cleanups run
`npm run comment:ratchet:lower`. See [CONTRIBUTING.md](./CONTRIBUTING.md#code-comments).

## Commands

```bash
npm ci                 # install
npm run check:changed  # every architecture rule, plus types, lint and format of what you changed
npm run lint           # eslint
npm run format:check   # prettier
npm run typecheck      # tsc --noEmit
npm run test:run       # unit + integration tests
npm run verify         # lint + format + typecheck + architecture audit + tests
npm run verify:build   # Next build used by CI
npm run build          # Next build + postbuild quality publishing
```

## The CI gate

Before every push run `npm run check:changed`. It takes about a minute and the
pre-push hook runs it for you. Do not run the whole type check, test suite or
build by habit: CI does that. Run them only when a change is so wide that the
short check says it left something out, and then once.

A pull request must pass:

1. **`verify`**: aggregates the CI jobs (lint with architecture audit, format, typecheck, sharded tests, Next build, federation transactions). This is the required gate.
2. **`verify:build`**: the Next build run by CI. `npm run build` also runs postbuild quality publishing.
3. **Semgrep `custom-rules`** — project-specific rules in `.github/semgrep.yml`. A hit here
   is a real bug, not a style nit; fix the code, do not silence the rule.
4. **Dependency Review** — fails on a new high-severity or license-incompatible
   dependency.
5. **PR Title** — must be a Conventional Commit (`feat:`, `fix:`, `ci:`, ...).
   Feature PRs squash-merge into `development`, so the **PR title becomes the
   commit message** on a permanent branch. Write it like one. Promotions
   (`development` to `main`) use merge commits, never squash.

The architecture audit runs in `verify` locally and in the CI lint job. New
findings your change introduces are yours to fix.

## Persistence and reset coverage

Run `npm run architecture:contracts` when adding persisted state or turn work.
Every production collection needs a lifecycle entry in the seed manifest.
Every GameState field needs an actual reset write or a named preservation reason.
Region state and political or macro metric fields need explicit reset coverage;
optional seed writes do not prove reset coverage.
New world collections need indexes in the bootstrap seed plan or a reviewed
primary-key policy; a migration marker alone cannot restore indexes after reset.
The contracts discover generic calls and forwarded collection names, and flag
new direct Mongo calls inside loops on the turn import graph. Collect ids and
batch reads and writes. The exact legacy boundaries record existing debt; do
not regenerate them to make a new violation pass. Any necessary exception must
explain its lifecycle or concurrency requirement in the PR.

## Turn phase performance rules

The hourly turn is the product. Every player waits on it in multiplayer and
clicks through it in singleplayer. Both deployments pay for command dispatch,
query execution, BSON encoding and decoding, and simulation CPU. The production
worker and MongoDB currently run in separate containers on the same host.

Use command counts to spot work that grows per row. Compare elapsed time on the
critical path, accounting for overlapping phases. Measure CPU, bytes and database
work on representative data. A small fixed loop and one query per player have
different costs, even though the architecture check flags both. Batch independent
operations while preserving order, transaction boundaries and recovery checks.

Rules for anything that runs inside `processTurn`:

1. **Project every read of a fat collection.** `npps` (never load
   `policies.domainPositions` unless you vote on bills), `corporateSectors`
   (`buildQueue`, `plantsPnl` only if you advance builds or price plants),
   `legislationTypes` (`policyOptions` only if you price laws).
   `src/simulation/engine/turnReadProjections.test.ts` fails the build on an
   unprojected read of these on the turn path; a full read that is genuinely
   needed carries a `// full-read(<collection>): <reason>` comment.
2. **No query per row.** Collect the ids, read once with `$in`, write once with
   `bulkWrite`. Every phase has a round-trip budget in
   `src/simulation/engine/turnPhaseBudgets.ts`. With driver command monitoring
   enabled, `runPhase` records `roundTrips` and `overBudget` on phase telemetry
   and warns when the count exceeds the budget. The production worker normally
   leaves monitoring off to avoid decoding replies twice. Missing counts mean
   the command volume is unknown.
   If your change legitimately needs more, raise the budget in the same PR with
   the measurement.
3. **Measure before and after.** On a local world:
   `AHD_TURN_ROUNDTRIP_PROFILE=1 npx tsx scripts/perf/one-turn.ts` prints
   bytes, documents and round trips per phase. To find which call site issues
   a per-row query: `TRACE_COLLECTIONS=<collection> npx tsx
scripts/perf/trace-callsites.ts`. For CPU: `--profile out.cpuprofile`.
   Quote bytes and round trips in the PR; local wall clock is noise.
4. **Ask whether the work means anything for one player.** Anti-abuse scans,
   alt detection and similar have nothing to detect in singleplayer and are
   skipped there; new cross-player subsystems should follow that pattern.

## What needs an issue before you build

Balance changes (economy constants, election math, demographic weights, action
costs), new mechanics, and schema changes under `src/lib/db/types`. Balance
changes need rules tests and live read-only evidence; a world simulation is
not a merge requirement. See CONTRIBUTING.md for the full policy.

## Keep touched issues current

Issue accounting is part of finishing the work, not a later cleanup task.

- Link every affected issue in the implementation PR.
- Before handing off or merging, update each touched issue with the verified
  completed substeps, source and test evidence, and every remaining acceptance
  criterion.
- Use `Closes #N` only when all acceptance criteria are met and verified. Partial
  work keeps the issue open and carries the `status: partial` label.
- When closing child issues, update the parent tracker or epic counts and status
  in the same pass.
- Do not describe the open issue count as the amount of untouched work. An open
  issue may be partially implemented, blocked, or awaiting verification.

## Where things live

- `src/app/api/**` — thin route handlers: auth guard, Zod parse, call into lib.
- `src/lib/**`: domain logic, one directory per system. Database collection getters live under `src/lib/db/collections`.
- `src/lib/turnSystem.ts` — the hourly turn processor; phases in
  `src/simulation/phases/`.
- `scripts/seeds/` — seed data; `scripts/seed/` — seed runners.
- `src/lib/seeds/wiki/` — player-wiki source content.

Deeper engineering docs: <https://docs.lakesidegames.net>.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
