import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

function get(slug: string, origin = "https://ahousedividedgame.com") {
  const request = new NextRequest(`${origin}/api/images/hero/${slug}`);
  return GET(request, { params: Promise.resolve({ slug }) });
}

describe("GET /api/images/hero/[slug]", () => {
  it("redirects a self-hosted country hero to an absolute URL on the requesting host", async () => {
    const res = await get("white-house");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://ahousedividedgame.com/static/heroes/countries/us.webp"
    );

    const wikiRes = await get("zhongnanhai", "https://wiki.ahousedividedgame.com");
    expect(wikiRes.headers.get("location")).toBe(
      "https://wiki.ahousedividedgame.com/static/heroes/countries/cn.webp"
    );
  });

  it("keeps absolute Wikimedia hero URLs unchanged", async () => {
    const res = await get("cabinet");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toMatch(/^https:\/\/upload\.wikimedia\.org\//);
  });

  it("returns 404 for an unknown slug", async () => {
    expect((await get("no-such-hero")).status).toBe(404);
  });
});
