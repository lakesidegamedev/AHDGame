import { describe, expect, it } from "vitest";
import {
  shouldStartHostedBackgroundServices,
  shouldRunCronInWebProcess,
  isCronWorkerProcess,
} from "./startupMode";

describe("startup mode", () => {
  it("does not run hosted seed, migration or cron work in singleplayer", () => {
    expect(shouldStartHostedBackgroundServices({ SINGLEPLAYER: "1" })).toBe(false);
  });

  it("does not run hosted background services when a dedicated worker opts out", () => {
    expect(
      shouldStartHostedBackgroundServices({
        NODE_ENV: "production",
        CRON_OWNER: "worker",
        DISABLE_DEV_BACKGROUND: "1",
      })
    ).toBe(false);
  });

  it("keeps hosted background services enabled in production", () => {
    expect(shouldStartHostedBackgroundServices({})).toBe(true);
  });

  it("honors the background opt-out for a configured worker", () => {
    expect(
      shouldStartHostedBackgroundServices({ CRON_OWNER: "worker", DISABLE_DEV_BACKGROUND: "1" })
    ).toBe(false);
  });
});

describe("cron ownership", () => {
  it("keeps web running cron when nothing is configured", () => {
    // THE DEFAULT, and the one that matters most. Until the worker service exists,
    // every environment must behave exactly as it does today.
    expect(shouldRunCronInWebProcess({})).toBe(true);
    expect(isCronWorkerProcess({})).toBe(false);
  });

  it("hands cron to the worker when one is declared", () => {
    expect(shouldRunCronInWebProcess({ CRON_OWNER: "worker" })).toBe(false);
    expect(isCronWorkerProcess({ CRON_OWNER: "worker" })).toBe(true);
  });

  it("rejects missing and invalid production ownership", () => {
    for (const CRON_OWNER of [undefined, "Worker", "", "wroker"]) {
      expect(() => shouldRunCronInWebProcess({ NODE_ENV: "production", CRON_OWNER })).toThrow();
    }
    expect(shouldRunCronInWebProcess({ NODE_ENV: "production", CRON_OWNER: "none" })).toBe(false);
    expect(shouldRunCronInWebProcess({ NODE_ENV: "production", CRON_OWNER: "web" })).toBe(true);
  });

  it("still respects the local and singleplayer opt-outs", () => {
    expect(shouldRunCronInWebProcess({ DISABLE_DEV_BACKGROUND: "1" })).toBe(false);
    expect(shouldRunCronInWebProcess({ SINGLEPLAYER: "1" })).toBe(false);
  });
});
