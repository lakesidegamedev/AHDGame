import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/unions/commands/unionActions", () => ({ resolveOwnedUnion: vi.fn() }));
vi.mock("@/lib/imageOptimize", () => ({
  IMAGE_PRESETS: { partyLogo: {} },
  optimizeImage: vi.fn(async () => ({ buffer: Buffer.from("optimized"), ext: "webp" })),
}));
vi.mock("@/lib/r2", () => ({
  isR2Enabled: () => true,
  uploadFile: vi.fn(async (key: string) => `https://cdn.example/${key}`),
  deleteFileByUrl: vi.fn(async () => undefined),
}));

const id = new ObjectId();
const leader = new ObjectId();
let db: ReturnType<typeof createMockDb>;
const union = {
  _id: id,
  ownerId: leader,
  countryId: "US",
  sectorType: "manufacturing",
  name: "Old name",
};
const params = { params: Promise.resolve({ id: id.toString() }) };
function rename(name: string) {
  return new Request("http://localhost/api/unions/1/branding", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}
function upload(type = "image/png") {
  const body = new FormData();
  body.append("file", new Blob(["image"], { type }), "logo.png");
  return new Request("http://localhost/api/unions/1/branding", { method: "POST", body });
}
beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("unions");
  db.collectionMocks.unions!.find.mockReturnValue({ toArray: async () => [union] } as never);
  db.collectionMocks.unions!.updateOne.mockResolvedValue({ matchedCount: 1 });
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: { userId: new ObjectId().toString(), character: { _id: leader } },
  } as never);
  const { resolveOwnedUnion } = await import("@/lib/unions/commands/unionActions");
  vi.mocked(resolveOwnedUnion).mockResolvedValue({ ok: true, union } as never);
});
it("renames only the current human leader's union", async () => {
  const { PATCH } = await import("./route");
  const response = await PATCH(rename("  New name  "), params);
  expect(response.status).toBe(200);
  expect(db.collectionMocks.unions!.updateOne).toHaveBeenCalledWith(
    { _id: id, ownerId: leader, ownerType: { $ne: "npp" } },
    { $set: { name: "New name", updatedAt: expect.any(Date) } }
  );
});
it("rejects duplicate names and ownership changes", async () => {
  db.collectionMocks.unions!.find.mockReturnValue({
    toArray: async () => [union, { _id: new ObjectId(), name: "New Name" }],
  } as never);
  const { PATCH } = await import("./route");
  expect((await PATCH(rename("new name"), params)).status).toBe(409);
  db.collectionMocks.unions!.find.mockReturnValue({ toArray: async () => [union] } as never);
  db.collectionMocks.unions!.updateOne.mockResolvedValue({ matchedCount: 0 });
  expect((await PATCH(rename("New name"), params)).status).toBe(409);
});
it("refuses nonleaders and NPP-owned unions", async () => {
  const { resolveOwnedUnion } = await import("@/lib/unions/commands/unionActions");
  const { PATCH } = await import("./route");
  vi.mocked(resolveOwnedUnion).mockResolvedValueOnce({
    ok: false,
    status: 403,
    error: "Not leader",
  });
  expect((await PATCH(rename("New name"), params)).status).toBe(403);
  vi.mocked(resolveOwnedUnion).mockResolvedValueOnce({
    ok: true,
    union: { ...union, ownerType: "npp" },
  } as never);
  expect((await PATCH(rename("New name"), params)).status).toBe(403);
  expect(db.collectionMocks.unions!.updateOne).not.toHaveBeenCalled();
});
it("validates and uploads a logo against current ownership", async () => {
  const { POST } = await import("./route");
  expect((await POST(upload("image/svg+xml"), params)).status).toBe(400);
  expect((await POST(upload(), params)).status).toBe(200);
  expect(db.collectionMocks.unions!.updateOne).toHaveBeenCalledWith(
    { _id: id, ownerId: leader, ownerType: { $ne: "npp" } },
    { $set: { logoUrl: expect.stringContaining("union-logos/"), updatedAt: expect.any(Date) } }
  );
});
it("cleans up the uploaded logo if leadership changed", async () => {
  db.collectionMocks.unions!.updateOne.mockResolvedValue({ matchedCount: 0 });
  const { POST } = await import("./route");
  expect((await POST(upload(), params)).status).toBe(409);
  const { deleteFileByUrl } = await import("@/lib/r2");
  expect(deleteFileByUrl).toHaveBeenCalledOnce();
});
it("rejects invalid names before changing the union", async () => {
  const { PATCH } = await import("./route");
  expect((await PATCH(rename("x"), params)).status).toBe(400);
  expect((await PATCH(rename("x".repeat(61)), params)).status).toBe(400);
  expect(db.collectionMocks.unions!.updateOne).not.toHaveBeenCalled();
});
