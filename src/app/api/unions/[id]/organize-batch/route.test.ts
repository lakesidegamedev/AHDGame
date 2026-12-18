import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { organizeUnion } from "@/lib/unions/commands/organizeUnion";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/unions/commands/organizeUnion", () => ({ organizeUnion: vi.fn() }));
vi.mock("@/lib/db/repositories/unions", () => ({ unionsCollection: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));

const unionId = new ObjectId().toString();
const union = { _id: new ObjectId(unionId), strength: 10, countryId: "US" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(createMockDb() as never);
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "user-1" },
  } as never);
  vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
  vi.mocked(unionsCollection).mockReturnValue({
    findOne: vi.fn().mockResolvedValue(union),
  } as never);
  let actions = 10;
  vi.mocked(getCharacterByUserId).mockImplementation(
    async () => ({ _id: new ObjectId(), actions: actions-- }) as never
  );
  let strength = 10;
  vi.mocked(organizeUnion).mockImplementation(async () => {
    strength += 1;
    return {
      ok: true,
      status: 200,
      strength,
      myStrength: 1,
      electionOpen: false,
      actionsSpent: 1,
    } as never;
  });
});

function request(body: unknown): Request {
  return new Request(`http://localhost/api/unions/${unionId}/organize-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = { params: Promise.resolve({ id: unionId }) };

describe("POST /api/unions/[id]/organize-batch", () => {
  it("runs the requested number of drives and totals the action points", async () => {
    const response = await POST(request({ times: 5 }), ctx);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ completed: 5, actionsSpent: 5, strength: 15 });
    expect(organizeUnion).toHaveBeenCalledTimes(5);
  });

  it("stops at the first refusal and reports what landed", async () => {
    vi.mocked(organizeUnion)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        strength: 11,
        myStrength: 1,
        electionOpen: false,
        actionsSpent: 1,
      })
      .mockResolvedValue({ ok: false, status: 400, error: "Not enough action points." });
    const response = await POST(request({ times: 5 }), ctx);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      completed: 1,
      actionsSpent: 1,
      stoppedBy: "Not enough action points.",
    });
    expect(organizeUnion).toHaveBeenCalledTimes(2);
  });

  it("returns the refusal when no drive lands", async () => {
    vi.mocked(organizeUnion).mockResolvedValue({
      ok: false,
      status: 400,
      error: "Not enough action points.",
    });
    const response = await POST(request({ times: 3 }), ctx);
    expect(response.status).toBe(400);
  });
});
