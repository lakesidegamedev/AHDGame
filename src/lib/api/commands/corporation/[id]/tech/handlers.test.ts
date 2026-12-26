import { expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import { getCachedGameStateCore } from "@/lib/gameState";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getAuthUser } from "@/lib/auth";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { GET } from "./handlers";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getCachedGameStateCore: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));

it("sets no-store on the tech read model", async () => {
  vi.mocked(getDb).mockResolvedValue(createMockDb() as never);
  vi.mocked(getCachedGameStateCore).mockResolvedValue(null);
  vi.mocked(getAuthUser).mockResolvedValue(null);
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { type: "financial", countryId: "US", isPrivate: true },
  } as never);

  const response = await GET(new Request("http://localhost/api/corporation/1/tech"), {
    params: Promise.resolve({ id: "1" }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
});
