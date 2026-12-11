import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("turn worker startup", () => {
  it.each([
    { AUTH_SECRET: "valid-test-only-signing-secret", MONGODB_URI: "" },
    { AUTH_SECRET: "", MONGODB_URI: "mongodb://127.0.0.1:1/synthetic" },
  ])("exits before scheduling with incomplete production settings", (settings) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/turn-worker.ts"], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        CRON_OWNER: "worker",
        ADMIN_REGISTRATION_KEY: "synthetic-only",
        CRON_SECRET: "synthetic-only",
        ...settings,
      },
      timeout: 15_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Invalid multiplayer startup configuration");
    expect(result.stderr).toContain(settings.AUTH_SECRET ? "MONGODB_URI" : "AUTH_SECRET");
    expect(result.stdout).not.toContain("owns the cron schedule");
  });
});
