import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { endorseBill } from "@/lib/unions/commands/unionActions";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/unions/commands/unionActions", () => ({ endorseBill: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));

const unionId = new ObjectId().toString();
const billA = new ObjectId().toString();
const billB = new ObjectId().toString();
const character = { _id: new ObjectId() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(createMockDb() as never);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "user-1" },
  } as never);
  vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
  vi.mocked(getCharacterByUserId).mockResolvedValue(character as never);
  vi.mocked(endorseBill).mockResolvedValue({ ok: true, status: 200, stance: "endorse" });
});

function request(body: unknown): Request {
  return new Request(`http://localhost/api/unions/${unionId}/endorse-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = { params: Promise.resolve({ id: unionId }) };

describe("POST /api/unions/[id]/endorse-batch", () => {
  it("records one stance per bill and skips duplicates", async () => {
    const response = await POST(
      request({
        items: [
          { billId: billA, stance: "endorse" },
          { billId: billA, stance: "oppose" },
          { billId: billB, stance: "oppose" },
        ],
      }),
      ctx
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ completed: 2 });
    expect(endorseBill).toHaveBeenCalledTimes(2);
    expect(endorseBill).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      character,
      unionId,
      billA,
      "endorse"
    );
    expect(endorseBill).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      character,
      unionId,
      billB,
      "oppose"
    );
  });

  it("keeps the successful stances when one bill is refused", async () => {
    vi.mocked(endorseBill)
      .mockResolvedValueOnce({ ok: false, status: 404, error: "Active bill not found." })
      .mockResolvedValueOnce({ ok: true, status: 200, stance: "oppose" });
    const response = await POST(
      request({
        items: [
          { billId: billA, stance: "endorse" },
          { billId: billB, stance: "oppose" },
        ],
      }),
      ctx
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.completed).toBe(1);
    expect(body.results).toEqual([
      { billId: billA, ok: false, status: 404, error: "Active bill not found." },
      { billId: billB, ok: true },
    ]);
  });

  it("returns the first refusal when no stance lands", async () => {
    vi.mocked(endorseBill).mockResolvedValue({
      ok: false,
      status: 403,
      error: "You do not lead this union.",
    });
    const response = await POST(request({ items: [{ billId: billA, stance: "endorse" }] }), ctx);
    expect(response.status).toBe(403);
  });
});
