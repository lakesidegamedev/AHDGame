import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchMock = vi.fn((_url?: unknown, _opts?: unknown) =>
  Promise.resolve(new Response(null, { status: 204 }))
);

vi.stubGlobal("fetch", fetchMock);

import { alertOps } from "./alertOps";

describe("observability/alertOps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DISCORD_ALERT_WEBHOOK_URL = "https://discord.com/api/webhooks/test";
  });

  afterEach(() => {
    delete process.env.DISCORD_ALERT_WEBHOOK_URL;
  });

  it("sends a Discord webhook for fatal errors", () => {
    const err = new Error("Database exploded");
    alertOps(err, { level: "fatal", tags: { component: "turn" } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    const url = call[0] as string;
    const opts = call[1] as { method: string; body: string };
    expect(url).toBe("https://discord.com/api/webhooks/test");
    expect(opts.method).toBe("POST");
    const body = JSON.parse(opts.body);
    expect(body.embeds[0].title).toBe("🚨 Fatal Error");
    expect(body.embeds[0].description).toContain("Database exploded");
    expect(body.embeds[0].fields[0].value).toContain("component=turn");
  });

  it("does not send for non-fatal errors", () => {
    alertOps(new Error("mild issue"), { level: "error" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send when webhook URL is not configured", () => {
    delete process.env.DISCORD_ALERT_WEBHOOK_URL;
    alertOps(new Error("boom"), { level: "fatal" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs network failures without exposing the webhook URL", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchMock.mockRejectedValueOnce(
      new Error("network down: https://discord.com/api/webhooks/test")
    );
    alertOps(new Error("fatal thing"), { level: "fatal" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toHaveBeenCalledExactlyOnceWith("[ops-alert] Webhook delivery failed", {});
    log.mockRestore();
  });

  it("logs HTTP rejection without exposing the response body", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(new Response("redact this body", { status: 403 }));
    alertOps(new Error("fatal thing"), { level: "fatal" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toHaveBeenCalledExactlyOnceWith("[ops-alert] Webhook delivery failed", {
      status: 403,
    });
    log.mockRestore();
  });

  it("truncates long error messages", () => {
    const longMsg = "x".repeat(5000);
    alertOps(new Error(longMsg), { level: "fatal" });
    const call2 = fetchMock.mock.calls[0] as unknown[];
    const opts2 = call2[1] as { body: string };
    const body = JSON.parse(opts2.body);
    expect(body.embeds[0].description.length).toBeLessThan(2000);
  });
});
