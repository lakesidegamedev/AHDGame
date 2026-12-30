import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";

const prevWorld = process.env.CLIENT_WORLD_ENABLED;
const prevSandbox = process.env.CLIENT_SANDBOX_ENABLED;

afterEach(() => {
  if (prevWorld === undefined) delete process.env.CLIENT_WORLD_ENABLED;
  else process.env.CLIENT_WORLD_ENABLED = prevWorld;
  if (prevSandbox === undefined) delete process.env.CLIENT_SANDBOX_ENABLED;
  else process.env.CLIENT_SANDBOX_ENABLED = prevSandbox;
});

describe("GET /api/client-flags", () => {
  it("defaults World Divided on and sandbox off, matching the client", async () => {
    delete process.env.CLIENT_WORLD_ENABLED;
    delete process.env.CLIENT_SANDBOX_ENABLED;

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      version: 1,
      features: {
        world: {
          enabled: true,
          url: "https://world.ahousedividedgame.com",
          label: "World Divided",
        },
        sandbox: {
          enabled: false,
          url: "https://sandbox.ahousedividedgame.com",
          label: "Sandbox",
        },
      },
    });
    expect(response.headers.get("Cache-Control")).toContain("max-age=60");
  });

  it("enables flags independently via environment variables", async () => {
    process.env.CLIENT_WORLD_ENABLED = "true";
    process.env.CLIENT_SANDBOX_ENABLED = "0";

    const first = await (await GET()).json();
    expect(first.features.world.enabled).toBe(true);
    expect(first.features.sandbox.enabled).toBe(false);

    process.env.CLIENT_WORLD_ENABLED = "false";
    process.env.CLIENT_SANDBOX_ENABLED = "1";

    const second = await (await GET()).json();
    expect(second.features.world.enabled).toBe(false);
    expect(second.features.sandbox.enabled).toBe(true);
  });
});
