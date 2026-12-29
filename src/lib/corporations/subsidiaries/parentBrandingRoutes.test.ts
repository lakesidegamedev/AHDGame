import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 100 }),
  getGameStateCore: async () => ({ currentTurn: 100 }),
}));
vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn() }));
vi.mock("@/lib/currency/corporationCapital", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: async () => 1,
}));
vi.mock("@/lib/imageOptimize", () => ({
  optimizeImage: vi.fn(async () => ({ buffer: Buffer.from("image"), ext: "webp" })),
  IMAGE_PRESETS: { corporationHeader: {} },
}));
vi.mock("@/lib/r2", () => ({
  isR2Enabled: () => true,
  uploadFile: vi.fn(async (key: string) => `https://cdn.example/${key}`),
  deleteFileByUrl: vi.fn(),
}));

let f: ReturnType<typeof createTransactionalMemoryDb>,
  parent: ObjectId,
  sub: ObjectId,
  user: ObjectId,
  ceo: ObjectId;
beforeEach(async () => {
  vi.clearAllMocks();
  f = createTransactionalMemoryDb();
  parent = new ObjectId();
  sub = new ObjectId();
  user = new ObjectId();
  ceo = new ObjectId();
  f.memory.seed("corporations", [
    { _id: parent, userId: user, ceoId: ceo, ceoType: "character" },
    {
      _id: sub,
      name: "Subsidiary",
      ceoType: "npp",
      ceoId: new ObjectId(),
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 5_000_000,
      marketingStrength: 100,
      totalShares: 100,
      subsidiaryFormalizedAtTurn: 1,
      shareholders: [{ corporationId: parent, shares: 60 }],
    },
  ]);
  f.memory.seed("shareOrders", []);
  f.memory.seed("shareListings", []);
  f.memory.seed("gameState", [
    { _id: "current", corporationActionsPaused: false, isProcessing: false },
  ]);
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(f.db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: user.toHexString(), activeCharacterId: ceo.toHexString() },
  } as never);
});
function json(body: object) {
  return new Request("http://localhost", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function banner() {
  const form = new FormData();
  form.append("corporationId", sub.toHexString());
  form.append("file", new Blob(["image"], { type: "image/png" }), "banner.png");
  return new Request("http://localhost", { method: "POST", body: form });
}
const context = () => ({ params: Promise.resolve({ id: sub.toHexString() }) });

let renamePost: typeof import("@/app/api/corporations/[id]/rename/route").POST;
let headerPost: typeof import("@/app/api/upload/corporation-header/route").POST;
let updateCorpSettings: typeof import("@/lib/corporations/commands/capitalOperations/updateCorporationSettings").updateCorporationSettings;

beforeAll(async () => {
  [{ POST: renamePost }, { POST: headerPost }, { updateCorporationSettings: updateCorpSettings }] =
    await Promise.all([
      import("@/app/api/corporations/[id]/rename/route"),
      import("@/app/api/upload/corporation-header/route"),
      import("@/lib/corporations/commands/capitalOperations/updateCorporationSettings"),
    ]);
}, 30_000);

describe("parent subsidiary branding routes", () => {
  it("renames with the standard charge and cooldown", async () => {
    expect((await renamePost(json({ name: "New name" }), context())).status).toBe(200);
    expect(await f.memory.collection("corporations").findOne({ _id: sub })).toMatchObject({
      name: "New name",
      liquidCapital: 4_500_000,
      marketingStrength: 75,
      lastRenameTurn: 100,
    });
    expect((await renamePost(json({ name: "Another name" }), context())).status).toBe(400);
  });
  it("allows banner upload and removal but rejects other settings", async () => {
    expect((await headerPost(banner())).status).toBe(200);
    expect(
      (await updateCorpSettings(json({ headerImageUrl: null, primaryType: "energy" }), context()))
        .status
    ).toBe(403);
    expect((await updateCorpSettings(json({ headerImageUrl: null }), context())).status).toBe(200);
  });
  it("refuses a player CEO and rechecks after image processing", async () => {
    const { optimizeImage } = await import("@/lib/imageOptimize");
    vi.mocked(optimizeImage).mockImplementationOnce(async () => {
      await f.memory
        .collection("corporations")
        .updateOne({ _id: sub }, { $set: { ceoType: "character", ceoVacant: false } });
      return { buffer: Buffer.from("image"), ext: "webp" } as never;
    });
    expect((await headerPost(banner())).status).toBe(409);
    expect((await headerPost(banner())).status).toBe(403);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: sub }))?.headerImageUrl
    ).toBeUndefined();
  });
});
