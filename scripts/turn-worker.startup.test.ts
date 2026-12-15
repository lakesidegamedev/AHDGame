import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeCronJobs } from "@/lib/cron";
import { main } from "./turn-worker";

vi.mock("@/lib/cron", () => ({ initializeCronJobs: vi.fn() }));

describe("turn worker startup", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { AUTH_SECRET: "valid-test-only-signing-secret", MONGODB_URI: "" },
    { AUTH_SECRET: "", MONGODB_URI: "mongodb://127.0.0.1:1/synthetic" },
  ])("rejects startup before scheduling with incomplete production settings", async (settings) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_OWNER", "worker");
    vi.stubEnv("SINGLEPLAYER", undefined);
    vi.stubEnv("DISABLE_DEV_BACKGROUND", undefined);
    vi.stubEnv("MONGO_URL", undefined);
    vi.stubEnv("AUTH_SECRET", settings.AUTH_SECRET);
    vi.stubEnv("MONGODB_URI", settings.MONGODB_URI);

    const missingSetting = settings.AUTH_SECRET ? "MONGODB_URI" : "AUTH_SECRET";
    await expect(main()).rejects.toThrow(
      `Invalid multiplayer startup configuration: ${missingSetting}`
    );
    expect(initializeCronJobs).not.toHaveBeenCalled();
  });
});
