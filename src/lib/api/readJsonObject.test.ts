import { describe, expect, it } from "vitest";
import { readJsonObject } from "./readJsonObject";

function reply(ok: boolean, body: string) {
  return {
    ok,
    json: async () => JSON.parse(body) as unknown,
  };
}

describe("readJsonObject", () => {
  it("returns the parsed object on a JSON success reply", async () => {
    const result = await readJsonObject(reply(true, '{"user":{"role":"player"}}'));
    expect(result).toEqual({
      ok: true,
      data: { user: { role: "player" } },
    });
  });

  it("keeps the server message on a JSON error reply", async () => {
    const result = await readJsonObject(
      reply(false, '{"error":"invalid","message":"Wrong password"}')
    );
    expect(result.ok).toBe(false);
    expect(result.data).toEqual({ error: "invalid", message: "Wrong password" });
  });

  it("returns null data when the reply is an HTML error page", async () => {
    const result = await readJsonObject(reply(true, "<html><body>502 Bad Gateway</body></html>"));
    expect(result.data).toBeNull();
  });

  it("returns null data for an empty body", async () => {
    const result = await readJsonObject(reply(true, ""));
    expect(result.data).toBeNull();
  });

  it("returns null data for non-object JSON", async () => {
    expect((await readJsonObject(reply(true, "null"))).data).toBeNull();
    expect((await readJsonObject(reply(true, '["a"]'))).data).toBeNull();
    expect((await readJsonObject(reply(true, '"text"'))).data).toBeNull();
  });

  it("returns null data when json() rejects", async () => {
    const result = await readJsonObject({
      ok: true,
      json: async () => {
        throw new SyntaxError("The string did not match the expected pattern.");
      },
    });
    expect(result).toEqual({ ok: false, data: null });
  });
});
