import { afterEach, expect, it, vi } from "vitest";
import { submitVote, type VoteRequest } from "./submitVote";

afterEach(() => vi.unstubAllGlobals());

const request: VoteRequest = { action: "vote", vote: "against", isOtherChamber: true };

it.each([503, 408, 0])(
  "refreshes once and never repeats a vote after a lost response (%i)",
  async (status) => {
    const post = vi.fn(async () => {
      if (!status) throw new Error("offline");
      return new Response("", { status });
    });
    vi.stubGlobal("fetch", post);
    const refresh = vi.fn(async () => true);
    expect((await submitVote("7", request, refresh)).kind).toBe("refreshed");
    expect(post).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  }
);

it("keeps the write locked if the game cannot confirm the current record", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  expect((await submitVote("7", request, async () => false)).kind).toBe("unavailable");
});

it("keeps the server message and the existing override payload", async () => {
  const post = vi.fn(async () => Response.json({ message: "Override recorded" }));
  vi.stubGlobal("fetch", post);
  const override = { action: "veto_override_vote", vote: "for" } as const;
  expect(await submitVote("7", override, async () => true)).toEqual({
    kind: "confirmed",
    message: "Override recorded",
  });
  expect(post).toHaveBeenCalledWith(
    "/api/congress/bills/7",
    expect.objectContaining({ body: JSON.stringify(override) })
  );
});

it("reports an explicit rejection without claiming a vote was recorded", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Closed" }, { status: 403 }))
  );
  const refresh = vi.fn(async () => true);
  expect((await submitVote("7", request, refresh)).kind).toBe("rejected");
  expect(refresh).not.toHaveBeenCalled();
});
