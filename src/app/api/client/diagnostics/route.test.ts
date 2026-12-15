import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_DIAGNOSTICS_MAX_BYTES } from "@/lib/clientDiagnostics";
import { getDb } from "@/lib/mongodb";
import { clientDiagnosticsCollection } from "@/lib/db/repositories/clientDiagnostics";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/repositories/clientDiagnostics", () => ({
  clientDiagnosticsCollection: vi.fn(),
}));

const insertOne = vi.fn();
const headers = { "content-type": "application/json" };
const validReport = {
  schemaVersion: 1,
  clientVersion: "1.2.3",
  reason: "manual",
  message: "Client report",
  logLines: [],
  occurredAt: "2026-12-15T00:00:00.000Z",
};

describe("client diagnostics intake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(clientDiagnosticsCollection).mockReturnValue({ insertOne } as unknown as ReturnType<
      typeof clientDiagnosticsCollection
    >);
  });

  it("stores a valid report and responds with a no-store acknowledgement", async () => {
    const response = await POST(
      new Request("https://example.com/api/client/diagnostics", {
        method: "POST",
        headers,
        body: JSON.stringify(validReport),
      })
    );
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(insertOne).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(validReport));
  });

  it("cancels a chunked body that exceeds the byte limit before storing anything", async () => {
    const chunk = new TextEncoder().encode("é".repeat(CLIENT_DIAGNOSTICS_MAX_BYTES / 4));
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(chunk);
    });
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    const request = new Request("https://example.com/api/client/diagnostics", {
      method: "POST",
      headers,
      body,
      // @ts-expect-error undici requires duplex for a streamed body.
      duplex: "half",
    });
    const text = vi.spyOn(request, "text").mockRejectedValue(new Error("Unexpected text read"));

    const response = await POST(request);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "Request body too large" });
    expect(pull).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(["{", "{}"])("preserves the generic 400 for invalid reports (%s)", async (body) => {
    const response = await POST(
      new Request("https://example.com/api/client/diagnostics", { method: "POST", headers, body })
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Invalid report" });
    expect(getDb).not.toHaveBeenCalled();
  });
});
