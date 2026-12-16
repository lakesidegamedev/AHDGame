/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.fn();
vi.mock("@/lib/observability/sentryClientLazy", () => ({
  captureClientException: (...args: unknown[]) => capture(...args),
}));

import { fetchMapJson, MapLoadError, resetMapLoadReports } from "./mapLoad";

beforeEach(() => {
  capture.mockClear();
  resetMapLoadReports();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchMapJson", () => {
  it("returns parsed json on success without reporting", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"a":1}')));
    await expect(fetchMapJson("/m.json")).resolves.toEqual({ a: 1 });
    expect(capture).not.toHaveBeenCalled();
  });

  it("reports url, status and origin on an http failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("no", { status: 404 })));
    await expect(fetchMapJson("/m.json", undefined, "world-topology")).rejects.toBeInstanceOf(
      MapLoadError
    );
    expect(capture).toHaveBeenCalledTimes(1);
    const ctx = capture.mock.calls[0][1];
    expect(ctx.extra.url).toBe("/m.json");
    expect(ctx.extra.status).toBe(404);
    expect(ctx.extra.origin).toBe(window.location.origin);
    expect(ctx.tags.phase).toBe("world-topology");
  });

  it("reports network level failures, such as a blocked cross-origin request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(fetchMapJson("https://cdn.example/m.json")).rejects.toBeInstanceOf(MapLoadError);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][1].extra.status).toBeNull();
  });

  it("reports a given url and phase once per session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await fetchMapJson("/m.json").catch(() => {});
    await fetchMapJson("/m.json").catch(() => {});
    expect(capture).toHaveBeenCalledTimes(1);
  });
});

describe("map request cancellation", () => {
  it("rethrows browser aborts without reporting or consuming the failure deduplication key", async () => {
    const abort = new DOMException("The user aborted a request.", "AbortError");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(abort).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    );
    await expect(fetchMapJson("/m.json")).rejects.toBe(abort);
    expect(capture).not.toHaveBeenCalled();
    await expect(fetchMapJson("/m.json")).rejects.toBeInstanceOf(MapLoadError);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("does not report an abort forwarded by a map caller", async () => {
    const { reportMapLoadFailure } = await import("./mapLoad");
    reportMapLoadFailure(
      "world",
      "/m.json",
      new DOMException("The user aborted a request.", "AbortError")
    );
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(["TimeoutError", "AbortError"])(
    "reports an expired map deadline even when fetch throws %s",
    async (name) => {
      const controller = new AbortController();
      controller.abort(new DOMException("deadline exceeded", "TimeoutError"));
      vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockRejectedValue(new DOMException("The user aborted a request.", name))
      );
      await expect(fetchMapJson("/m.json")).rejects.toBeInstanceOf(MapLoadError);
      expect(capture).toHaveBeenCalledTimes(1);
    }
  );
});

it("reports invalid map JSON and custom aborts as failures", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("invalid json"))
      .mockRejectedValueOnce(new DOMException("unexpected custom cancellation", "AbortError"))
  );
  await expect(fetchMapJson("/invalid.json")).rejects.toBeInstanceOf(MapLoadError);
  await expect(fetchMapJson("/custom.json")).rejects.toBeInstanceOf(MapLoadError);
  expect(capture).toHaveBeenCalledTimes(2);
});
