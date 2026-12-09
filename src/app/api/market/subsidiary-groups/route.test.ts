import { expect, it, vi } from "vitest";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { loadPublicSubsidiaryGroups } from "@/lib/corporations/groups/publicListing";
import { getDb } from "@/lib/mongodb";
import { GET } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/corporations/groups/publicListing", () => ({
  loadPublicSubsidiaryGroups: vi.fn(),
}));

it("sets no-store on the subsidiary groups response", async () => {
  vi.mocked(getDb).mockResolvedValue({} as never);
  vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true } as never);
  vi.mocked(loadPublicSubsidiaryGroups).mockResolvedValue([]);
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toEqual({ groups: [] });
});
