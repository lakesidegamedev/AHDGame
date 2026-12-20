import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";

const { runMigrationsMock } = vi.hoisted(() => ({
  runMigrationsMock: vi.fn().mockResolvedValue({
    ranIds: ["2026-09-03-repair-orphan-index-fund-state"],
    skippedIds: [],
    results: {},
    dryRun: false,
  }),
}));

vi.mock("./runner", () => ({ runMigrations: runMigrationsMock }));

import {
  REQUIRED_STARTUP_MIGRATIONS,
  REQUIRED_STARTUP_INDEX_MIGRATIONS,
  runRequiredStartupMigrations,
} from "./startupMigrations";

const findOne = vi.fn().mockResolvedValue(null);
const db = { collection: vi.fn(() => ({ findOne })) } as unknown as Db;

beforeEach(() => {
  runMigrationsMock.mockClear();
  findOne.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runRequiredStartupMigrations", () => {
  it("runs only the audited idempotent startup allowlist", async () => {
    await runRequiredStartupMigrations(db);

    expect(REQUIRED_STARTUP_MIGRATIONS.map((migration) => migration.id)).toEqual([
      "2026-12-17-prime-minister-succession-laws",
      "2026-12-01-dual-candidacy-guards",
      "2026-11-16-nationalization-site-identity",
      "2026-10-21-backfill-mechanical-law-types",
      "2026-11-09-successor-tax-types",
      "2026-10-14-contest-account-history",
      "2026-10-14-government-contract-bidding",
      "2026-10-15-income-tax-policy-parity",
      "2026-10-16-income-tax-tiers",
      "2026-09-03-equity-market-pools",
      "2026-09-03-repair-orphan-index-fund-state",
      "2026-09-10-provider-identity-indexes",
      "2026-09-11-central-bank-pricing-phase-in",
      "2026-09-30-long-horizon-telemetry-indexes",
      "2026-09-30-apple-provider-identity-index",
      "2026-09-17-uk-dual-ministry-role-slot",
      "2026-10-04-political-media-order-indexes",
      "2026-10-04-bank-treasury-trade-indexes",
      "2026-10-04-bank-prop-forex-fee-index",
      "2026-10-04-bank-failure-politics-index",
      "2026-10-04-construction-service-lease-index",
      "2026-10-04-media-product-projects-v1-index",
      "2026-10-04-manufacturing-product-projects-v2-index",
      "2026-10-04-underwriting-recovery-indexes",
      "2026-10-05-advertising-agreement-indexes",
      "2026-10-08-product-venture-indexes",
      "2026-10-09-campaign-field-office-indexes",
      "2026-11-30-party-funds-vote-index",
      "2026-10-09-market-cap-tick-indexes",
      "2026-10-10-supply-agreement-status-index",
      "2026-11-10-navair-basing-index",
      "2026-10-09-corporate-fund-positions",
      "2026-10-09-subhour-wiki-cadence",
      "2026-10-15-live-world-npp-autonomy-v6",
      "2026-10-16-scotus-career-achievements",
      "2026-10-23-bank-money-move-unprojected-index",
      "2026-11-26-supply-agreement-plan-index",
      "2026-11-26-cn-wiki-purge-availability",
      "2026-10-23-drop-log-text-indexes",
      "2026-11-09-jp-law-lean-effects",
      "2026-11-11-bucket-approvals-rename",
      "2026-11-11-region-group-drift-to-buckets",
      "2026-11-16-split-renewables-power-method",
      "2026-11-17-move-fracking-to-extraction",
      "2026-11-17-linear-build-delivery",
      "2026-11-20-corporations-wiki-margins",
      "2026-11-21-faq-party-leadership",
      "wartime-crisis-description",
      "crisis-fade-descriptions",
      "2026-12-01-funded-price-pace-decouple",
      "2026-12-14-unify-reset-treasury-cash",
      "2026-12-14-recover-treasury-receipts",
      "2026-12-16-founding-limit-wiki",
      "2026-12-17-house-apportionment-law",
      "2026-12-18-tax-rate-ceiling-100",
      "2026-12-20-cabinet-recharge-wiki",
      "2026-12-20-cabinet-recharge-six-turns-wiki",
    ]);
    expect(REQUIRED_STARTUP_MIGRATIONS.every((migration) => migration.idempotent)).toBe(true);
    expect(runMigrationsMock).toHaveBeenNthCalledWith(1, db, {
      migrations: [...REQUIRED_STARTUP_MIGRATIONS],
      dryRun: false,
    });
    expect(runMigrationsMock).toHaveBeenNthCalledWith(2, db, {
      migrations: [...REQUIRED_STARTUP_INDEX_MIGRATIONS],
      only: REQUIRED_STARTUP_INDEX_MIGRATIONS.map((migration) => migration.id),
      force: true,
      dryRun: false,
    });
    expect(REQUIRED_STARTUP_INDEX_MIGRATIONS.every((migration) => migration.idempotent)).toBe(true);
    expect(runMigrationsMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    "2026-12-01-cabinet-directives-index",
    "2026-12-01-npp-public-positions-index",
    "2026-12-16-turn-report-indexes",
    "2026-12-16-turn-queue-indexes",
    "2026-12-16-turn-history-indexes",
    "2026-12-17-loan-quote-indexes",
  ])("recreates %s after resets", async (migrationId) => {
    await runRequiredStartupMigrations(db);
    expect(REQUIRED_STARTUP_INDEX_MIGRATIONS.map((migration) => migration.id)).toContain(
      migrationId
    );
    expect(runMigrationsMock).toHaveBeenNthCalledWith(
      2,
      db,
      expect.objectContaining({
        only: expect.arrayContaining([migrationId]),
        force: true,
      })
    );
  });

  it("recreates the ledger turn-order index on every boot, past its marker", async () => {
    await runRequiredStartupMigrations(db);

    expect(REQUIRED_STARTUP_INDEX_MIGRATIONS.map((migration) => migration.id)).toContain(
      "2026-11-10-financial-tx-log-turn-order-index"
    );
    expect(runMigrationsMock).toHaveBeenNthCalledWith(
      2,
      db,
      expect.objectContaining({
        only: expect.arrayContaining(["2026-11-10-financial-tx-log-turn-order-index"]),
        force: true,
      })
    );
  });

  it.each(["1991-default", "2027-default"])(
    "restores insert-only bond pools for a fresh %s world despite surviving markers",
    async (preset) => {
      findOne.mockResolvedValue({ preset, currentTurn: 1 });
      await runRequiredStartupMigrations(db);
      expect(runMigrationsMock).toHaveBeenNthCalledWith(3, db, {
        migrations: [expect.objectContaining({ id: "2026-09-03-bond-market-pools" })],
        only: ["2026-09-03-bond-market-pools"],
        force: true,
        dryRun: false,
      });
    }
  );

  it("does not bootstrap bond cash into an existing world", async () => {
    findOne.mockResolvedValue({ preset: "2027-default", currentTurn: 55 });
    await runRequiredStartupMigrations(db);
    expect(runMigrationsMock).toHaveBeenCalledTimes(2);
  });

  it("gates appropriations sponsor and period index migrations behind AHD_APPROPRIATIONS_START_TURN", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    await runRequiredStartupMigrations(db);
    const offOnly = runMigrationsMock.mock.calls[1]?.[1]?.only as string[];
    expect(offOnly).not.toContain("2026-12-07-federal-appropriations-sponsors");
    expect(offOnly).not.toContain("2026-12-07-appropriations-period-indexes");

    runMigrationsMock.mockClear();
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    await runRequiredStartupMigrations(db);
    const onOnly = runMigrationsMock.mock.calls[1]?.[1]?.only as string[];
    expect(onOnly).toContain("2026-12-07-federal-appropriations-sponsors");
    expect(onOnly).toContain("2026-12-07-appropriations-period-indexes");
  });
});
