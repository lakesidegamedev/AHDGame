import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireHumanSession } from "@/lib/api/requireAuth";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { decideNationalQuestion } from "@/lib/nationalQuestion/nationalQuestion";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/rejectDuringTurn", () => ({ rejectDuringTurn: vi.fn(async () => null) }));
vi.mock("@/lib/api/requireAuth", () => ({ requireHumanSession: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({
  getCharacterByUserId: vi.fn(async () => ({ _id: new ObjectId() })),
}));
vi.mock("@/lib/db/collections/gameState", () => ({
  getGameStatePreset: vi.fn(async () => "1953-default"),
}));
vi.mock("@/lib/country/countryIdentity", () => ({
  resolveCountryIdentity: vi.fn(async () => ({ name: "Italy" })),
}));
vi.mock("@/lib/governorOffice/isSittingLeader", () => ({ isSittingLeader: vi.fn() }));
vi.mock("@/lib/nationalQuestion/nationalQuestion", () => ({ decideNationalQuestion: vi.fn() }));

const choice = { kind: "event", eventId: "it_event", side: "left" };
const post = (body: unknown, code = "it") =>
  POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ code }),
  });

describe("POST /api/country/[code]/national-question", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireHumanSession).mockResolvedValue({
      ok: true,
      user: { userId: "u" },
    } as Awaited<ReturnType<typeof requireHumanSession>>);
    vi.mocked(isSittingLeader).mockResolvedValue(true);
    vi.mocked(decideNationalQuestion).mockResolvedValue(null);
  });

  it("records the head of government's answer", async () => {
    expect((await post(choice)).status).toBe(200);
    expect(decideNationalQuestion).toHaveBeenCalledWith(expect.anything(), "IT", "Italy", choice);
  });

  it("refuses everyone else", async () => {
    vi.mocked(isSittingLeader).mockResolvedValue(false);
    expect((await post(choice)).status).toBe(403);
    expect(decideNationalQuestion).not.toHaveBeenCalled();
  });

  it("refuses a choice that does not exist", async () => {
    expect((await post({ ...choice, side: "up" })).status).toBe(400);
    expect((await post(choice, "zz")).status).toBe(400);
  });

  it("says why an answer was not accepted", async () => {
    vi.mocked(decideNationalQuestion).mockResolvedValue("low_approval");
    const response = await post({ kind: "crisis", answer: "settled" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("40%");
  });
});
