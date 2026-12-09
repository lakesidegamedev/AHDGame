# Scripts

Run commands from the repository root. After installing dependencies and setting up your local environment, run `npm run doctor`. It checks Node.js, optional Cargo, required environment settings, and MongoDB connectivity without printing secret values. Use `npm run doctor -- --skip-db` to skip the MongoDB ping. See [local setup](../CONTRIBUTING.md) and [npm entry points](../package.json).

## Database and world

| Directory                               | Purpose                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`seed/`](./seed/)                      | Runnable seed commands, including `npm run seed` and `npm run seed:report`.                                                                                                                                              |
| [`seeds/`](./seeds/)                    | CLI seed inputs, compatibility exports, and seed data derivation tools. Canonical shared data lives in [`src/lib/seeds/`](../src/lib/seeds/) and country-specific data in [`src/lib/countries/`](../src/lib/countries/). |
| [`world/`](./world/)                    | Full world bootstrap, guarded reset and bootstrap, and reset rehearsal. The npm entry points are `bootstrap:full` and `reset-and-bootstrap`.                                                                             |
| [`reset/`](./reset/)                    | Opening-state audits and reset preflight checks.                                                                                                                                                                         |
| [`migrations/`](./migrations/README.md) | Deploy migrations, manual data backfills, and incident repairs. Start with `npm run migrate:dry-run` for the registry-managed migrations.                                                                                |
| [`utils/`](./utils/)                    | Shared CLI helpers, including the [MongoDB connector](./utils/db.ts).                                                                                                                                                    |

## Simulation and turn processing

| Directory                                 | Purpose                                                                                                                                                    |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`sim/`](./sim/README.md)                 | Headless world simulation, experiment planning, rules replays, and report collection. World simulation jobs use the sandbox queue described in its README. |
| [`turn/`](./turn/)                        | Sandbox turn recovery and resilience rehearsals, plus end-state comparison helpers.                                                                        |
| [`turn-engine/`](./turn-engine/README.md) | Turn engine parity benchmark. Compares v1 and v2 from identical sandbox snapshots.                                                                         |
| [`perf/`](./perf/README.md)               | Turn and database profiling, page-load measurements, and Lighthouse runs.                                                                                  |
| [`ledger/`](./ledger/)                    | Stock and flow evidence collection for ledger qualification.                                                                                               |

The production worker entry point is [`turn-worker.ts`](./turn-worker.ts), run by `npm run start:turn-worker`.

## Development and operations

| Directory                          | Purpose                                                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [`architecture/`](./architecture/) | Architecture contracts and regression baselines. `npm run architecture:audit` runs the audit and contracts.                 |
| [`ci/`](./ci/)                     | CI support, including typecheck partitioning, test sharding, and pull request guardrails.                                   |
| [`changelog/`](./changelog/)       | Unreleased note generation and validation, plus release tooling. See the [changelog guide](../content/changelog/README.md). |
| [`install/`](./install/)           | Dependency patches and checks run by `postinstall`.                                                                         |
| [`lint/`](./lint/)                 | Tooling for the numeric color lint baseline.                                                                                |
| [`ops/`](./ops/)                   | Local setup checks, operational diagnostics, and data preflight or monitoring tools.                                        |
| [`analytics/`](./analytics/)       | Deployment annotations for analytics.                                                                                       |
| [`audit/`](./audit/)               | Game data and rules audit suites.                                                                                           |
| [`debug/`](./debug/)               | Targeted diagnostics and repair utilities. Check the target database before running a repair.                               |
| [`remediation/`](./remediation/)   | CLI for the defect ledger.                                                                                                  |
| [`reports/`](./reports/)           | Architecture, content calendar, demographic, and fiscal reports.                                                            |
| [`verify/`](./verify/)             | Targeted checks for specific changes, including browser checks.                                                             |

For database tooling, start with [`utils/db.ts`](./utils/db.ts), [`migrations/`](./migrations/README.md), and [`world/`](./world/), depending on the operation. Deployment workflows live in [`.github/workflows/`](../.github/workflows/). The [build entry point](./build-with-cache-recovery.mjs) and [build cache cleanup](./clear-railway-build-cache.mjs) live directly under `scripts/`.

## Code generation and packaging

| Directory                          | Purpose                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------- |
| [`countries/`](./countries/)       | Country config generators, snapshot emission, and snapshot import checks. |
| [`geo/`](./geo/)                   | Map data preparation, GeoJSON generation, and population inputs.          |
| [`maps/`](./maps/)                 | Specialized geography generators for Canada and Soviet republics.         |
| [`analysis/`](./analysis/)         | Political positions atlas and data export.                                |
| [`i18n/`](./i18n/)                 | Client translation namespace tooling.                                     |
| [`landing/`](./landing/)           | Landing page CSS, client bundles, and globe poster assets.                |
| [`web/`](./web/)                   | Next.js web process launcher and cluster router.                          |
| [`singleplayer/`](./singleplayer/) | Singleplayer launch, new-game setup, packaging, and smoke checks.         |
