import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runDoctor } from "./doctor.mjs";

const validEnv = {
  MONGODB_URI: "mongodb://doctor-user:doctor-password@localhost:27017/doctor",
  AUTH_SECRET: "doctor-auth-placeholder",
  ADMIN_REGISTRATION_KEY: "doctor-admin-placeholder",
  CRON_SECRET: "doctor-cron-placeholder",
};

async function checkDoctor(
  env: Record<string, string | undefined>,
  args: string[] = [],
  files: Record<string, string> = {}
) {
  const cwd = mkdtempSync(join(tmpdir(), "ahd-doctor-"));
  try {
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(join(cwd, file), contents);
    }
    return await runDoctor({ cwd, exportedEnv: { PATH: cwd, ...env }, args });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("doctor", () => {
  it("passes with exported variables and --skip-db", async () => {
    const { exitCode, output } = await checkDoctor(validEnv, ["--skip-db"]);

    expect(exitCode).toBe(0);
    expect(output).toMatch(/Check +Status +Details/);
    expect(output).toMatch(/\.env \/ \.env\.local +WARN +MISSING/);
    expect(output).toMatch(/MONGODB_URI \/ MONGO_URL +PASS +SET/);
    expect(output).toMatch(/MongoDB ping +SKIP/);
    for (const secret of ["doctor-password", ...Object.values(validEnv)]) {
      expect(output).not.toContain(secret);
    }
  });

  it("fails for missing or short required values without printing secrets", async () => {
    const shortAuth = "short-auth";
    const { exitCode, output } = await checkDoctor(
      { AUTH_SECRET: shortAuth, ADMIN_REGISTRATION_KEY: validEnv.ADMIN_REGISTRATION_KEY },
      ["--skip-db"]
    );

    expect(exitCode).toBe(1);
    expect(output).toMatch(/MONGODB_URI \/ MONGO_URL +FAIL +MISSING/);
    expect(output).toMatch(/AUTH_SECRET +FAIL +LENGTH 10 \(min 16\)/);
    expect(output).toMatch(/CRON_SECRET +FAIL +MISSING/);
    expect(output).not.toContain(shortAuth);
    expect(output).not.toContain(validEnv.ADMIN_REGISTRATION_KEY);
  });

  it("loads local env files and accepts the legacy Mongo alias in CI", async () => {
    const { exitCode, output } = await checkDoctor(
      { CI: "true", CRON_SECRET: validEnv.CRON_SECRET },
      [],
      {
        ".env": `MONGO_URL=${validEnv.MONGODB_URI}\nAUTH_SECRET=short\nCRON_SECRET=\n`,
        ".env.local": `AUTH_SECRET=${validEnv.AUTH_SECRET}\nADMIN_REGISTRATION_KEY=${validEnv.ADMIN_REGISTRATION_KEY}\n`,
      }
    );

    expect(exitCode).toBe(0);
    expect(output).toMatch(/\.env \/ \.env\.local +PASS +\.env, \.env\.local/);
    expect(output).toMatch(/MONGODB_URI \/ MONGO_URL +PASS +SET/);
    expect(output).toMatch(/MongoDB ping +SKIP/);
  });

  it("warns on a failed optional ping without surfacing driver diagnostics", async () => {
    const malformedUri = "invalid-mongo-uri-placeholder";
    const { exitCode, output } = await checkDoctor({ ...validEnv, MONGODB_URI: malformedUri });

    expect(exitCode).toBe(0);
    expect(output).toMatch(/MongoDB ping +WARN +Ping failed/);
    expect(output).not.toContain(malformedUri);
  });
});
