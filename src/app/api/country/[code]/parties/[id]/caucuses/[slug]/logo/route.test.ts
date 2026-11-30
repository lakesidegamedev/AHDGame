import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/db/partyLookup", () => ({
  findPartyBySequentialId: vi.fn(),
  parseCountryParam: () => "US",
}));
vi.mock("@/lib/db/caucusLookup", () => ({ findCaucusBySlug: vi.fn() }));
vi.mock("@/lib/db/repositories/caucuses", () => ({ caucusesCollection: vi.fn() }));
vi.mock("@/lib/imageOptimize", () => ({
  optimizeImage: vi.fn(),
  IMAGE_PRESETS: { partyLogo: {} },
}));
vi.mock("@/lib/r2", () => ({ isR2Enabled: () => true, uploadFile: vi.fn() }));

describe("caucus logo upload", () => {
  const chairId = new ObjectId();
  const caucusId = new ObjectId();
  const updateOne = vi.fn();
  const params = Promise.resolve({ code: "us", id: "7", slug: "example" });
  const request = (type = "image/png") => {
    const form = new FormData();
    form.set("file", new Blob(["image"], { type }), "logo.png");
    return new Request("http://localhost", { method: "POST", body: form });
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "user", character: { _id: chairId } },
    } as never);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue({} as never);
    const { findPartyBySequentialId } = await import("@/lib/db/partyLookup");
    vi.mocked(findPartyBySequentialId).mockResolvedValue({ sequentialId: 7 } as never);
    const { findCaucusBySlug } = await import("@/lib/db/caucusLookup");
    vi.mocked(findCaucusBySlug).mockResolvedValue({
      caucus: { _id: caucusId, chairId },
      isRedirect: false,
    } as never);
    const { caucusesCollection } = await import("@/lib/db/repositories/caucuses");
    updateOne.mockResolvedValue({ matchedCount: 1 });
    vi.mocked(caucusesCollection).mockReturnValue({ updateOne } as never);
    const { optimizeImage } = await import("@/lib/imageOptimize");
    vi.mocked(optimizeImage).mockResolvedValue({
      buffer: Buffer.from("optimized"),
      ext: "webp",
    } as never);
    const { uploadFile } = await import("@/lib/r2");
    vi.mocked(uploadFile).mockResolvedValue("https://example.test/logo.webp");
  });
  it("stores the logo in a distinct caucus key with a chair fence", async () => {
    const { POST } = await import("./route");
    expect((await POST(request(), { params })).status).toBe(200);
    const { uploadFile } = await import("@/lib/r2");
    expect(uploadFile).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^party-logos/caucus-${caucusId}-.*\\.webp$`)),
      expect.any(Buffer)
    );
    expect(updateOne).toHaveBeenCalledWith(
      { _id: caucusId, chairId, disbandedAt: null },
      { $set: { logoUrl: "https://example.test/logo.webp", updatedAt: expect.any(Date) } }
    );
  });
  it("rejects invalid images and non-chairs before uploading", async () => {
    const { POST } = await import("./route");
    expect((await POST(request("text/plain"), { params })).status).toBe(400);
    const { findCaucusBySlug } = await import("@/lib/db/caucusLookup");
    vi.mocked(findCaucusBySlug).mockResolvedValue({
      caucus: { _id: caucusId, chairId: new ObjectId() },
      isRedirect: false,
    } as never);
    expect((await POST(request(), { params })).status).toBe(403);
    const { uploadFile } = await import("@/lib/r2");
    expect(uploadFile).not.toHaveBeenCalled();
  });
  it("rejects a chair change during upload", async () => {
    updateOne.mockResolvedValue({ matchedCount: 0 });
    const { POST } = await import("./route");
    expect((await POST(request(), { params })).status).toBe(409);
  });
});
